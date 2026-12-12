import { describe, it, expect, vi } from 'vitest';
import { DrawToolManager } from './draw-tools.ts';

const tool = (key: string, action = () => undefined) => ({ key, label: key, icon: {}, action });

describe('DrawToolManager', () => {
    it('adds a tool, replaces one with the same key and removes it', () => {
        const manager = new DrawToolManager();
        manager.add(tool('wasp'));
        manager.add({ ...tool('wasp'), label: 'WASP' });
        expect(manager.tools.value.map((t) => t.label)).toEqual(['WASP']);
        manager.remove('wasp');
        expect(manager.tools.value).toEqual([]);
    });

    it('refuses a key of the app or one that is not safe', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const manager = new DrawToolManager();
        for (const key of ['point', 'lasso', '', 'Wasp', 'a b']) manager.add(tool(key));
        expect(manager.tools.value).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(5);
        warn.mockRestore();
    });

    it('keeps a tool that throws from breaking the list', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const manager = new DrawToolManager();
        manager.add(tool('bad', () => { throw new Error('no'); }));
        expect(() => manager.tools.value[0].action()).not.toThrow();
        warn.mockRestore();
    });
});
