import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ value: true }));
vi.mock('./capacitor.ts', () => ({ isNativePlatform: () => native.value }));
import { bundledSpriteImage, etagHash, isBundledSprite } from './bundled-sprite.ts';
async function sha(bytes: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const image = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
function serve(files: Record<string, () => Response>) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        calls.push(url);
        const file = Object.entries(files).find(([name]) => url.endsWith(name));
        return file ? file[1]() : new Response('', { status: 404 });
    }));
    return calls;
}
async function bundle(over: { sha256?: string; bytes?: number; data?: Uint8Array } = {}) {
    const data = over.data ?? image;
    const manifest = { sha256: over.sha256 ?? await sha(image), bytes: over.bytes ?? image.byteLength };
    return {
        'default.manifest.json': () => Response.json(manifest),
        'default.png': () => new Response(data as BodyInit),
    };
}
beforeEach(() => { native.value = true; });
afterEach(() => vi.unstubAllGlobals());
describe('bundled default sprite sheet (TAK-NZ/CloudTAK#350)', () => {
    it('reads the hash of a strong ETag and nothing of a weak one', () => {
        expect(etagHash('"abc"')).toBe('abc');
        expect(etagHash('abc')).toBe('abc');
        expect(etagHash('W/"abc"')).toBeUndefined();
        expect(etagHash(null)).toBeUndefined();
    });
    it('is for the default sheet in the native app only', () => {
        expect(isBundledSprite('default')).toBe(true);
        expect(isBundledSprite('some-iconset')).toBe(false);
        native.value = false;
        expect(isBundledSprite('default')).toBe(false);
    });
    it('uses the copy when the server has the same hash', async () => {
        const calls = serve(await bundle());
        const got = await bundledSpriteImage('default', `"${await sha(image)}"`);
        expect(got && new Uint8Array(got)).toEqual(image);
        expect(calls).toHaveLength(2);
    });
    it('does not use it when the server has another sheet, and does not even load the image', async () => {
        const calls = serve(await bundle());
        expect(await bundledSpriteImage('default', '"0000"')).toBeUndefined();
        expect(calls).toHaveLength(1);
    });
    it('does not use it on a weak or missing ETag', async () => {
        const calls = serve(await bundle());
        expect(await bundledSpriteImage('default', `W/"${await sha(image)}"`)).toBeUndefined();
        expect(await bundledSpriteImage('default', null)).toBeUndefined();
        expect(calls).toHaveLength(0);
    });
    it('does not use a copy that is not what the manifest says', async () => {
        serve(await bundle({ data: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]) }));
        expect(await bundledSpriteImage('default', `"${await sha(image)}"`)).toBeUndefined();
        serve(await bundle({ bytes: 3 }));
        expect(await bundledSpriteImage('default', `"${await sha(image)}"`)).toBeUndefined();
    });
    it('does not use it when a file is missing or the fetch fails, and never rejects', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        serve({});
        expect(await bundledSpriteImage('default', `"${await sha(image)}"`)).toBeUndefined();
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
        expect(await bundledSpriteImage('default', `"${await sha(image)}"`)).toBeUndefined();
        warn.mockRestore();
    });
    it('leaves other iconsets and the web app alone', async () => {
        const calls = serve(await bundle());
        expect(await bundledSpriteImage('other', `"${await sha(image)}"`)).toBeUndefined();
        native.value = false;
        expect(await bundledSpriteImage('default', `"${await sha(image)}"`)).toBeUndefined();
        expect(calls).toHaveLength(0);
    });
});
