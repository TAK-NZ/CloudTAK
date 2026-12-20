import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

const groups = vi.hoisted(() => ({ sync: vi.fn(async () => undefined) }));
const rooms = vi.hoisted(() => ({ sync: vi.fn(async () => undefined) }));
vi.mock('../base/group.ts', () => ({ default: groups }));
vi.mock('../base/chatroom.ts', () => ({ default: rooms }));

import {
    FULL_SYNC_THROTTLE_MS,
    FullSyncGate,
    SHORT_GAP_MS,
    decideGapSync,
    lightSync,
    syncAfterGap,
} from './sync-policy.ts';
import type { FullSyncSource } from './sync-policy.ts';

const MIN = 60 * 1000;

describe('decideGapSync', () => {
    const now = 1_000_000_000;

    it.each([
        ['there has never been a successful sync or an attempt', null, null, 'full'],
        ['the last success is under the gap', now - SHORT_GAP_MS + 1, null, 'light'],
        ['the last success is exactly the gap old', now - SHORT_GAP_MS, null, 'full'],
        ['the last success is old but an attempt was started a minute ago', now - 30 * MIN, now - MIN, 'light'],
        ['the last success is old and the last attempt is past the throttle', now - 30 * MIN, now - FULL_SYNC_THROTTLE_MS, 'full'],
        ['there was never a success and an attempt was started 30 seconds ago', null, now - 30_000, 'light'],
    ] as const)('is %s: %s', (_name, lastSuccess, lastAttempt, expected) => {
        expect(decideGapSync({ now, lastSuccess, lastAttempt })).toBe(expected);
    });
});

describe('FullSyncGate', () => {
    let clock: number;
    let source: FullSyncSource & { fullSync: Mock<() => Promise<void>> };
    let light: Mock<() => Promise<void>>;
    let gate: FullSyncGate;

    // A full sync that finishes now with the given errors, like AtlasSync.runFullSync() does
    const finishes = (errors: string[] = []) => {
        source.fullSync.mockImplementation(async () => {
            source.lastSync = clock;
            source.lastErrors = errors;
        });
    };

    beforeEach(() => {
        clock = 5_000_000;
        source = { lastSync: null, lastErrors: [], fullSync: vi.fn(async (): Promise<void> => undefined) };
        light = vi.fn(async (): Promise<void> => undefined);
        gate = new FullSyncGate(source, () => clock, light);
        vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    });

    it('runs only the light sync after a short gap when the app start sync succeeded', async () => {
        source.lastSync = clock - 3 * MIN;
        expect(await gate.afterGap('reconnect')).toBe('light');
        expect(source.fullSync).not.toHaveBeenCalled();
        expect(light).toHaveBeenCalledTimes(1);
    });

    it('runs the full sync after a long gap, and not the light one', async () => {
        source.lastSync = clock - 11 * MIN;
        finishes();
        expect(await gate.afterGap('reconnect')).toBe('full');
        expect(source.fullSync).toHaveBeenCalledTimes(1);
        expect(light).not.toHaveBeenCalled();
    });

    it('runs a full sync when nothing has synced yet', async () => {
        finishes();
        expect(await gate.afterGap('reconnect')).toBe('full');
    });

    it('does not count a sync that finished with errors as a success', async () => {
        source.lastSync = clock - MIN;
        source.lastErrors = ['group: Failed to sync groups'];
        expect(await gate.afterGap('reconnect')).toBe('full');
        expect(source.fullSync).toHaveBeenCalledTimes(1);
    });

    it('starts at most one full sync per throttle window on a link that keeps flapping, then tries again', async () => {
        finishes(['overlay: timed out']);

        const outcomes: string[] = [];
        for (let i = 0; i < 6; i++) {
            outcomes.push(await gate.afterGap('reconnect'));
            clock += 5_000;
        }
        expect(outcomes).toEqual(['full', 'light', 'light', 'light', 'light', 'light']);
        expect(source.fullSync).toHaveBeenCalledTimes(1);

        clock += FULL_SYNC_THROTTLE_MS;
        expect(await gate.afterGap('reconnect')).toBe('full');
        expect(source.fullSync).toHaveBeenCalledTimes(2);
    });

    it('keeps an earlier success when a later sync fails, so a failure does not force the next one early', async () => {
        finishes();
        await gate.afterGap('reconnect');
        const success = clock;

        clock += 11 * MIN;
        finishes(['overlay: timed out']);
        expect(await gate.afterGap('reconnect')).toBe('full');

        // The failed attempt is past the throttle but the success is still the reference point: due again
        clock += FULL_SYNC_THROTTLE_MS;
        expect(clock - success).toBeGreaterThan(SHORT_GAP_MS);
        expect(await gate.afterGap('reconnect')).toBe('full');
    });

    it('a resume shares what a reconnect did', async () => {
        const shared = { lastSync: clock - 30 * MIN, lastErrors: [] as string[], fullSync: vi.fn(async () => { shared.lastSync = clock; }) };
        light.mockClear();
        expect(await syncAfterGap(shared, 'reconnect')).toBe('full');
        clock += MIN;
        expect(await syncAfterGap(shared, 'resume')).toBe('light');
        expect(shared.fullSync).toHaveBeenCalledTimes(1);
    });
});

describe('lightSync', () => {
    beforeEach(() => {
        groups.sync.mockClear();
        rooms.sync.mockClear();
    });

    it('refreshes channels and chat rooms', async () => {
        await lightSync();
        expect(groups.sync).toHaveBeenCalledTimes(1);
        expect(rooms.sync).toHaveBeenCalledTimes(1);
    });

    it('does not fail when one of them fails, and still runs the other', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        groups.sync.mockRejectedValueOnce(new Error('offline'));

        await expect(lightSync()).resolves.toBeUndefined();

        expect(rooms.sync).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalled();
    });
});
