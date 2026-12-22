/*
* Offline packs of a basemap: hosted PMTiles tilesets an admin made downloadable for offline use.
* The pack list is kept in basemap_offline. What each pack contains is read from the file.
*/
import Err from '@openaddresses/batch-error';
import Schema from '@openaddresses/batch-schema';
import { Type, Static } from '@sinclair/typebox';
import { eq, sql } from 'drizzle-orm';
import Auth from '../../common/auth.js';
import S3 from '../../common/aws/s3.js';
import { Basemap, BasemapOffline } from '../../common/schema.js';
import type { BasemapOfflinePackEntry } from '../../common/schema.js';
import { Basemap_Type, BasemapTerrain_Encoding } from '../../common/enums.js';
import BasemapControl from '../lib/control/basemap.js';
import { packInfo, packIssues, tilesetKey, TILESET_PATTERN } from '../lib/pmtiles-info.js';
import type { PackInfo, PackIssue } from '../lib/pmtiles-info.js';
import type ConfigStateless from '../config.js';

const MAX_PACKS = 200;
// A resumed download asks this endpoint again, so the link only has to outlast the request that follows it
const DOWNLOAD_LINK_SECONDS = 3600;
const RASTER_TILE_TYPES = ['png', 'jpeg', 'webp', 'avif'];
// Elevation tiles hold a height in their pixel values, so a lossy format would change the heights
const TERRAIN_TILE_TYPES = ['png', 'webp'];

const Bounds = Type.Array(Type.Number(), { minItems: 4, maxItems: 4 });

const OfflinePackResponse = Type.Object({
    tileset: Type.String(),
    label: Type.String(),
    group: Type.String(),
    available: Type.Boolean({ description: 'False when the hosted tileset no longer exists' }),
    size: Type.Integer(),
    updated: Type.Union([Type.String(), Type.Null()]),
    source_date: Type.Union([Type.String(), Type.Null()]),
    sha256: Type.Union([Type.String(), Type.Null()]),
    tile_type: Type.String(),
    bounds: Bounds,
    minzoom: Type.Integer(),
    maxzoom: Type.Integer(),
    layers: Type.Array(Type.String()),
});

const OfflineIssue = Type.Object({
    tileset: Type.String(),
    message: Type.String(),
});

const OfflineResponse = Type.Object({
    basemap: Type.Integer(),
    enabled: Type.Boolean(),
    packs: Type.Array(OfflinePackResponse),
    issues: Type.Array(OfflineIssue, { description: 'Reasons the packs do not fit together. Empty when they are consistent' }),
});

const OfflineInput = Type.Object({
    enabled: Type.Boolean(),
    packs: Type.Array(Type.Object({
        tileset: Type.String({ pattern: TILESET_PATTERN, description: 'Hosted tileset name, without public/ and .pmtiles' }),
        label: Type.String({ minLength: 1, maxLength: 100 }),
        group: Type.String({ maxLength: 50, default: '' }),
    }), { maxItems: MAX_PACKS }),
});

const OfflineCatalogResponse = Type.Object({
    total: Type.Integer(),
    items: Type.Array(Type.Object({
        id: Type.Integer(),
        name: Type.String(),
        type: Type.String(),
        attribution: Type.Union([Type.String(), Type.Null()]),
        packs: Type.Array(OfflinePackResponse),
    })),
});

function view(entry: BasemapOfflinePackEntry, info: PackInfo | null): Static<typeof OfflinePackResponse> {
    return {
        tileset: entry.tileset,
        label: entry.label,
        group: entry.group,
        available: info !== null,
        size: info?.size ?? 0,
        updated: info?.updated ?? null,
        source_date: info?.source_date ?? null,
        sha256: info?.sha256 ?? null,
        tile_type: info?.tile_type ?? 'unknown',
        bounds: info?.bounds ?? [0, 0, 0, 0],
        minzoom: info?.minzoom ?? 0,
        maxzoom: info?.maxzoom ?? 0,
        layers: info?.layers ?? [],
    };
}

