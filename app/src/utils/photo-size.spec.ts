import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    PHOTO_FULL,
    PHOTO_FULL_STORAGE_KEY,
    PHOTO_SMALL,
    photoSettings,
    readPreferFull,
    savePreferFull,
    shrinkPhoto,
} from './photo-size.ts';

function memoryStorage(): void {
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => { store[key] = value; },
        removeItem: (key: string) => { delete store[key]; },
        clear: () => { for (const key of Object.keys(store)) delete store[key]; },
    });
}

describe('photoSettings', () => {
    it('keeps the size Quick Pic always had when Data saver is off', () => {
        expect(photoSettings(false, false)).toEqual({ width: 1600, quality: 80 });
        expect(photoSettings(false, true)).toBe(PHOTO_FULL);
    });

    it('is smaller with Data saver on', () => {
        expect(photoSettings(true, false)).toBe(PHOTO_SMALL);
        expect(PHOTO_SMALL.width).toBeLessThan(PHOTO_FULL.width);
        expect(PHOTO_SMALL.quality).toBeLessThan(PHOTO_FULL.quality);
    });

    it('is full size with Data saver on when the person chose it', () => {
        expect(photoSettings(true, true)).toBe(PHOTO_FULL);
    });
});

describe('the remembered choice', () => {
    beforeEach(() => memoryStorage());
    afterEach(() => vi.unstubAllGlobals());

    it('defaults to the small size', () => {
        expect(readPreferFull()).toBe(false);
    });

    it('is kept on this device', () => {
        savePreferFull(true);
        expect(localStorage.getItem(PHOTO_FULL_STORAGE_KEY)).toBe('true');
        expect(readPreferFull()).toBe(true);
        savePreferFull(false);
        expect(readPreferFull()).toBe(false);
    });
});

describe('shrinkPhoto', () => {
    const big = () => new File([new Uint8Array(500_000)], 'IMG_0001.heic', { type: 'image/heic' });
    let drawn: Array<[number, number]>;
    let close: ReturnType<typeof vi.fn>;

    function stubCanvas(resultBytes: number) {
        drawn = [];
        vi.stubGlobal('OffscreenCanvas', class {
            width: number;
            height: number;
            constructor(w: number, h: number) { this.width = w; this.height = h; }
            getContext() { return { drawImage: (_b: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]) }; }
            async convertToBlob(opts: { type: string, quality: number }) {
                (this as unknown as { opts: unknown }).opts = opts;
                return new Blob([new Uint8Array(resultBytes)], { type: opts.type });
            }
        });
    }

    beforeEach(() => {
        close = vi.fn();
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('scales to the width, keeps the aspect ratio and returns a JPEG', async () => {
        stubCanvas(90_000);
        const out = await shrinkPhoto(big(), PHOTO_SMALL);
        expect(drawn).toEqual([[1024, 768]]);
        expect(out.type).toBe('image/jpeg');
        expect(out.name).toBe('IMG_0001.jpg');
        expect(out.size).toBe(90_000);
        expect(close).toHaveBeenCalled();
    });

    it('leaves a picture that is already small enough alone', async () => {
        stubCanvas(90_000);
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 600, close })));
        const file = big();
        expect(await shrinkPhoto(file, PHOTO_SMALL)).toBe(file);
        expect(drawn).toEqual([]);
    });

    it('keeps the original when the result is not smaller', async () => {
        stubCanvas(600_000);
        const file = big();
        expect(await shrinkPhoto(file, PHOTO_SMALL)).toBe(file);
    });

    it('keeps the original when the picture cannot be decoded', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('cannot decode'); }));
        const file = big();
        expect(await shrinkPhoto(file, PHOTO_SMALL)).toBe(file);
    });

    it('keeps the original where the browser cannot resize', async () => {
        vi.stubGlobal('createImageBitmap', undefined);
        const file = big();
        expect(await shrinkPhoto(file, PHOTO_SMALL)).toBe(file);
    });
});
