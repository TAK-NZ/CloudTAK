import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SyncRetry, { MAX_RETRIES, RETRY_BASE_MS, RETRY_MAX_PAUSE_MS, retryPause } from './sync-retry.ts';
const timeout = () => new Error('The request timed out - check your connection and try again');
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe('SyncRetry (TAK-NZ/CloudTAK#352)', () => {
    it('doubles the pause up to a cap', () => {
        expect([1, 2, 3, 4, 5].map(retryPause)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000]);
        expect(retryPause(9)).toBe(RETRY_MAX_PAUSE_MS);
    });
    it('runs only what is given, after the first pause', async () => {
        const retry = new SyncRetry();
        const run = vi.fn(async () => undefined);
        retry.schedule([{ name: 'overlay', run }]);
        expect(retry.waiting).toBe(true);
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS - 1);
        expect(run).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(run).toHaveBeenCalledTimes(1);
        expect(retry.waiting).toBe(false);
    });
    it('runs again only the tasks that time out again, later', async () => {
        const retry = new SyncRetry();
        const done = vi.fn(async () => undefined);
        const slow = vi.fn().mockRejectedValueOnce(timeout()).mockResolvedValue(undefined);
        retry.schedule([{ name: 'done', run: done }, { name: 'slow', run: slow }]);
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
        expect(done).toHaveBeenCalledTimes(1);
        expect(slow).toHaveBeenCalledTimes(1);
        expect(retry.waiting).toBe(true);
        await vi.advanceTimersByTimeAsync(2 * RETRY_BASE_MS);
        expect(done).toHaveBeenCalledTimes(1);
        expect(slow).toHaveBeenCalledTimes(2);
        expect(retry.waiting).toBe(false);
    });
    it('does not try again after another kind of failure, and gives up after the last attempt', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const retry = new SyncRetry();
        const broken = vi.fn(async () => { throw new Error('Validation Error'); });
        retry.schedule([{ name: 'broken', run: broken }]);
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
        expect(broken).toHaveBeenCalledTimes(1);
        expect(retry.waiting).toBe(false);
        const always = vi.fn(async () => { throw timeout(); });
        retry.schedule([{ name: 'always', run: always }]);
        await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        expect(always).toHaveBeenCalledTimes(MAX_RETRIES);
        expect(retry.waiting).toBe(false);
        warn.mockRestore();
    });
    it('cancel() drops what is waiting and what a running retry would schedule', async () => {
        const retry = new SyncRetry();
        const run = vi.fn(async () => undefined);
        retry.schedule([{ name: 'a', run }]);
        retry.cancel();
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 2);
        expect(run).not.toHaveBeenCalled();
        let release: () => void = () => undefined;
        const running = vi.fn(() => new Promise<void>((resolve, reject) => { release = () => reject(timeout()); }));
        retry.schedule([{ name: 'b', run: running }]);
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
        retry.cancel();
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(retry.waiting).toBe(false);
    });
});
