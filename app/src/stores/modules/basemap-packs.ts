/*
* cloudtak-basemap://<basemap id>/{z}/{x}/{y} - the tile source of a basemap that has offline packs on this device.
*
* For each tile it asks the packs of the basemap whose zoom range and area cover the tile, the newest source
* data first, and returns the first one that holds it. Packs are cut from one archive, so a tile in two packs is
* the same tile, and no switching between packs is needed while the map moves.
* A tile no pack holds goes to the basemap's own tile URL, except inside a pack's area while the device is
* offline: that tile is empty in the source data, and waiting for the network would only stall the map.
*/
import { ref } from 'vue';
import * as mapgl from 'maplibre-gl';
import { PMTiles } from 'pmtiles';
import { offlineOnlyActive } from './offline-only.ts';
import { db } from '../../database.ts';
import type { DBOfflinePack } from '../../database.ts';
import { PackFileSource, packBasemaps, packFileName } from '../../utils/offline-pack-files.ts';
import type { OverlayTileJSON } from '../../types.ts';

export const BASEMAP_PACK_PROTOCOL = 'cloudtak-basemap';

// 1x1 transparent PNG for the raster tiles no pack holds
const EMPTY_PNG = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
    (c) => c.charCodeAt(0)
);

// 256x256 Terrain-RGB (mapbox encoding) tile of height 0: for the elevation tiles no pack holds. A transparent
// pixel would be read as a height of -10 km
const FLAT_DEM = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAB/UlEQVR42u3TQREAAAQAQYSXQ1RvGexGuJnL7An4qiTAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAbAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGgGsBhjkDJzJVFysAAAAASUVORK5CYII='),
    (c) => c.charCodeAt(0)
);
let registry = new Map<number, Array<DBOfflinePack>>();
/** The basemaps that have packs on the device, for what has to show it on the screen */
export const basemapsWithPacks = ref(new Set<number>());
let loading: Promise<void> | undefined;
let read = false;
const archives = new Map<string, PMTiles>();
const templates = new Map<number, string>();
let registered = false;

function newestFirst(a: DBOfflinePack, b: DBOfflinePack): number {
    return (b.source_date ?? '').localeCompare(a.source_date ?? '') || b.installed - a.installed;
}

/** Read the packs on this device. Safe to call again, it loads once */
export function loadPackRegistry(): Promise<void> {
    loading ??= reloadPackRegistry();
    return loading;
}

/** Read the packs on this device again, after one was added or removed */
export async function reloadPackRegistry(): Promise<void> {
    const next = new Map<number, Array<DBOfflinePack>>();
    for (const row of await db.offline_pack.toArray()) {
        if (row.state !== 'complete') continue;
        for (const basemap of packBasemaps(row)) next.set(basemap, [...(next.get(basemap) ?? []), row]);
    }
    for (const rows of next.values()) rows.sort(newestFirst);
    const changed = new Set<number>();
    for (const id of new Set([...registry.keys(), ...next.keys()])) {
        const before = (registry.get(id) ?? []).map((pack) => pack.id).join();
        const after = (next.get(id) ?? []).map((pack) => pack.id).join();
        if (before !== after) changed.add(id);
    }
    registry = next;
    basemapsWithPacks.value = new Set(next.keys());
    archives.clear();
    // The first read is what the map sources are built from, so nothing has to be reloaded for it
    const first = !read;
    read = true;
    if (!first && changed.size) for (const listener of [...listeners]) listener(changed);
}

const listeners = new Set<(basemaps: Set<number>) => void>();

