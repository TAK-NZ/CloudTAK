import { beforeEach, describe, expect, it, vi } from 'vitest';

const hydrate = vi.hoisted(() => vi.fn());
vi.mock('../base/icon.ts', () => ({ default: { hydrate } }));
vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: vi.fn(), stdurl: (url: string) => url }));

import AtlasSync from './atlas-sync.ts';
import { WorkerMessageType } from '../utils/events.ts';

function make(lowData: boolean) {
    const posted: Array<{ type: string, body?: unknown }> = [];
    const atlas = { lowData, postMessage: vi.fn(async (msg: { type: string, body?: unknown }) => { posted.push(msg); }) };
    const sync = new AtlasSync(atlas as never);
    return { sync, atlas, posted };
}

const result = (over: Record<string, string[]> = {}) => ({ added: [], updated: [], removed: [], failed: [], deferred: [], ...over });

beforeEach(() => {
    hydrate.mockReset();
    hydrate.mockResolvedValue(result());
});

describe('AtlasSync.syncIcons with Data saver', () => {
    it('lists the iconsets without fetching them while Data saver is on, and says how many wait', async () => {
        hydrate.mockResolvedValue(result({ deferred: ['alpha', 'bravo'] }));
        const { sync, posted } = make(true);
        await sync.syncIcons();
        expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ defer: true }));
        const last = posted.filter((m) => m.type === WorkerMessageType.Deferred_Change).pop();
        expect(last?.body).toEqual({ iconsets: 2 });
    });

    it('fetches them when the user asks, even with Data saver on', async () => {
        const { sync } = make(true);
        await sync.syncIcons({ force: true });
        expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ defer: false }));
    });

    it('fetches them as usual with Data saver off', async () => {
        const { sync, posted } = make(false);
        await sync.syncIcons();
        expect(hydrate).toHaveBeenCalledWith(expect.objectContaining({ defer: false }));
        expect(posted.filter((m) => m.type === WorkerMessageType.Deferred_Change).pop()?.body).toEqual({ iconsets: 0 });
    });

    it('reports the iconsets still to fetch as each one finishes', async () => {
        hydrate.mockImplementation(async (opts: { onProgress: (done: number, total: number) => void }) => {
            opts.onProgress(1, 3);
            opts.onProgress(2, 3);
            return result();
        });
        const { sync, posted } = make(false);
        await sync.syncIcons({ force: true });
        const counts = posted.filter((m) => m.type === WorkerMessageType.Deferred_Change).map((m) => (m.body as { iconsets: number }).iconsets);
        expect(counts).toEqual([2, 1, 0]);
    });

    it('keeps a failed iconset on the waiting list', async () => {
        hydrate.mockResolvedValue(result({ failed: ['bravo'] }));
        const { sync, posted } = make(false);
        await expect(sync.syncIcons({ force: true })).rejects.toThrow('bravo');
        expect(posted.filter((m) => m.type === WorkerMessageType.Deferred_Change).pop()?.body).toEqual({ iconsets: 1 });
    });
});
