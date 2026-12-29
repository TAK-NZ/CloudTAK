/*
* Sprite sheets of other hosts, added after the start instead of before it (TAK-NZ/CloudTAK#391).
*
* The map style names nine sprite sheets: our own (2 MB) and eight of other basemap hosts (Open Waters 1.8 MB, Amazon
* Location 2 MB in six sheets, LINZ 0.3 MB). MapLibre's `idle` event, which the start waits for, does not fire until all of
* them are loaded, so on a first launch they were 4 of the 10 MB the start needed (250 kbps: 236 s, 80 kbps: 760 s). With
* data saver on, the sheets of other hosts are added after the map is up, one at a time, and the map picks their images up as
* they arrive (the images of a named sprite are skipped by the icon resolver, see stores/modules/icons.ts).
*/
import { whenStyle } from './map-style.ts';

export interface SpriteSource {
    id: string;
    url: string;
}
/** The part of a MapLibre map this needs */
export interface SpriteMap {
    getStyle(): unknown;
    addSprite(id: string, url: string): unknown;
    once(type: 'idle', listener: () => void): unknown;
    on(type: 'styledata', listener: () => void): unknown;
    off(type: 'idle' | 'styledata', listener: () => void): unknown;
}
/** The longest to wait for one sheet before moving on to the next */
export const SPRITE_STEP_TIMEOUT_MS = 120_000;
function nextIdle(map: SpriteMap, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            map.off('idle', done);
            resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        map.once('idle', done);
    });
}
/** Add the sheets one by one, each after the map has gone idle from the one before. Stops when `cancelled()` is true */
export async function addSpritesInOrder(
    map: SpriteMap,
    sprites: readonly SpriteSource[],
    cancelled: () => boolean,
    timeoutMs: number = SPRITE_STEP_TIMEOUT_MS
): Promise<void> {
    for (const sprite of sprites) {
        if (cancelled()) return;
        try {
            // A sheet can take minutes on a slow link, long enough for the context to be lost, see utils/map-style.ts
            await whenStyle(map);
            if (cancelled()) return;

            // Registered before the sheet is asked for, so an idle that comes at once is not missed
            const idle = nextIdle(map, timeoutMs);
            map.addSprite(sprite.id, sprite.url);
            await idle;
        } catch (err) {
            // A sheet that cannot be added (already there, map torn down) must not stop the others
            console.warn(`Could not add the sprite ${sprite.id}`, err);
        }
    }
}
