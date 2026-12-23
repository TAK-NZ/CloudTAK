import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sprites = vi.hoisted(() => ({
    count: 0,
    listeners: new Set<(count: number) => void>(),
    refresh: vi.fn(async () => undefined),
}));
vi.mock('./sprite-cache.ts', () => ({
    deferredSpriteCount: () => sprites.count,
    onDeferredSprites: (listener: (count: number) => void) => {
        sprites.listeners.add(listener);
        return () => { sprites.listeners.delete(listener); };
    },
    refreshDeferredSprites: () => sprites.refresh(),
}));

import { deferred, initDeferredDownloads, setDeferredIconsets, updateDeferredNow, waitingCount } from './deferred-downloads.ts';
import { setLowDataState } from '../../utils/low-data-state.ts';

let stop: (() => void) | undefined;
const syncIconsNow = vi.fn(async () => undefined);

beforeEach(() => {
    sprites.count = 0;
    sprites.refresh.mockReset();
    sprites.refresh.mockResolvedValue(undefined);
    syncIconsNow.mockReset();
    syncIconsNow.mockResolvedValue(undefined);
    deferred.iconsets = 0;
    deferred.sprites = 0;
    deferred.running = false;
    deferred.total = 0;
    deferred.lastUpdated = null;
    deferred.error = null;
    stop = initDeferredDownloads({ syncIconsNow });
});

afterEach(() => {
    stop?.();
    setLowDataState(false);
});

describe('deferred downloads', () => {
    it('counts what the worker and the sprite cache report', () => {
        setDeferredIconsets(2);
        for (const listener of sprites.listeners) listener(1);
        expect(deferred.iconsets).toBe(2);
        expect(deferred.sprites).toBe(1);
        expect(waitingCount()).toBe(3);
    });

    it('fetches both kinds on request and records the time', async () => {
        setDeferredIconsets(2);
        await updateDeferredNow();
        expect(syncIconsNow).toHaveBeenCalledTimes(1);
        expect(sprites.refresh).toHaveBeenCalledTimes(1);
        expect(deferred.running).toBe(false);
        expect(deferred.lastUpdated).not.toBeNull();
        expect(deferred.error).toBeNull();
    });

    it('shows how far it got while it runs', async () => {
        setDeferredIconsets(2);
        let finish: () => void = () => undefined;
        syncIconsNow.mockImplementation(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
        const run = updateDeferredNow();
        expect(deferred.running).toBe(true);
        expect(deferred.total).toBe(2);
        setDeferredIconsets(1);
        expect(deferred.total).toBe(2);
        finish();
        await run;
        expect(deferred.running).toBe(false);
    });

    it('joins a second request made while one runs', async () => {
        const first = updateDeferredNow();
        const second = updateDeferredNow();
        expect(second).toBe(first);
        await first;
        expect(syncIconsNow).toHaveBeenCalledTimes(1);
    });

    it('reports an error and does not record a time when part of it fails', async () => {
        syncIconsNow.mockRejectedValue(new Error('server said no'));
        await updateDeferredNow();
        expect(deferred.error).toBe('server said no');
        expect(deferred.lastUpdated).toBeNull();
        expect(sprites.refresh).toHaveBeenCalled();
    });

    it('fetches what was held back when Data saver turns off', async () => {
        setLowDataState(true);
        setDeferredIconsets(1);
        setLowDataState(false);
        await vi.waitFor(() => expect(syncIconsNow).toHaveBeenCalledTimes(1));
    });

    it('does nothing when Data saver turns off and nothing is waiting', () => {
        setLowDataState(true);
        setLowDataState(false);
        expect(syncIconsNow).not.toHaveBeenCalled();
    });

    it('does nothing once it has been stopped', async () => {
        stop?.();
        stop = undefined;
        setLowDataState(true);
        setDeferredIconsets(1);
        setLowDataState(false);
        await updateDeferredNow();
        expect(syncIconsNow).not.toHaveBeenCalled();
    });
});
