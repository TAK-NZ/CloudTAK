import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ bundled: true, image: undefined as ArrayBuffer | undefined, asked: [] as Array<string | null> }));
vi.mock('../std.ts', () => ({ stdurl: (url: string) => `https://server.example${url}`, getRuntimeToken: async () => 'token' }));
vi.mock('../utils/bundled-sprite.ts', () => ({
    isBundledSprite: (id: string) => m.bundled && id === 'default',
    bundledSpriteImage: async (_id: string, etag: string | null) => { m.asked.push(etag); return m.image; },
}));
const { default: Sprite } = await import('./sprite.ts');
const { db } = await import('../database.ts');
const serverPng = new Uint8Array([7, 7, 7]).buffer;
function server(opts: { head?: Response | 'fail'; png?: Response } = {}) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.replace('https://server.example', '')}`);
        if (url.endsWith('sprite.json')) return Response.json({ a: { x: 0, y: 0, width: 1, height: 1 } });
        if (method === 'HEAD') {
            if (opts.head === 'fail') throw new Error('offline');
            return opts.head ?? new Response(null, { headers: { ETag: '"abc"' } });
        }
        return opts.png ?? new Response(serverPng);
    }));
    return calls;
}
beforeEach(async () => {
    m.bundled = true; m.image = undefined; m.asked = [];
    await db.sprite.clear();
});
afterEach(() => vi.unstubAllGlobals());
describe('Sprite.refresh with a bundled sheet (TAK-NZ/CloudTAK#350)', () => {
    it('does not download the sheet when the copy matches the server', async () => {
        const copy = new Uint8Array([1, 2, 3]).buffer;
        m.image = copy;
        const calls = server();
        const row = await Sprite.refresh('default');
        expect(calls).toEqual(['GET /api/iconset/default/sprite.json', 'HEAD /api/iconset/default/sprite.png']);
        expect(m.asked).toEqual(['"abc"']);
        expect(new Uint8Array(row.image as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
        expect(row.json).toEqual({ a: { x: 0, y: 0, width: 1, height: 1 } });
        expect((await db.sprite.get('default'))?.image).toBeTruthy();
    });
    it('downloads it when the copy does not match', async () => {
        m.image = undefined;
        const calls = server();
        const row = await Sprite.refresh('default');
        expect(calls).toContain('GET /api/iconset/default/sprite.png');
        expect(new Uint8Array(row.image as ArrayBuffer)).toEqual(new Uint8Array([7, 7, 7]));
    });
    it('downloads it when the HEAD fails or is refused', async () => {
        server({ head: 'fail' });
        expect(new Uint8Array((await Sprite.refresh('default')).image as ArrayBuffer)).toEqual(new Uint8Array([7, 7, 7]));
        const calls = server({ head: new Response(null, { status: 403 }) });
        await Sprite.refresh('default');
        expect(calls).toContain('GET /api/iconset/default/sprite.png');
        expect(m.asked).toEqual([]);
    });
    it('does not ask for a hash for an iconset that is not bundled, or in the web app', async () => {
        const calls = server();
        await Sprite.refresh('other');
        m.bundled = false;
        await Sprite.refresh('default');
        expect(calls.filter((c) => c.startsWith('HEAD'))).toHaveLength(0);
    });
    it('still fails when the server cannot give the sheet', async () => {
        server({ png: new Response('no', { status: 500 }) });
        await expect(Sprite.refresh('other')).rejects.toThrow(/png \(500\)/);
    });
});
