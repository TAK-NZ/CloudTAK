import { describe, it, expect, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { ensureSprite, isSpriteImage } from './overlay-sprite.ts';

/** The parts of a MapLibre map that sprite handling uses, with the real add/remove/list behaviour */
class FakeMap {
    sprites: Array<{ id: string; url: string }>;
    images: string[] = [];
    listeners = new Set<() => void>();
    errorListeners = new Set<(event: { error?: { url?: string } }) => void>();
    added: string[] = [];
    removed: string[] = [];
    // Whether addSprite loads its images straight away
    instant = true;

    constructor(sprites: Array<{ id: string; url: string }> = []) {
        this.sprites = sprites;
    }

    getSprite() {
        return this.sprites;
    }

    listImages() {
        return this.images;
    }

    addSprite(id: string, url: string) {
        this.added.push(id);
        this.sprites.push({ id, url });
        if (this.instant) this.load(id);
    }

    removeSprite(id: string) {
        this.removed.push(id);
        this.sprites = this.sprites.filter((entry) => entry.id !== id);
        this.images = this.images.filter((name) => !name.startsWith(`${id}:`));
    }

    load(id: string) {
        this.images.push(`${id}:bus`);
        for (const listener of [...this.listeners]) listener();
    }

    on(event: string, listener: (...args: never[]) => void) {
        if (event === 'error') this.errorListeners.add(listener as never);
        else this.listeners.add(listener as never);
    }

    off(event: string, listener: (...args: never[]) => void) {
        if (event === 'error') this.errorListeners.delete(listener as never);
        else this.listeners.delete(listener as never);
    }

    fail(url: string) {
        for (const listener of [...this.errorListeners]) listener({ error: { url } });
    }
}

const asMap = (map: FakeMap) => map as unknown as MapLibreMap;

describe('ensureSprite', () => {
    it('adds a sprite that is not on the map and waits for its images', async () => {
        const map = new FakeMap();
        map.instant = false;
        let done = false;
        const pending = ensureSprite(asMap(map), { id: 'aws-hybrid-light', url: 'https://x/sprites' }).then(() => { done = true; });
        await Promise.resolve();
        expect(map.added).toEqual(['aws-hybrid-light']);
        expect(done).toBe(false);
        map.load('aws-hybrid-light');
        await pending;
        expect(done).toBe(true);
        expect(map.listeners.size).toBe(0);
        expect(map.errorListeners.size).toBe(0);
    });

    it('stops waiting when the sprite fails to load, and ignores other errors', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const map = new FakeMap();
        map.instant = false;
        let done = false;
        const pending = ensureSprite(asMap(map), { id: 'broken', url: 'https://x/sprites' }).then(() => { done = true; });
        await Promise.resolve();
        map.fail('https://x/tiles/1/2/3');
        await Promise.resolve();
        expect(done).toBe(false);
        map.fail('https://x/sprites.json');
        await pending;
        expect(done).toBe(true);
        expect(map.errorListeners.size).toBe(0);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
    });

    it('leaves a built-in sprite with the same URL alone', async () => {
        const map = new FakeMap([{ id: 'aws-standard-light', url: 'https://x/sprites' }]);
        await ensureSprite(asMap(map), { id: 'aws-standard-light', url: 'https://x/sprites' });
        expect(map.added).toEqual([]);
        expect(map.removed).toEqual([]);
    });

    it('keeps a built-in sprite when a basemap names a different URL', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const map = new FakeMap([{ id: 'linz-topographic', url: 'https://linz/sprites' }]);
        await ensureSprite(asMap(map), { id: 'linz-topographic', url: 'https://other/sprites' });
        expect(map.sprites).toEqual([{ id: 'linz-topographic', url: 'https://linz/sprites' }]);
        expect(map.added).toEqual([]);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
    });

    it('only adds a sprite once for several overlays', async () => {
        const map = new FakeMap();
        await ensureSprite(asMap(map), { id: 'shared', url: 'https://x/sprites' });
        await ensureSprite(asMap(map), { id: 'shared', url: 'https://x/sprites' });
        expect(map.added).toEqual(['shared']);
    });

    it('replaces a sprite it added when the URL changes', async () => {
        const map = new FakeMap();
        await ensureSprite(asMap(map), { id: 'swap', url: 'https://x/one' });
        await ensureSprite(asMap(map), { id: 'swap', url: 'https://x/two' });
        expect(map.removed).toEqual(['swap']);
        expect(map.added).toEqual(['swap', 'swap']);
        expect(map.sprites).toEqual([{ id: 'swap', url: 'https://x/two' }]);
    });

    it('stops waiting after the timeout when the images never arrive', async () => {
        vi.useFakeTimers();
        const map = new FakeMap();
        map.instant = false;
        const pending = ensureSprite(asMap(map), { id: 'slow', url: 'https://x/sprites' });
        await vi.advanceTimersByTimeAsync(10_001);
        await pending;
        expect(map.listeners.size).toBe(0);
        vi.useRealTimers();
    });
});

describe('isSpriteImage', () => {
    const map = asMap(new FakeMap([
        { id: 'default', url: 'https://x/default' },
        { id: 'aws-standard-light', url: 'https://x/sprites' },
    ]));

    it('recognises images of a registered named sprite', () => {
        expect(isSpriteImage(map, 'aws-standard-light:bus')).toBe(true);
        expect(isSpriteImage(map, 'aws-standard-light:shield-US-Hwy-3')).toBe(true);
    });

    it('does not claim other ids', () => {
        expect(isSpriteImage(map, 'a-u-G')).toBe(false);
        expect(isSpriteImage(map, 'default:bus')).toBe(false);
        expect(isSpriteImage(map, 'unknown:bus')).toBe(false);
        expect(isSpriteImage(map, ':bus')).toBe(false);
    });
});
