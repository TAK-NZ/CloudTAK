import type { App } from 'vue';
import type { Router } from 'vue-router';
import type { Pinia } from 'pinia';
import type { PluginStatic } from '../plugin.ts';
/** The board entries of the plugins that have one: `plugins/<name>/board.ts`, each loaded only when the page asks for it */
export type BoardEntries = Record<string, () => Promise<{ default: PluginStatic }>>;
/**
 * Start the plugins that take part in the Event Board page. That page has no map, so a plugin does not run there as it does in the
 * app: only a plugin with a `board.ts` entry is started, and the entry adds only what the Event Board offers (tabs of an Event, rows
 * on its cards, rules of its Columns). A plugin that fails to load or start is left out and leaves the page as it is. The plugin
 * API is loaded only when there is such an entry, so a page with none does not carry it
 */
export async function startBoardPlugins(app: App, router: Router, pinia: Pinia, entries: BoardEntries): Promise<number> {
    const paths = Object.keys(entries);
    if (!paths.length) return 0;
    const { PluginAPI } = await import('../plugin.ts');
    const api = new PluginAPI(app, router, pinia);
    let started = 0;
    for (const path of paths) {
        try {
            const plugin = (await entries[path]()).default;
            const instance = await plugin.install(app, api);
            await instance.enable();
            started++;
        } catch (err) {
            console.error(`Failed to start the board part of plugin '${path}'`, err);
        }
    }
    return started;
}
