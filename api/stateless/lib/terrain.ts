import type ConfigStateless from '../config.js';
import { Basemap_Type } from '../../common/enums.js';
import BasemapControl from './control/basemap.js';

/** Highest zoom level used for a lookup, one tile pixel is a few metres across at this level */
const MAX_LOOKUP_ZOOM = 15;

const REQUEST_TIMEOUT_MS = 10000;

/**
 * Offset of the second point of the line sent to the tile server, in degrees (about 0.1 m).
 * The tile server samples elevations along a line and finds nothing to read for a line with a
 * single point, the sample at distance 0 is the first point itself
 */
const LINE_OFFSET = 0.000001;

/**
 * Look up the real-world elevation (in meters) at a given lng/lat from the default terrain
 * (raster-dem) basemap, using the elevation endpoint of the PMTiles tile server.
 *
 * This deliberately avoids MapLibre GL JS's queryTerrainElevation(), which
 * only returns a value once 3D terrain rendering has been enabled via
 * map.setTerrain() - a GPU-heavy mode that isn't otherwise needed for a
 * one-off elevation lookup, and can be unreliable/crash-prone on constrained
 * hardware.
 *
 * The request carries the token of the user that asked, so the tile server applies the same
 * access rules as for that user's own tile requests.
 *
 * Returns null if no terrain basemap is configured, the point falls outside
 * its tiles, or the tile server can't produce a value.
 */
export async function getElevation(
    config: ConfigStateless,
    token: string,
    longitude: number,
    latitude: number,
): Promise<number | null> {
    try {
        const terrainSetting = await config.models.Setting.typed('map::terrain', null);
        const terrainId = terrainSetting.value;
        if (!terrainId) return null;

        const basemap = await new BasemapControl(config).fromUnchecked(Number(terrainId));
        if (basemap.type !== Basemap_Type.TERRAIN) return null;

        const res = await fetch(`${config.BASEMAP_TILES_URL}/${basemap.id}/elevation`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        [longitude, latitude],
                        [longitude + (longitude < 180 - 2 * LINE_OFFSET ? LINE_OFFSET : -LINE_OFFSET), latitude],
                    ],
                },
                samples: 2,
                zoom: Math.min(basemap.maxzoom ?? MAX_LOOKUP_ZOOM, MAX_LOOKUP_ZOOM),
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (!res.ok) {
            console.warn(`Elevation lookup failed: tile server returned ${res.status}`);
            return null;
        }

        const body = await res.json() as { samples?: Array<{ elevation?: number | null }> };
        const elevation = body.samples?.[0]?.elevation;

        return typeof elevation === 'number' && Number.isFinite(elevation) ? elevation : null;
    } catch (err) {
        console.warn('Elevation lookup failed:', err instanceof Error ? err.message : String(err));
        return null;
    }
}

/** Zoom of a profile, its pixels are tens of metres and a long line stays within a few tiles */
const PROFILE_ZOOM = 12;

export type ProfileSample = {
    /** Metres along the line from its start */
    distance: number;
    /** Metres above sea level, null where the terrain has no tile */
    elevation: number | null;
};

/**
 * Elevations along a straight line, from the same terrain basemap and tile server as getElevation().
 * The tile server spaces its samples between 25 m and 250 m apart, whatever number is asked for.
 *
 * Returns null if no terrain basemap is configured, the line crosses the antimeridian (which the
 * tile server would cover the long way round) or the tile server can't produce a value anywhere.
 */
export async function getElevationProfile(
    config: ConfigStateless,
    token: string,
    from: [number, number],
    to: [number, number],
    samples: number,
): Promise<ProfileSample[] | null> {
    if (Math.abs(to[0] - from[0]) > 180) return null;

    try {
        const terrainSetting = await config.models.Setting.typed('map::terrain', null);
        const terrainId = terrainSetting.value;
        if (!terrainId) return null;

        const basemap = await new BasemapControl(config).fromUnchecked(Number(terrainId));
        if (basemap.type !== Basemap_Type.TERRAIN) return null;

        const res = await fetch(`${config.BASEMAP_TILES_URL}/${basemap.id}/elevation`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
                geometry: { type: 'LineString', coordinates: [from, to] },
                samples,
                zoom: Math.min(basemap.maxzoom ?? PROFILE_ZOOM, PROFILE_ZOOM),
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (!res.ok) {
            console.warn(`Elevation profile failed: tile server returned ${res.status}`);
            return null;
        }

        // The tile server measures the line in kilometres
        const body = await res.json() as { samples?: Array<{ distance: number; elevation?: number | null }> };
        const profile = (body.samples ?? []).map((sample) => ({
            distance: sample.distance * 1000,
            elevation: typeof sample.elevation === 'number' && Number.isFinite(sample.elevation) ? sample.elevation : null,
        }));

        return profile.some((sample) => sample.elevation !== null) ? profile : null;
    } catch (err) {
        console.warn('Elevation profile failed:', err instanceof Error ? err.message : String(err));
        return null;
    }
}
