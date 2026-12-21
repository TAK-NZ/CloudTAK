import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ GET: vi.fn() }));
vi.mock('../std.ts', () => ({ server: api }));

import { db } from '../database.ts';
import {
    FULL_REFRESH_AFTER_MS,
    MAX_PROBE_GAP_MS,
    PROBE_OVERLAP_S,
    refreshSubscribedMission,
} from './mission-refresh.ts';
import type { RefreshableMission } from './mission-refresh.ts';

const MIN = 60 * 1000;
const GUID = 'c11a8f73-0000-4000-8000-000000000000';

let clock: number;
let order: string[];
let sub: RefreshableMission & {
    feature: { push: ReturnType<typeof vi.fn> };
    refresh: ReturnType<typeof vi.fn>;
    refreshRole: ReturnType<typeof vi.fn>;
};

const changes = (entries: unknown[]) => api.GET.mockResolvedValue({ data: { version: '3', type: 'Mission', data: entries }, error: undefined });
const run = () => refreshSubscribedMission(sub, () => clock);

beforeEach(async () => {
    clock = 1_800_000_000_000;
    order = [];
    await db.cache.clear();
    api.GET.mockReset();
    sub = {
        guid: GUID,
        feature: { push: vi.fn(async () => { order.push('push'); return true; }) },
        change: { headers: () => ({ MissionAuthorization: 'token' }) },
        refresh: vi.fn(async () => { order.push('refresh'); }),
        refreshRole: vi.fn(async () => { order.push('role'); }),
    };
});

describe('refreshSubscribedMission', () => {
    it('does a full refresh the first time, and pushes pending edits first', async () => {
        expect(await run()).toBe('full');

        expect(order).toEqual(['push', 'refresh']);
        expect(sub.refresh).toHaveBeenCalledWith({ refreshMission: true });
        expect(api.GET).not.toHaveBeenCalled();
    });

    it('asks the changes feed next time, and downloads nothing when it lists nothing', async () => {
        await run();
        order.length = 0;
        sub.refresh.mockClear();

        clock += 3 * MIN;
        changes([]);
        expect(await run()).toBe('unchanged');

        expect(sub.refresh).not.toHaveBeenCalled();
        expect(order).toEqual(['push', 'role']);
        const [path, init] = api.GET.mock.calls[0];
        expect(path).toBe('/api/marti/missions/{:guid}/changes');
        expect(init.params.path[':guid']).toBe(GUID);
        expect(init.params.query).toEqual({ secago: 3 * 60 + PROBE_OVERLAP_S, squashed: true });
        expect(init.headers).toEqual({ MissionAuthorization: 'token' });
    });

    it('does a full refresh when the changes feed lists something', async () => {
        await run();
        sub.refresh.mockClear();

        clock += 3 * MIN;
        changes([{ type: 'ADD_CONTENT', contentUid: 'abc' }]);
        expect(await run()).toBe('full');

        expect(sub.refresh).toHaveBeenCalledTimes(1);
        expect(sub.refreshRole).not.toHaveBeenCalled();
    });

    it.each([
        ['the request fails', () => api.GET.mockResolvedValue({ data: undefined, error: { message: 'timed out' } })],
        ['the request throws', () => api.GET.mockRejectedValue(new TypeError('Failed to fetch'))],
        ['the answer has no list', () => api.GET.mockResolvedValue({ data: {}, error: undefined })],
    ])('does a full refresh when it cannot tell: %s', async (_name, arrange) => {
        await run();
        sub.refresh.mockClear();

        clock += 3 * MIN;
        arrange();
        expect(await run()).toBe('full');
        expect(sub.refresh).toHaveBeenCalledTimes(1);
    });

    it('measures the next gap from the last check, so a run of quiet checks keeps the window short', async () => {
        await run();
        changes([]);

        clock += 3 * MIN;
        await run();
        clock += 2 * MIN;
        await run();

        expect(api.GET.mock.calls.map(([, init]) => init.params.query.secago)).toEqual([180 + PROBE_OVERLAP_S, 120 + PROBE_OVERLAP_S]);
    });

    it('does a full refresh at least every FULL_REFRESH_AFTER_MS, without asking', async () => {
        await run();
        changes([]);
        // Eleven quiet checks, 30 minutes apart: 5.5 hours since the last full refresh
        for (let i = 0; i < 11; i++) {
            clock += 30 * MIN;
            expect(await run()).toBe('unchanged');
        }
        expect(11 * 30 * MIN).toBeLessThan(FULL_REFRESH_AFTER_MS);
        sub.refresh.mockClear();
        api.GET.mockClear();

        clock += 31 * MIN;
        expect(await run()).toBe('full');
        expect(api.GET).not.toHaveBeenCalled();
        expect(sub.refresh).toHaveBeenCalledTimes(1);
    });

    it('does a full refresh without asking when the gap is longer than the changes window', async () => {
        await run();
        await db.cache.put({ key: `datasync-full:${GUID}`, updated: clock });
        await db.cache.put({ key: `datasync-checked:${GUID}`, updated: clock - MAX_PROBE_GAP_MS - MIN });
        sub.refresh.mockClear();

        expect(await run()).toBe('full');
        expect(api.GET).not.toHaveBeenCalled();
    });

    it('remembers a failed full refresh as not done, so the next trigger tries again in full', async () => {
        sub.refresh.mockRejectedValueOnce(new Error('timed out'));
        await expect(run()).rejects.toThrow('timed out');
        expect(await db.cache.count()).toBe(0);

        clock += 3 * MIN;
        expect(await run()).toBe('full');
        expect(api.GET).not.toHaveBeenCalled();
    });

    it('keeps each Data Sync on its own clock', async () => {
        await run();
        const other = { ...sub, guid: 'other-guid', refresh: vi.fn(async () => undefined), refreshRole: vi.fn(async () => undefined) };

        clock += 3 * MIN;
        changes([]);
        expect(await refreshSubscribedMission(other, () => clock)).toBe('full');
        expect(await run()).toBe('unchanged');
    });
});
