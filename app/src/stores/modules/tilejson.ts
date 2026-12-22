/*
* cloudtak-tilejson://<overlay id> - serves overlay TileJSON from the local
* overlay record (network only when no document exists yet), stamping the
* session token onto tile URLs per request.
*/

import * as mapgl from 'maplibre-gl';
import { db } from '../../database.ts';
import KV from '../../base/kv.ts';
import { std, serverUrl, getRuntimeToken, getTilesConfig } from '../../std.ts';
import { applyTileArgs, authorizeTileJSON, basemapIdFromUrl, fetchBasemapTileJSON } from '../../utils/tilejson.ts';
import { terrainBasemapOfTileJSONId } from '../../utils/basemap-config.ts';
import type { TileArgs } from '../../utils/tilejson.ts';
import { profileAssetIdFromUrl } from '../../utils/offline-tiles.ts';
import { registerPMTilesProtocol, offlineTileJSON, offlineTileTemplate, isOfflineTileJSON, setNetworkTileTemplate } from './pmtiles.ts';
import { offlineOnlyActive } from './offline-only.ts';
import { loadPackRegistry, packsOf, packTileJSON, packTileTemplate, packMaxZoom, registerBasemapPackProtocol, setPackNetworkTemplate } from './basemap-packs.ts';
import type { OverlayTileJSON } from '../../types.ts';

export type { OverlayTileJSON };

const TILEJSON_PROTOCOL = 'cloudtak-tilejson';
const TILES_URL_KEY = 'tiles::url';

type TileJSONEntry = {
    url: string;
    tilejson: OverlayTileJSON | null;
    args?: TileArgs | null;
};

// In-memory overrides so a loaded overlay's document wins over a stale Dexie record
const entries = new Map<number, TileJSONEntry>();

let protocolRegistered = false;
let tokenHosts: Promise<Set<string>> | undefined;

export function tileJSONSourceUrl(id: number): string {
    return `${TILEJSON_PROTOCOL}://${id}`;
}

export function setOverlayTileJSON(id: number, entry: TileJSONEntry): void {
    entries.set(id, { url: entry.url, tilejson: entry.tilejson, args: entry.args ?? null });
}

export function clearOverlayTileJSON(id: number): void {
    entries.delete(id);
}

// API host plus the hosted PMTiles host, cached in KV so it resolves offline
async function resolveTokenHosts(): Promise<{ hosts: Set<string>; complete: boolean }> {
    const hosts = new Set<string>([new URL(serverUrl).hostname]);

    let tilesUrl = await KV.value(TILES_URL_KEY);
    let complete = true;

    if (!tilesUrl) {
        try {
            const config = await getTilesConfig();
            if (config.url) {
                tilesUrl = config.url;
                await KV.generate(TILES_URL_KEY, tilesUrl);
            } else {
                complete = false;
            }
        } catch (err) {
            complete = false;
            console.warn('Failed to resolve hosted tile server URL', err);
        }
    }

    if (tilesUrl) {
        try {
            hosts.add(new URL(tilesUrl).hostname);
        } catch {
            // Malformed - API host only
        }
    }

    return { hosts, complete };
}

function getTokenHosts(): Promise<Set<string>> {
    if (!tokenHosts) {
        tokenHosts = resolveTokenHosts().then(({ hosts, complete }) => {
            if (!complete) tokenHosts = undefined;
            return hosts;
        });
    }

    return tokenHosts;
}

