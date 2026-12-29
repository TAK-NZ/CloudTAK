import { describe, expect, it } from 'vitest';
import { hasStyle, whenStyle } from './map-style.ts';

function fakeMap(loaded: boolean) {
    const listeners = new Set<() => void>();
    const map = {
        loaded,
        listeners,
        getStyle: () => map.loaded ? {} : undefined,
        on: (_t: 'styledata', fn: () => void) => { listeners.add(fn); },
        off: (_t: 'styledata', fn: () => void) => { listeners.delete(fn); },
        fire() { for (const fn of [...listeners]) fn(); }
    };
    return map;
}

describe('whenStyle', () => {
    it('resolves at once on a map with a style', async () => {
        const map = fakeMap(true);
        expect(hasStyle(map)).toBe(true);
        await whenStyle(map);
        expect(map.listeners.size).toBe(0);
    });

    it('waits through the events fired before the style has loaded', async () => {
        const map = fakeMap(false);
        let done = false;
        const waiting = whenStyle(map).then(() => { done = true; });
        map.fire();
        await Promise.resolve();
        expect(done).toBe(false);
        map.loaded = true;
        map.fire();
        await waiting;
        expect(map.listeners.size).toBe(0);
    });
});
