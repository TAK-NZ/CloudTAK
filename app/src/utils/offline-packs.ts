/*
* Offline packs of a basemap: hosted PMTiles tilesets an admin made downloadable for offline use.
* The server keeps the list and reads each pack's details from the file (api/stateless/routes/basemap-offline.ts).
*/
import type { paths } from '@cloudtak/api-types';
import { server } from '../std.ts';

export type OfflineResponse = paths['/api/basemap/{:basemapid}/offline']['get']['responses']['200']['content']['application/json'];
export type OfflinePack = OfflineResponse['packs'][number];
export type OfflineDraft = {
    enabled: boolean;
    packs: Array<{ tileset: string; label: string; group: string }>;
};
export type OfflineIssue = { tileset: string; message: string };

/** The pack list of a basemap, or null when the basemap cannot have one */
export async function readOffline(basemapId: number): Promise<OfflineResponse | null> {
    const res = await server.GET('/api/basemap/{:basemapid}/offline', {
        params: { path: { ':basemapid': basemapId } },
    });
    if (res.error || !res.data || !Array.isArray(res.data.packs)) return null;
    return res.data;
}

/** What one hosted tileset says about itself */
export async function readTileset(tileset: string): Promise<OfflinePack> {
    const res = await server.GET('/api/offline/tileset/{:tileset}', {
        params: { path: { ':tileset': tileset } },
    });
    if (res.error) throw new Error(res.error.message);
    return res.data;
}

/** Replace the pack list. Throws the server's reason when it refuses the list */
export async function writeOffline(basemapId: number, draft: OfflineDraft): Promise<void> {
    const res = await server.PUT('/api/basemap/{:basemapid}/offline', {
        params: { path: { ':basemapid': basemapId } },
        body: draft,
    });
    if (res.error) throw new Error(`The basemap was saved but its offline packs were not: ${res.error.message}`);
}

/**
 * Why packs do not fit together: the same tile type, zoom range, source date and vector layers, or gaps and seams
 * appear where two packs meet. The same rules as the server's, which is the one that enforces them. Every pack is
 * compared with the first
 */
export function packIssues(packs: Array<Pick<OfflinePack, 'tileset' | 'tile_type' | 'minzoom' | 'maxzoom' | 'source_date' | 'layers'>>): Array<OfflineIssue> {
    const [first, ...rest] = packs;
    if (!first) return [];
    const issues: Array<OfflineIssue> = [];
    for (const pack of rest) {
        if (pack.tile_type !== first.tile_type) {
            issues.push({ tileset: pack.tileset, message: `Tile type ${pack.tile_type} does not match ${first.tile_type} of ${first.tileset}` });
        }
        if (pack.minzoom !== first.minzoom || pack.maxzoom !== first.maxzoom) {
            issues.push({
                tileset: pack.tileset,
                message: `Zoom range ${pack.minzoom} to ${pack.maxzoom} does not match ${first.minzoom} to ${first.maxzoom} of ${first.tileset}. Packs of one basemap must cover the same zoom range`,
            });
        }
        if (pack.source_date !== first.source_date) {
            issues.push({
                tileset: pack.tileset,
                message: `Source date ${pack.source_date ?? 'unknown'} does not match ${first.source_date ?? 'unknown'} of ${first.tileset}. Packs of one basemap must come from the same source data`,
            });
        }
        if (pack.layers.join(',') !== first.layers.join(',')) {
            issues.push({ tileset: pack.tileset, message: `Vector layers do not match those of ${first.tileset}` });
        }
    }
    return issues;
}

/** A label for a tileset the admin has not named: its name without the shared prefix, in words */
export function defaultLabel(tileset: string, prefix = ''): string {
    const name = prefix && tileset.startsWith(prefix) && tileset.length > prefix.length ? tileset.slice(prefix.length) : tileset;
    return name
        .split(/[-_.\s]+/)
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

/** The longest run of whole words, up to a dash, that every name starts with. Empty for fewer than two names */
export function commonPrefix(names: Array<string>): string {
    if (names.length < 2) return '';
    let prefix = names[0];
    for (const name of names.slice(1)) {
        while (prefix && !name.startsWith(prefix)) prefix = prefix.slice(0, -1);
    }
    const cut = prefix.lastIndexOf('-');
    return cut >= 0 ? prefix.slice(0, cut + 1) : '';
}

/** Size, zoom and date in one line */
export function packSummary(pack: Pick<OfflinePack, 'minzoom' | 'maxzoom' | 'size' | 'source_date'>, bytes: (n: number) => string): string {
    return `Zoom ${pack.minzoom} to ${pack.maxzoom} · ${bytes(pack.size)} · source ${pack.source_date ?? 'unknown'}`;
}

export type OfflineCatalog = paths['/api/offline/basemap']['get']['responses']['200']['content']['application/json'];
export type OfflineCatalogBasemap = OfflineCatalog['items'][number];

/** The basemaps this user can see that offer packs, with the packs */
export async function readCatalog(): Promise<Array<OfflineCatalogBasemap>> {
    const res = await server.GET('/api/offline/basemap', {});
    if (res.error) throw new Error(res.error.message);
    return res.data.items;
}

/** Sizes the way the packs are described elsewhere: decimal, one decimal under 100 MB */
export function packBytes(size: number): string {
    if (size >= 1e9) return `${(size / 1e9).toFixed(1)} GB`;
    return size >= 1e8 ? `${Math.round(size / 1e6)} MB` : `${(size / 1e6).toFixed(size >= 1e7 ? 0 : 1)} MB`;
}

/** A source date (2026-12-01) later than the one the pack on the device has */
export function isNewer(published: string | null, installed: string | null): boolean {
    return !!published && !!installed && published > installed;
}