/** Called with the basemaps whose packs changed, after a pack was added or removed. Returns the function that stops */
export function onPacksChange(listener: (basemaps: Set<number>) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The finished packs of a basemap, the newest source data first */
export function packsOf(basemapId: number): Array<DBOfflinePack> {
    return registry.get(basemapId) ?? [];
}

export function setPackNetworkTemplate(basemapId: number, template: string): void {
    templates.set(basemapId, template);
}

export function packTileTemplate(basemapId: number): string {
    return `${BASEMAP_PACK_PROTOCOL}://${basemapId}/{z}/{x}/{y}`;
}

/** TileJSON built from the packs, for a basemap whose own TileJSON cannot be fetched while offline */
export function packTileJSON(basemapId: number): OverlayTileJSON | undefined {
    const packs = packsOf(basemapId);
    if (!packs.length) return undefined;
    const [first] = packs;
    const west = Math.min(...packs.map((pack) => pack.bounds[0]));
    const south = Math.min(...packs.map((pack) => pack.bounds[1]));
    const east = Math.max(...packs.map((pack) => pack.bounds[2]));
    const north = Math.max(...packs.map((pack) => pack.bounds[3]));
    const tilejson: OverlayTileJSON = {
        tilejson: '3.0.0',
        version: '1.0.0',
        scheme: 'xyz',
        name: first.basemap_name,
        description: '',
        format: first.tile_type,
        minzoom: first.minzoom,
        maxzoom: first.maxzoom,
        bounds: [west, south, east, north],
        center: [(west + east) / 2, (south + north) / 2, first.minzoom],
        tiles: [packTileTemplate(basemapId)],
    };
    if (first.layers.length) tilejson.vector_layers = first.layers.map((id) => ({ id }));
    return tilejson;
}

/** The highest zoom every pack of the basemap has, which is where MapLibre should stop asking and overzoom */
export function packMaxZoom(basemapId: number): number {
    return Math.max(...packsOf(basemapId).map((pack) => pack.maxzoom));
}

function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
    const n = 2 ** z;
    const lon = (tx: number) => tx / n * 360 - 180;
    const lat = (ty: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI;
    return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}

function covers(pack: DBOfflinePack, z: number, tile: [number, number, number, number]): boolean {
    if (z < pack.minzoom || z > pack.maxzoom) return false;
    return tile[0] < pack.bounds[2] && tile[2] > pack.bounds[0] && tile[1] < pack.bounds[3] && tile[3] > pack.bounds[1];
}

function archive(pack: DBOfflinePack): PMTiles {
    // By file: an update puts the same pack in a new file
    const file = packFileName(pack);
    let found = archives.get(file);
    if (!found) {
        found = new PMTiles(new PackFileSource(file));
        archives.set(file, found);
    }
    return found;
}

export type PackTile = {
    data?: ArrayBuffer;
    /** The pack that holds the tile */
    pack?: string;
    /** The tile is in the area of a pack that has no tile there */
    inside: boolean;
};

export async function lookupTile(basemapId: number, z: number, x: number, y: number, signal?: AbortSignal): Promise<PackTile> {
    const tile = tileBounds(z, x, y);
    let inside = false;
    for (const pack of packsOf(basemapId)) {
        if (!covers(pack, z, tile)) continue;
        inside = true;
        const found = await archive(pack).getZxy(z, x, y, signal);
        if (found) return { data: found.data, pack: pack.id, inside };
    }
    return { inside };
}

function emptyTile(basemapId: number): ArrayBuffer {
    const [pack] = packsOf(basemapId);
    if (pack?.tile_type === 'mvt') return new ArrayBuffer(0);
    return (pack?.basemap_type === 'raster-dem' ? FLAT_DEM : EMPTY_PNG).slice().buffer;
}

async function fromNetwork(basemapId: number, z: number, x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer> {
    const template = templates.get(basemapId);
    if (!template) return emptyTile(basemapId);
    try {
        const res = await fetch(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)), { signal });
        if (res.status === 204 || res.status === 404) return emptyTile(basemapId);
        if (!res.ok) throw new Error(`Tile request failed (${res.status})`);
        return await res.arrayBuffer();
    } catch (err) {
        if (!navigator.onLine) return emptyTile(basemapId);
        throw err;
    }
}

export function registerBasemapPackProtocol(): void {
    if (registered) return;
    registered = true;
    mapgl.addProtocol(BASEMAP_PACK_PROTOCOL, async (params, abort) => {
        const match = /^cloudtak-basemap:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
        if (!match) throw new Error(`Unsupported basemap pack URL: ${params.url}`);
        const [basemapId, z, x, y] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
        await loadPackRegistry();
        const hit = await lookupTile(basemapId, z, x, y, abort.signal);
        if (hit.data) return { data: hit.data };
        // Offline maps only: what the packs lack is empty, and the network is not asked
        if (offlineOnlyActive.value) return { data: emptyTile(basemapId) };
        if (hit.inside && !navigator.onLine) return { data: emptyTile(basemapId) };
        return { data: await fromNetwork(basemapId, z, x, y, abort.signal) };
    });
}
