/*
* What an offline pack says about itself: the PMTiles header, the layers in its metadata, and the
* S3 object's size and user metadata. Read on request from the file's first bytes, so the API
* never downloads a pack.
*/
import zlib from 'node:zlib';
import Err from '@openaddresses/batch-error';
import S3 from '../../common/aws/s3.js';

export const HEADER_LENGTH = 127;
// The header and the root directory sit at the start of the file, the metadata usually next to them
const FIRST_READ = 16384;
// A pack's metadata is a few tens of kilobytes. Anything this large is not a pack
const MAX_METADATA = 8 * 1024 * 1024;
const CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX = 256;

const COMPRESSION_NONE = 1;
const COMPRESSION_GZIP = 2;
const TILE_TYPES = ['unknown', 'mvt', 'png', 'jpeg', 'webp', 'avif', 'mlt'] as const;
export type PackTileType = typeof TILE_TYPES[number];

export type PMTilesHeader = {
    specVersion: number;
    jsonMetadataOffset: number;
    jsonMetadataLength: number;
    internalCompression: number;
    tileCompression: number;
    tileType: PackTileType;
    minZoom: number;
    maxZoom: number;
    /** [west, south, east, north] */
    bounds: [number, number, number, number];
};

export type PackInfo = {
    tileset: string;
    size: number;
    updated: string | null;
    /** The date of the source data, from the `source-date` user metadata the pack builder sets */
    source_date: string | null;
    sha256: string | null;
    tile_type: PackTileType;
    bounds: [number, number, number, number];
    minzoom: number;
    maxzoom: number;
    /** Vector layer ids, sorted. Empty for raster packs */
    layers: Array<string>;
};

export function parseHeader(buf: Buffer): PMTilesHeader {
    if (buf.length < HEADER_LENGTH || buf.toString('latin1', 0, 7) !== 'PMTiles') {
        throw new Err(400, null, 'Not a PMTiles file');
    }
    const specVersion = buf.readUInt8(7);
    if (specVersion !== 3) throw new Err(400, null, `Unsupported PMTiles version ${specVersion}`);
    const number64 = (offset: number): number => Number(buf.readBigUInt64LE(offset));
    return {
        specVersion,
        jsonMetadataOffset: number64(24),
        jsonMetadataLength: number64(32),
        internalCompression: buf.readUInt8(97),
        tileCompression: buf.readUInt8(98),
        tileType: TILE_TYPES[buf.readUInt8(99)] ?? 'unknown',
        minZoom: buf.readUInt8(100),
        maxZoom: buf.readUInt8(101),
        bounds: [
            buf.readInt32LE(102) / 1e7,
            buf.readInt32LE(106) / 1e7,
            buf.readInt32LE(110) / 1e7,
            buf.readInt32LE(114) / 1e7,
        ],
    };
}

/** Vector layer ids from the metadata JSON, sorted */
export function parseLayers(raw: Buffer, compression: number): Array<string> {
    let text: Buffer;
    if (compression === COMPRESSION_GZIP) text = zlib.gunzipSync(raw);
    else if (compression === COMPRESSION_NONE || compression === 0) text = raw;
    else throw new Err(400, null, 'The PMTiles metadata uses a compression this server cannot read');

    let metadata: unknown;
    try {
        metadata = JSON.parse(text.toString('utf8'));
    } catch {
        throw new Err(400, null, 'The PMTiles metadata is not valid JSON');
    }
    const layers = (metadata as { vector_layers?: unknown }).vector_layers;
    if (!Array.isArray(layers)) return [];
    return layers
        .map((layer) => (layer as { id?: unknown }).id)
        .filter((id): id is string => typeof id === 'string')
        .sort();
}

/** The S3 key of a hosted tileset */
export function tilesetKey(tileset: string): string {
    return `public/${tileset}.pmtiles`;
}

/** A hosted tileset name as the tile server lists it, without `public/` or `.pmtiles` */
export const TILESET_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';

const cache = new Map<string, { at: number; info: PackInfo }>();

export function clearPackInfoCache(): void {
    cache.clear();
}

/** What the pack says about itself, or null when no such hosted tileset exists */
export async function packInfo(tileset: string): Promise<PackInfo | null> {
    const hit = cache.get(tileset);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.info;

    const key = tilesetKey(tileset);
    const head = await S3.headOrNull(key);
    if (!head) return null;

    const size = head.ContentLength ?? 0;
    const first = await S3.range(key, 0, Math.min(FIRST_READ, Math.max(size, HEADER_LENGTH)));
    const header = parseHeader(first);

    let layers: Array<string> = [];
    if (header.tileType === 'mvt' && header.jsonMetadataLength > 0) {
        if (header.jsonMetadataLength > MAX_METADATA) throw new Err(400, null, 'The PMTiles metadata is too large');
        const end = header.jsonMetadataOffset + header.jsonMetadataLength;
        const raw = end <= first.length
            ? first.subarray(header.jsonMetadataOffset, end)
            : await S3.range(key, header.jsonMetadataOffset, header.jsonMetadataLength);
        layers = parseLayers(raw, header.internalCompression);
    }

    const metadata = head.Metadata ?? {};
    const info: PackInfo = {
        tileset,
        size,
        updated: head.LastModified ? head.LastModified.toISOString() : null,
        source_date: metadata['source-date'] ?? null,
        sha256: metadata.sha256 ?? null,
        tile_type: header.tileType,
        bounds: header.bounds,
        minzoom: header.minZoom,
        maxzoom: header.maxZoom,
        layers,
    };

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(tileset, { at: Date.now(), info });
    return info;
}

export type PackIssue = { tileset: string; message: string };

/**
 * The problems that would leave gaps or seams where a basemap's packs meet: packs must be the same kind of
 * tile, cover the same zoom range, come from the same source data, and carry the same vector layers.
 * An empty list means the packs are consistent
 */
export function packIssues(infos: Array<PackInfo>): Array<PackIssue> {
    if (infos.length < 2) return [];
    const issues: Array<PackIssue> = [];
    const first = infos[0];
    for (const info of infos.slice(1)) {
        if (info.tile_type !== first.tile_type) {
            issues.push({ tileset: info.tileset, message: `Tile type ${info.tile_type} does not match ${first.tile_type} of ${first.tileset}` });
        }
        if (info.minzoom !== first.minzoom || info.maxzoom !== first.maxzoom) {
            issues.push({
                tileset: info.tileset,
                message: `Zoom range ${info.minzoom} to ${info.maxzoom} does not match ${first.minzoom} to ${first.maxzoom} of ${first.tileset}. Packs of one basemap must cover the same zoom range`,
            });
        }
        if (info.source_date !== first.source_date) {
            issues.push({
                tileset: info.tileset,
                message: `Source date ${info.source_date ?? 'unknown'} does not match ${first.source_date ?? 'unknown'} of ${first.tileset}. Packs of one basemap must come from the same source data`,
            });
        }
        if (info.layers.join(',') !== first.layers.join(',')) {
            issues.push({ tileset: info.tileset, message: `Vector layers do not match those of ${first.tileset}` });
        }
    }
    return issues;
}
