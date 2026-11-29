import type { ErrorEvent, Map as MapLibreMap } from 'maplibre-gl';
import type { SpriteConfig } from './basemap-config.ts';

/** Sprites this module added to a map, by sprite id. Built-in sprites in the map style are not listed. */
const added = new WeakMap<MapLibreMap, Map<string, string>>();

const LOAD_TIMEOUT_MS = 10_000;

/**
 * Resolves once the sprite's images are on the map, once loading it fails, or after a timeout (the
 * map keeps loading either way)
 */
function whenSpriteLoaded(map: MapLibreMap, sprite: SpriteConfig): Promise<void> {
    const loaded = () => map.listImages().some((name) => name.startsWith(`${sprite.id}:`));
    if (loaded()) return Promise.resolve();
    return new Promise((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            map.off('styledata', check);
            map.off('error', failed);
            resolve();
        };
        const check = () => {
            if (loaded()) finish();
        };
        // MapLibre reports a sprite that cannot be fetched (blocked by the CSP, 404) as an error
        // naming the .json or .png URL it tried
        const failed = (event: ErrorEvent) => {
            const url = (event.error as { url?: string } | undefined)?.url;
            if (String(url ?? '').startsWith(sprite.url)) {
                console.warn(`Sprite "${sprite.id}" could not be loaded from ${sprite.url}`);
                finish();
            }
        };
        const timer = setTimeout(finish, LOAD_TIMEOUT_MS);
        map.on('styledata', check);
        map.on('error', failed);
    });
}

/**
 * Make a basemap's sprite available to the map. A sprite id already in the map style from the
 * built-in list keeps its URL, and a different URL for it is ignored with a warning. A sprite this
 * module added earlier is replaced when its URL changed.
 */
export async function ensureSprite(map: MapLibreMap, sprite: SpriteConfig): Promise<void> {
    const mine = added.get(map) ?? new Map<string, string>();
    added.set(map, mine);

    const existing = map.getSprite().find((entry) => entry.id === sprite.id);
    if (existing) {
        if (existing.url === sprite.url) return;
        if (!mine.has(sprite.id)) {
            console.warn(`Sprite "${sprite.id}" is already registered with a different URL, ignoring ${sprite.url}`);
            return;
        }
        map.removeSprite(sprite.id);
    }

    mine.set(sprite.id, sprite.url);
    try {
        map.addSprite(sprite.id, sprite.url);
    } catch (err) {
        mine.delete(sprite.id);
        console.warn(`Failed to add sprite "${sprite.id}" from ${sprite.url}`, err);
        return;
    }
    await whenSpriteLoaded(map, sprite);
}

/** Whether a style image id belongs to a sprite registered on the map, so MapLibre loads it itself */
export function isSpriteImage(map: MapLibreMap, imageId: string): boolean {
    const colon = imageId.indexOf(':');
    if (colon <= 0) return false;
    const prefix = imageId.slice(0, colon);
    return prefix !== 'default' && map.getSprite().some((entry) => entry.id === prefix);
}
