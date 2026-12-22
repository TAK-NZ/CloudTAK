/**
 * Per-basemap sprite and terrain settings.
 *
 * A basemap or overlay can carry its own MapLibre sprite sheet. It is stored in the basemap's
 * `tilejson` column as a JSON object next to any other TileJSON fields:
 *
 *   {"sprite": "https://host/path/sprites", "spriteId": "aws-standard-light"}
 *
 * MapLibre appends `.json`, `.png` and the `@2x` variants to the sprite URL, and the style
 * layers reference its images as `<spriteId>:<name>`.
 *
 * The terrain (raster-dem) basemap to use under a basemap is kept in the server wide
 * `map::terrain::by-basemap` setting as `{ "<basemap id>": <terrain basemap id> }`.
 */
export const SPRITE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface SpriteConfig {
    id: string;
    url: string;
}

export type TerrainByBasemap = Record<string, number>;

/** The sprite described by an overlay's TileJSON, if it has a usable one */
export function spriteFromTileJSON(tilejson: { sprite?: unknown; spriteId?: unknown } | null | undefined): SpriteConfig | null {
    if (!tilejson) return null;
    const { sprite, spriteId } = tilejson;
    if (typeof sprite !== 'string' || typeof spriteId !== 'string') return null;
    if (!sprite || !SPRITE_ID_PATTERN.test(spriteId)) return null;
    return { id: spriteId, url: sprite };
}

/** Whether a basemap's `tilejson` value is a TileJSON URL rather than a JSON object */
export function isTileJSONUrl(tilejson: string | null | undefined): boolean {
    return !!tilejson && /^https?:\/\//.test(tilejson.trim());
}

function parseBlob(tilejson: string | null | undefined): Record<string, unknown> | null {
    if (!tilejson || !tilejson.trim() || isTileJSONUrl(tilejson)) return {};
    try {
        const parsed: unknown = JSON.parse(tilejson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
        // Not JSON
    }
    return null;
}

/**
 * Whether the sprite fields can be edited for this `tilejson` value: it must be empty or a JSON
 * object. A TileJSON URL or any other text cannot also hold a sprite.
 */
export function canEditSprite(tilejson: string | null | undefined): boolean {
    if (isTileJSONUrl(tilejson)) return false;
    return parseBlob(tilejson) !== null;
}

/** The sprite URL and ID stored in a basemap's `tilejson` value, empty strings when there are none */
export function readSpriteFields(tilejson: string | null | undefined): { sprite: string; spriteId: string } {
    const blob = parseBlob(tilejson) ?? {};
    return {
        sprite: typeof blob.sprite === 'string' ? blob.sprite : '',
        spriteId: typeof blob.spriteId === 'string' ? blob.spriteId : '',
    };
}

/**
 * Set or clear the sprite fields in a basemap's `tilejson` value, keeping any other fields.
 * Returns an empty string when nothing is left, so the column goes back to empty.
 */
export function writeSpriteFields(tilejson: string | null | undefined, sprite: string, spriteId: string): string {
    const blob = { ...(parseBlob(tilejson) ?? {}) };
    delete blob.sprite;
    delete blob.spriteId;
    const url = sprite.trim();
    const id = spriteId.trim();
    if (url) blob.sprite = url;
    if (id) blob.spriteId = id;
    return Object.keys(blob).length ? JSON.stringify(blob) : '';
}

/** Problems with the sprite fields as typed, or null when they are fine to save */
export function spriteFieldsError(sprite: string, spriteId: string): string | null {
    const url = sprite.trim();
    const id = spriteId.trim();
    if (!url && !id) return null;
    if (!url) return 'Sprite URL is required when a Sprite ID is set';
    if (!id) return 'Sprite ID is required when a Sprite URL is set';
    if (!SPRITE_ID_PATTERN.test(id)) return 'Sprite ID can only use lowercase letters, numbers and hyphens (40 characters at most)';
    if (id === 'default') return 'Sprite ID "default" is reserved';
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return 'Sprite URL is not a valid URL';
    }
    if (parsed.protocol !== 'https:') return 'Sprite URL must use https';
    if (parsed.search || parsed.hash) return 'Sprite URL must not have a query or fragment';
    return null;
}

/** The terrain (raster-dem) basemap assigned to a basemap, or null when it uses the default terrain */
export function terrainIdForBasemap(
    terrain: TerrainByBasemap | null | undefined,
    basemapId: string | number | null | undefined,
): number | null {
    if (!terrain || basemapId === null || basemapId === undefined) return null;
    const id = terrain[String(basemapId)];
    return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

/** The terrain basemap for the first of the visible basemaps that has one */
export function activeTerrainId(
    terrain: TerrainByBasemap | null | undefined,
    visibleBasemapIds: Array<string | number | null | undefined>,
): number | null {
    for (const basemapId of visibleBasemapIds) {
        const id = terrainIdForBasemap(terrain, basemapId);
        if (id !== null) return id;
    }
    return null;
}

/** `terrain` with `basemapId` set to `terrainId`, or removed when `terrainId` is null */
export function withTerrain(
    terrain: TerrainByBasemap | null | undefined,
    basemapId: string | number,
    terrainId: number | null,
): TerrainByBasemap {
    const next = { ...(terrain ?? {}) };
    if (terrainId === null) delete next[String(basemapId)];
    else next[String(basemapId)] = terrainId;
    return next;
}

/**
 * Id of the TileJSON entry that serves a terrain basemap's tiles. Overlay entries use the profile
 * overlay id, and the internal overlays use small negative ids, so a terrain basemap gets an id
 * far below both.
 */
export function terrainTileJSONId(basemapId: number): number {
    return -1_000_000 - basemapId;
}
/** The terrain basemap a TileJSON entry id (see `terrainTileJSONId`) stands for, or undefined for any other entry */
export function terrainBasemapOfTileJSONId(entryId: number): number | undefined {
    return entryId < -1_000_000 ? -1_000_000 - entryId : undefined;
}
