import type { InjectionKey } from 'vue';

/**
 * Work that has to be saved together with the basemap but lives in its own part of the form. The basemap editor
 * provides the set and runs every hook after the basemap itself is saved, so the part can use its own API calls
 * without the editor knowing what it is.
 */
export type SaveHook = (basemapId: number) => Promise<void>;
export const SAVE_HOOKS: InjectionKey<Set<SaveHook>> = Symbol('basemap-save-hooks');