/** Read the packs' files, a few at a time so a long list does not open a connection per pack at once */
async function infos(entries: Array<BasemapOfflinePackEntry>): Promise<Array<PackInfo | null>> {
    const out: Array<PackInfo | null> = [];
    for (let i = 0; i < entries.length; i += 6) {
        out.push(...await Promise.all(entries.slice(i, i + 6).map((entry) => packInfo(entry.tileset))));
    }
    return out;
}

function issuesOf(found: Array<PackInfo | null>): Array<PackIssue> {
    return packIssues(found.filter((info): info is PackInfo => info !== null));
}

export default async function router(schema: Schema, config: ConfigStateless) {
    const basemapControl = new BasemapControl(config);

    async function load(basemapId: number): Promise<{ enabled: boolean; packs: Array<BasemapOfflinePackEntry> }> {
        const rows = await config.pg.select().from(BasemapOffline).where(eq(BasemapOffline.basemap, basemapId));
        return rows[0] ?? { enabled: false, packs: [] };
    }

    await schema.get('/basemap/:basemapid/offline', {
        name: 'Get Basemap Offline Packs',
        group: 'BaseMap',
        description: 'The offline packs of a basemap. Only a System Administrator sees the list of a basemap that has offline downloads switched off',
        params: Type.Object({
            basemapid: Type.Integer({ minimum: 1 }),
        }),
        res: OfflineResponse,
        security: Auth.security({}),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const basemap = await config.models.Basemap.from(req.params.basemapid);
            basemapControl.assertAccess(user, basemap);

            const offline = await load(basemap.id);
            if (!offline.enabled && !user.is_admin()) {
                res.json({ basemap: basemap.id, enabled: false, packs: [], issues: [] });
                return;
            }

            const found = await infos(offline.packs);
            res.json({
                basemap: basemap.id,
                enabled: offline.enabled,
                packs: offline.packs.map((entry, i) => view(entry, found[i])),
                issues: issuesOf(found),
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/basemap/:basemapid/offline', {
        name: 'Set Basemap Offline Packs',
        group: 'BaseMap',
        description: 'Switch offline downloads of a basemap on or off and replace its list of packs. Every pack must be a hosted tileset and the packs must fit together: the same kind of tile, zoom range, source date and vector layers',
        params: Type.Object({
            basemapid: Type.Integer({ minimum: 1 }),
        }),
        body: OfflineInput,
        res: OfflineResponse,
        security: Auth.security({ admin: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req, { admin: true });
            const basemap = await config.models.Basemap.from(req.params.basemapid);

            // The client answers a tile no pack holds with a flat tile, and only knows the mapbox encoding for it
            if (basemap.type === Basemap_Type.TERRAIN && basemap.encoding !== BasemapTerrain_Encoding.MAPBOX) {
                throw new Err(400, null, `Offline packs of a terrain basemap need the ${BasemapTerrain_Encoding.MAPBOX} encoding, this one has ${basemap.encoding}`);
            }

            const entries: Array<BasemapOfflinePackEntry> = req.body.packs.map((pack) => ({
                tileset: pack.tileset,
                label: pack.label.trim(),
                group: (pack.group ?? '').trim(),
            }));
            if (entries.some((entry) => entry.label.length === 0)) {
                throw new Err(400, null, 'Every pack needs a label');
            }
            const seen = new Set<string>();
            for (const entry of entries) {
                if (seen.has(entry.tileset)) throw new Err(400, null, `Hosted tileset ${entry.tileset} is listed twice`);
                seen.add(entry.tileset);
            }

            const found = await infos(entries);
            for (const [i, info] of found.entries()) {
                if (!info) throw new Err(400, null, `Hosted tileset ${entries[i].tileset} does not exist`);
                const allowed = basemap.type === Basemap_Type.TERRAIN
                    ? TERRAIN_TILE_TYPES
                    : basemap.type === Basemap_Type.RASTER ? RASTER_TILE_TYPES : ['mvt'];
                if (!allowed.includes(info.tile_type)) {
                    throw new Err(400, null, `Hosted tileset ${entries[i].tileset} holds ${info.tile_type} tiles, which do not fit a ${basemap.type} basemap`);
                }
            }

            const issues = issuesOf(found);
            if (issues.length) {
                throw new Err(400, null, issues.slice(0, 3).map((issue) => `${issue.tileset}: ${issue.message}`).join('. '));
            }

            await config.pg.insert(BasemapOffline)
                .values({ basemap: basemap.id, enabled: req.body.enabled, packs: entries })
                .onConflictDoUpdate({
                    target: BasemapOffline.basemap,
                    set: { enabled: req.body.enabled, packs: entries, updated: sql`Now()` },
                });

            res.json({
                basemap: basemap.id,
                enabled: req.body.enabled,
                packs: entries.map((entry, i) => view(entry, found[i])),
                issues: [],
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/offline/tileset/:tileset', {
        name: 'Get Offline Tileset',
        group: 'BaseMap',
        description: 'What a hosted tileset says about itself (size, area, zoom range, layers, source date, checksum), for choosing it as an offline pack',
        params: Type.Object({
            tileset: Type.String({ pattern: TILESET_PATTERN }),
        }),
        res: OfflinePackResponse,
        security: Auth.security({ admin: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req, { admin: true });
            const info = await packInfo(req.params.tileset);
            if (!info) throw new Err(404, null, `Hosted tileset ${req.params.tileset} does not exist`);
            res.json(view({ tileset: info.tileset, label: '', group: '' }, info));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/offline/basemap', {
        name: 'List Offline Basemaps',
        group: 'BaseMap',
        description: 'The basemaps this user can see that offer packs for offline use, with the packs',
        res: OfflineCatalogResponse,
        security: Auth.security({}),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);

            const rows = await config.pg.select({
                basemap: Basemap,
                offline: BasemapOffline,
            })
                .from(BasemapOffline)
                .innerJoin(Basemap, eq(Basemap.id, BasemapOffline.basemap))
                .where(eq(BasemapOffline.enabled, true));

            const items: Array<Static<typeof OfflineCatalogResponse>['items'][number]> = [];
            for (const row of rows) {
                try {
                    basemapControl.assertAccess(user, row.basemap);
                } catch {
                    continue;
                }
                const found = await infos(row.offline.packs);
                const packs = row.offline.packs
                    .map((entry, i) => ({ entry, info: found[i] }))
                    .filter((pack): pack is { entry: BasemapOfflinePackEntry; info: PackInfo } => pack.info !== null)
                    .map((pack) => view(pack.entry, pack.info));
                if (!packs.length) continue;
                items.push({
                    id: row.basemap.id,
                    name: row.basemap.name,
                    type: row.basemap.type,
                    attribution: row.basemap.attribution,
                    packs,
                });
            }

            res.json({ total: items.length, items });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/basemap/:basemapid/offline/pack/:tileset/download', {
        name: 'Download Basemap Offline Pack',
        group: 'BaseMap',
        description: 'Redirect to a short-lived link that downloads an offline pack straight from storage. A download that is resumed asks here again and gets a fresh link',
        params: Type.Object({
            basemapid: Type.Integer({ minimum: 1 }),
            tileset: Type.String({ pattern: TILESET_PATTERN }),
        }),
        query: Type.Object({
            token: Type.Optional(Type.String()),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const basemap = await config.models.Basemap.from(req.params.basemapid);
            basemapControl.assertAccess(user, basemap);

            const offline = await load(basemap.id);
            if (!offline.enabled || !offline.packs.some((pack) => pack.tileset === req.params.tileset)) {
                throw new Err(404, null, 'No such offline pack');
            }
            if (!await S3.exists(tilesetKey(req.params.tileset))) {
                throw new Err(404, null, 'The hosted tileset of this pack no longer exists');
            }

            const link = await S3.presign(tilesetKey(req.params.tileset), DOWNLOAD_LINK_SECONDS);
            res.setHeader('Cache-Control', 'no-store');
            res.redirect(302, link);
        } catch (err) {
            Err.respond(err, res);
        }
    });
}
