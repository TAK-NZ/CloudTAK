import { beforeEach, describe, expect, it, vi } from 'vitest';
const made = vi.hoisted(() => ({ apis: 0 }));
vi.mock('../../plugin.ts', () => ({
    PluginAPI: class {
        constructor() {
            made.apis++;
        }
    },
}));
import { startBoardPlugins } from '../plugin-board.ts';
import type { BoardEntries } from '../plugin-board.ts';
function plugin(enable = vi.fn(async () => undefined)) {
    const install = vi.fn(async (...args: unknown[]) => {
        void args;
        return { enable, disable: vi.fn(async () => undefined) };
    });
    return { install, enable, entry: async () => ({ default: { install } as never }) };
}
beforeEach(() => {
    made.apis = 0;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
describe('the plugins of the Event Board page', () => {
    it('loads nothing when no plugin has a board entry', async () => {
        expect(await startBoardPlugins({} as never, {} as never, {} as never, {})).toBe(0);
        expect(made.apis).toBe(0);
    });
    it('installs and enables each plugin that has a board entry, with one plugin API', async () => {
        const a = plugin();
        const b = plugin();
        const entries: BoardEntries = { '../plugins/a/board.ts': a.entry, '../plugins/b/board.ts': b.entry };
        expect(await startBoardPlugins('app' as never, 'router' as never, 'pinia' as never, entries)).toBe(2);
        expect(made.apis).toBe(1);
        expect(a.install).toHaveBeenCalledTimes(1);
        expect(a.install.mock.calls[0][0]).toBe('app');
        expect(a.enable).toHaveBeenCalledTimes(1);
        expect(b.enable).toHaveBeenCalledTimes(1);
    });
    it('leaves out a plugin that cannot be loaded or started, and starts the rest', async () => {
        const good = plugin();
        const broken = plugin(vi.fn(async () => { throw new Error('boom'); }));
        const entries: BoardEntries = {
            '../plugins/missing/board.ts': async () => { throw new Error('no such module'); },
            '../plugins/broken/board.ts': broken.entry,
            '../plugins/good/board.ts': good.entry,
        };
        expect(await startBoardPlugins({} as never, {} as never, {} as never, entries)).toBe(1);
        expect(good.enable).toHaveBeenCalledTimes(1);
        expect(console.error).toHaveBeenCalledTimes(2);
    });
});
