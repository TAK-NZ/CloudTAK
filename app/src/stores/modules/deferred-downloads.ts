/*
* What Data saver is holding back, and the one place that fetches it (TAK-NZ/CloudTAK#354).
*
* In low-data mode the icon sets and the sprite refresh are not fetched in the background. Missing icons are still
* fetched one at a time as the map needs them. The held-back work is fetched when the user taps "Update now" in
* Settings, Data Use, or by itself when the link is no longer constrained.
*
* Offline maps are not held here: they are only ever started by the user, and the pack screen asks first.
*/
import { reactive } from 'vue';
import { onLowDataState } from '../../utils/low-data-state.ts';
import { deferredSpriteCount, onDeferredSprites, refreshDeferredSprites } from './sprite-cache.ts';

export const deferred = reactive({
    /** Iconsets waiting for a better link, or still to finish while an update runs */
    iconsets: 0,
    /** Sprite sheets whose refresh is waiting */
    sprites: 0,
    /** An update is under way */
    running: false,
    /** Iconsets the running update started with, for "1 of 2" */
    total: 0,
    /** When the last update finished without an error; null until one has this session */
    lastUpdated: null as number | null,
    /** What went wrong in the last update, if anything */
    error: null as string | null,
});

type Hooks = {
    /** Fetch every iconset that is new or changed, whatever the link */
    syncIconsNow: () => Promise<void>;
};

let hooks: Hooks | undefined;

/** How many things are waiting */
export function waitingCount(): number {
    return deferred.iconsets + deferred.sprites;
}

/** The worker reports how many iconsets are still waiting */
export function setDeferredIconsets(count: number): void {
    deferred.iconsets = Math.max(0, count);
    if (!deferred.running) deferred.total = deferred.iconsets;
}

/** Fetch what was held back. Resolves when it is done; a second call while one runs joins that one */
let current: Promise<void> | undefined;
export function updateDeferredNow(): Promise<void> {
    if (current) return current;
    if (!hooks) return Promise.resolve();
    const run = hooks;
    deferred.running = true;
    deferred.error = null;
    deferred.total = deferred.iconsets;
    current = (async () => {
        const results = await Promise.allSettled([run.syncIconsNow(), refreshDeferredSprites()]);
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) {
            deferred.error = failed.reason instanceof Error ? failed.reason.message : String(failed.reason);
        } else {
            // The worker reports the same, but its message can arrive after this call returns
            deferred.iconsets = 0;
            deferred.lastUpdated = Date.now();
        }
    })().finally(() => {
        deferred.running = false;
        current = undefined;
    });
    return current;
}

/**
 * Start following Data saver. When it turns off, whatever was held back is fetched. Returns the function that stops.
 * Called once the worker is ready, because the icon sync runs there.
 */
export function initDeferredDownloads(next: Hooks): () => void {
    hooks = next;
    deferred.sprites = deferredSpriteCount();
    const stopSprites = onDeferredSprites((count) => { deferred.sprites = count; });
    const stopLowData = onLowDataState((on) => {
        if (!on && waitingCount() > 0) {
            void updateDeferredNow().catch((err) => console.warn('Failed to update what Data saver held back', err));
        }
    });
    return () => {
        stopSprites();
        stopLowData();
        hooks = undefined;
    };
}
