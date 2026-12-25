import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addSpritesInOrder, SPRITE_STEP_TIMEOUT_MS } from './deferred-sprites.ts';
function fakeMap() {
    const idle = new Set<() => void>();
    const added: string[] = [];
    return {
        added,
        listeners: idle,
        addSprite: vi.fn((id: string) => { added.push(id); }),
        once: (_t: 'idle', fn: () => void) => { idle.add(fn); },
        off: (_t: 'idle', fn: () => void) => { idle.delete(fn); },
        fire() { for (const fn of [...idle]) { idle.delete(fn); fn(); } },
    };
}
const sprites = [{ id: 'a', url: 'u/a' }, { id: 'b', url: 'u/b' }, { id: 'c', url: 'u/c' }];
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe('addSpritesInOrder (TAK-NZ/CloudTAK#391)', () => {
    it('adds the next sheet only after the map went idle from the one before', async () => {
        const map = fakeMap();
        const done = addSpritesInOrder(map, sprites, () => false);
        await vi.advanceTimersByTimeAsync(0);
        expect(map.added).toEqual(['a']);
        map.fire();
        await vi.advanceTimersByTimeAsync(0);
        expect(map.added).toEqual(['a', 'b']);
        map.fire();
        await vi.advanceTimersByTimeAsync(0);
        map.fire();
        await done;
        expect(map.added).toEqual(['a', 'b', 'c']);
        expect(map.listeners.size).toBe(0);
    });
    it('moves on when the map never goes idle', async () => {
        const map = fakeMap();
        const done = addSpritesInOrder(map, sprites.slice(0, 2), () => false);
        await vi.advanceTimersByTimeAsync(SPRITE_STEP_TIMEOUT_MS + 1);
        expect(map.added).toEqual(['a', 'b']);
        await vi.advanceTimersByTimeAsync(SPRITE_STEP_TIMEOUT_MS + 1);
        await done;
        expect(map.listeners.size).toBe(0);
    });
    it('stops when the map was torn down', async () => {
        const map = fakeMap();
        let gone = false;
        const done = addSpritesInOrder(map, sprites, () => gone);
        await vi.advanceTimersByTimeAsync(0);
        gone = true;
        map.fire();
        await done;
        expect(map.added).toEqual(['a']);
    });
    it('goes on with the other sheets when one cannot be added', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const map = fakeMap();
        map.addSprite.mockImplementationOnce(() => { throw new Error('exists'); });
        const done = addSpritesInOrder(map, sprites.slice(0, 2), () => false);
        await vi.advanceTimersByTimeAsync(0);
        expect(map.addSprite).toHaveBeenCalledTimes(2);
        map.fire();
        await done;
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
    it('adds nothing for an empty list', async () => {
        const map = fakeMap();
        await addSpritesInOrder(map, [], () => false);
        expect(map.addSprite).not.toHaveBeenCalled();
    });
});
