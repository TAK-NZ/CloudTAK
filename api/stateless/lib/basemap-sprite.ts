import Err from '@openaddresses/batch-error';

/**
 * A basemap or overlay can carry its own MapLibre sprite sheet. The sprite is stored in the
 * basemap's existing `tilejson` text column as a JSON object next to any other TileJSON
 * fields, so no schema change is needed:
 *
 *   {"sprite": "https://host/path/sprites", "spriteId": "aws-standard-light"}
 *
 * MapLibre appends `.json`, `.png` and the `@2x` variants to `sprite`. Style layers reference
 * the images as `<spriteId>:<name>`. The browser loads the sprite straight from its host, so
 * the host has to be in CLOUDTAK_TILE_ORIGINS or the CSP blocks it.
 */
export const SPRITE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SPRITE_URL_MAX = 2048;
// `default` is the built-in CoT sprite, whose images are not prefixed
const RESERVED_SPRITE_IDS = new Set(['default']);

export interface SpriteConfig {
    sprite?: string;
    spriteId?: string;
}

/** The sprite fields of a `tilejson` column value, or an empty object if it is not a JSON object */
export function parseSpriteConfig(tilejson: string | null | undefined): SpriteConfig {
    if (!tilejson || tilejson.startsWith('http://') || tilejson.startsWith('https://')) return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(tilejson);
    } catch {
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const blob = parsed as Record<string, unknown>;
    const out: SpriteConfig = {};
    if (blob.sprite !== undefined) out.sprite = blob.sprite as string;
    if (blob.spriteId !== undefined) out.spriteId = blob.spriteId as string;
    return out;
}

/**
 * Check the sprite fields of a `tilejson` value that is about to be saved. Values without sprite
 * fields (TileJSON URLs, other blobs) are left alone. Setting or changing the sprite is admin
 * only, since every user who sees the basemap then loads that URL in their browser.
 */
export function validateSpriteConfig(
    tilejson: string | null | undefined,
    opts: {
        admin: boolean;
        existing?: string | null;
        /** Hostnames from CLOUDTAK_TILE_ORIGINS. Pass `null` to skip the CSP host check */
        trustedHostnames: Set<string> | null;
    },
): void {
    const next = parseSpriteConfig(tilejson);
    if (next.sprite === undefined && next.spriteId === undefined) return;

    const current = parseSpriteConfig(opts.existing);
    if (!opts.admin && next.sprite === current.sprite && next.spriteId === current.spriteId) return;
    if (!opts.admin) throw new Err(400, null, 'Only System Admin can set a Basemap sprite');

    if (typeof next.sprite !== 'string' || !next.sprite) {
        throw new Err(400, null, 'A sprite URL is required when a sprite ID is set');
    }
    if (typeof next.spriteId !== 'string' || !SPRITE_ID_PATTERN.test(next.spriteId)) {
        throw new Err(400, null, 'A sprite ID of lowercase letters, numbers and hyphens (max 40) is required with a sprite URL');
    }
    if (RESERVED_SPRITE_IDS.has(next.spriteId)) {
        throw new Err(400, null, `Sprite ID "${next.spriteId}" is reserved`);
    }
    if (next.sprite.length > SPRITE_URL_MAX) {
        throw new Err(400, null, 'Sprite URL is too long');
    }

    let url: URL;
    try {
        url = new URL(next.sprite);
    } catch {
        throw new Err(400, null, 'Sprite URL is not a valid URL');
    }
    if (url.protocol !== 'https:') throw new Err(400, null, 'Sprite URL must use https');
    if (url.username || url.password) throw new Err(400, null, 'Sprite URL must not contain credentials');
    if (url.search || url.hash) {
        throw new Err(400, null, 'Sprite URL must not have a query or fragment: MapLibre appends .json and .png to it');
    }
    if (opts.trustedHostnames && !opts.trustedHostnames.has(url.hostname)) {
        throw new Err(400, null, `Sprite host ${url.hostname} must be listed in CLOUDTAK_TILE_ORIGINS, otherwise the browser blocks it`);
    }
}
