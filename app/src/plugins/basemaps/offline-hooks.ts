import { provide } from 'vue';
import type { InjectionKey } from 'vue';

/**
 * Work that has to be saved together with the basemap but lives in its own part of the form. The basemap editor
 * provides the set and runs every hook after the basemap itself is saved, so the part can use its own API calls
 * without the editor knowing what it is.
 */
export type SaveHook = (basemapId: number) => Promise<void>;
export const SAVE_HOOKS: InjectionKey<Set<SaveHook>> = Symbol('basemap-save-hooks');

/**
 * Called by every editor that shows the basemap form (the Basemaps menu and the Admin page), which provides the set of
 * hooks to the parts of the form that save themselves. `take()` gives the hooks to run after the basemap is saved. Call it
 * when Save is pressed, before the spinner replaces the form: the spinner unmounts the parts, and each one removes its hook
 * from the set when it goes.
 */
export function provideSaveHooks(): { take(): Array<SaveHook> } {
    const hooks = new Set<SaveHook>();
    provide(SAVE_HOOKS, hooks);
    return { take: () => [...hooks] };
}