export function registerTileJSONProtocol(): void {
    if (protocolRegistered) return;
    protocolRegistered = true;

    mapgl.addProtocol(TILEJSON_PROTOCOL, async (params) => {
        const match = /^cloudtak-tilejson:\/\/(-?\d+)\/?$/.exec(params.url);
        if (!match) throw new Error(`Unsupported TileJSON URL: ${params.url}`);

        const id = Number(match[1]);

        let entry = entries.get(id);
        if (!entry) {
            const record = await db.overlay.get(id);
            if (!record) throw new Error(`Overlay ${id} is not in the local database`);

            entry = { url: record.url, tilejson: record.tilejson ?? null, args: record.args ?? null };
            entries.set(id, entry);
        }

        const cache = async (tilejson: OverlayTileJSON) => {
            entry.tilejson = tilejson;
            await db.overlay.update(id, { tilejson }).catch((err: unknown) => {
                console.warn(`Failed to cache TileJSON for overlay ${id}`, err);
            });
        };

        // Profile assets always tile through the PMTiles protocol, which picks
        // the stored archive or the hosted server per request
        const assetId = profileAssetIdFromUrl(entry.url);
        if (assetId) {
            registerPMTilesProtocol();

            let tilejson = entry.tilejson;
            if (!tilejson) {
                tilejson = await offlineTileJSON(assetId) ?? await std(entry.url) as OverlayTileJSON;
                await cache(tilejson);
            }

            if (!isOfflineTileJSON(tilejson)) setNetworkTileTemplate(assetId, tilejson.tiles[0]);

            return {
                data: { ...tilejson, tiles: [offlineTileTemplate(assetId)] }
            };
        }

        const basemapId = basemapIdFromUrl(entry.url);
        if (basemapId) await loadPackRegistry();

        // Offline maps only: a basemap with packs on the device does not ask the network for its TileJSON or its tiles
        if (basemapId && offlineOnlyActive.value && packsOf(basemapId).length) {
            const own = entry.tilejson ?? packTileJSON(basemapId);
            if (own) {
                registerBasemapPackProtocol();
                const packMax = packMaxZoom(basemapId);
                return { data: { ...own, tiles: [packTileTemplate(basemapId)], maxzoom: Math.min(own.maxzoom ?? packMax, packMax) } };
            }
        }

        let tilejson = entry.tilejson;
        if (!tilejson) {
            try {
                tilejson = basemapId
                    ? await fetchBasemapTileJSON<OverlayTileJSON>(basemapId)
                    : await std(entry.url) as OverlayTileJSON;
            } catch (err) {
                // Offline, a basemap with packs on the device is described by the packs
                const fromPacks = basemapId ? packTileJSON(basemapId) : undefined;
                if (!fromPacks) throw err;
                registerBasemapPackProtocol();
                return { data: fromPacks };
            }
            await cache(tilejson);
        }

        const authorized = authorizeTileJSON(applyTileArgs(tilejson, entry.args), await getRuntimeToken(), await getTokenHosts());
        if (basemapId && packsOf(basemapId).length) {
            // Tiles come from the packs on the device, then from the network for what no pack holds
            registerBasemapPackProtocol();
            setPackNetworkTemplate(basemapId, authorized.tiles[0]);
            const offline = typeof navigator !== 'undefined' && !navigator.onLine;
            const packMax = packMaxZoom(basemapId);
            return {
                data: {
                    ...authorized,
                    tiles: [packTileTemplate(basemapId)],
                    maxzoom: offline ? Math.min(authorized.maxzoom ?? packMax, packMax) : authorized.maxzoom
                }
            };
        }

        return { data: authorized };
    });
}

type ReloadableSource = { setUrl?: (url: string) => unknown };

/**
 * Make the map ask again for the TileJSON of the basemap overlays whose packs changed, so a pack that was just added
 * or removed, or a change between online and offline, takes effect without reloading the map. With no `only`, every
 * basemap that has packs.
 */
export function refreshPackSources(
    map: { getSource(id: string): unknown; getStyle?(): { sources?: Record<string, unknown> } },
    overlays: ReadonlyArray<{ id: number; url?: string }>,
    only?: Set<number>
): void {
    for (const overlay of overlays) {
        const basemapId = overlay.url ? basemapIdFromUrl(overlay.url) : undefined;
        if (!basemapId || (only ? !only.has(basemapId) : !packsOf(basemapId).length)) continue;
        const source = map.getSource(String(overlay.id)) as ReloadableSource | undefined;
        source?.setUrl?.(tileJSONSourceUrl(overlay.id));
    }
    // The terrain behind hillshade and 3D terrain is not a profile overlay: it is a bare source on a TileJSON entry of its own
    for (const [sourceId, spec] of Object.entries(map.getStyle?.().sources ?? {})) {
        const match = /^cloudtak-tilejson:\/\/(-\d+)$/.exec(String((spec as { url?: unknown }).url ?? ''));
        const basemapId = match ? terrainBasemapOfTileJSONId(Number(match[1])) : undefined;
        if (basemapId === undefined || (only ? !only.has(basemapId) : !packsOf(basemapId).length)) continue;
        (map.getSource(sourceId) as ReloadableSource | undefined)?.setUrl?.(tileJSONSourceUrl(Number(match![1])));
    }
}
