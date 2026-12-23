import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (params: { url: string }, abort: AbortController) => Promise<{ data: unknown }>;

const maplibre = vi.hoisted(() => ({ handler: undefined as unknown, addProtocol: vi.fn() }));
vi.mock('maplibre-gl', () => ({
    addProtocol: (name: string, handler: unknown) => {
        maplibre.addProtocol(name);
        maplibre.handler = handler;
    },
}));
vi.mock('../../std.ts', () => ({ stdurl: (path: string) => new URL(path, 'https://tak.example.com') }));

import { db } from '../../database.ts';
import {
    cacheSpriteRequest,
    resetSpriteCache,
    KEY_PREFIX,
    MAX_CACHED_SHEETS,
    REFRESH_AFTER_MS,
    REFRESH_RETRY_MS,
    SPRITE_CACHE_PROTOCOL,
    UNCACHED_SPRITE_HOSTS,
    timing,
    deferredSpriteCount,
    onDeferredSprites,
    refreshDeferredSprites,
} from './sprite-cache.ts';
import { setLowDataState } from '../../utils/low-data-state.ts';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JSON_BODY = { 'icon-a': { x: 0, y: 0, width: 16, height: 16, pixelRatio: 1 } };
const LINZ = 'https://basemaps.linz.govt.nz/v1/sprites/topographic';
const KEY = `${KEY_PREFIX}${LINZ}`;

/** What MapLibre does: ask the transform for the URL, then hand it to the registered protocol */
async function viaMapLibre(url: string, type: 'SpriteJSON' | 'SpriteImage' = url.endsWith('.json') ? 'SpriteJSON' : 'SpriteImage'): Promise<{ data: unknown }> {
    const rewritten = cacheSpriteRequest(url, type);
    if (!rewritten) throw new Error(`not rewritten: ${url}`);
    return (maplibre.handler as Handler)({ url: rewritten.url }, new AbortController());
}

function respond(body: BodyInit | null, init: ResponseInit = {}): Response {
    return new Response(body, { status: 200, ...init });
}

let fetched: Array<{ url: string; cache?: RequestCache }>;
let routes: Record<string, () => Response | Promise<Response>>;

function serve(base: string, json: unknown = JSON_BODY): void {
    routes[`${base}.json`] = () => respond(JSON.stringify(json), { headers: { 'Content-Type': 'application/json' } });
    routes[`${base}.png`] = () => respond(PNG.slice(), { headers: { 'Content-Type': 'image/png' } });
}

beforeEach(async () => {
    resetSpriteCache();
    maplibre.addProtocol.mockClear();
    await db.sprite.clear();
    fetched = [];
    routes = {};
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: () => undefined })));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        fetched.push({ url, cache: init?.cache });
        const route = routes[url];
        if (!route) throw new TypeError('Failed to fetch');
        return route();
    }));
    serve(LINZ);
    cacheSpriteRequest(`${LINZ}.json`, 'SpriteJSON');
});

afterEach(() => {
    setLowDataState(false);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('cacheSpriteRequest', () => {
    it('rewrites sprite requests for any public https host, with no list of hosts to maintain', () => {
        for (const url of [
            `${LINZ}@2x.json`,
            'https://tiles.openwaters.io/seamap/sprites/freenauticalchart.png',
            'https://maps.geo.ap-southeast-2.api.aws/v2/styles/4_1_0-beta_1/Standard/Light/Default/sprites/sprites@2x.json',
            'https://some-future-basemap.example.org/styles/x/sprite.png',
        ]) {
            const rewritten = cacheSpriteRequest(url, url.endsWith('.json') ? 'SpriteJSON' : 'SpriteImage');
            expect(rewritten?.url.startsWith(`${SPRITE_CACHE_PROTOCOL}://`)).toBe(true);
            expect(decodeURIComponent(rewritten!.url.slice(`${SPRITE_CACHE_PROTOCOL}://`.length))).toBe(url);
        }
    });

    it('registers the protocol once, on first use', () => {
        cacheSpriteRequest(`${LINZ}.png`, 'SpriteImage');
        cacheSpriteRequest(`${LINZ}@2x.png`, 'SpriteImage');
        expect(maplibre.addProtocol).toHaveBeenCalledTimes(1);
        expect(maplibre.addProtocol).toHaveBeenCalledWith(SPRITE_CACHE_PROTOCOL);
    });

    it.each([
        ['a tile request', `${LINZ}.json`, 'Tile'],
        ['a style request', `${LINZ}.json`, 'Style'],
        ['plain http', 'http://basemaps.example.org/sprite.json', 'SpriteJSON'],
        ['a URL with a query string (it may carry a token)', 'https://basemaps.example.org/sprite.json?key=secret', 'SpriteJSON'],
        ['a URL with credentials', 'https://user:pass@basemaps.example.org/sprite.json', 'SpriteJSON'],
        ['a URL that is not a sprite file', 'https://basemaps.example.org/sprite.bin', 'SpriteJSON'],
        ['a sheet of our own server', 'https://tak.example.com/api/iconset/abc/sprite.json', 'SpriteJSON'],
        ['the sheet that already has its own protocol', 'cloudtak-sprite://default.json', 'SpriteJSON'],
        ['something that is not a URL', 'sprite.json', 'SpriteJSON'],
    ])('leaves %s alone', (_name, url, type) => {
        expect(cacheSpriteRequest(url, type)).toBeUndefined();
    });

    it('skips a host that has been listed as not to be stored', () => {
        UNCACHED_SPRITE_HOSTS.push('restricted.example.org');
        expect(cacheSpriteRequest('https://restricted.example.org/sprite.json', 'SpriteJSON')).toBeUndefined();
        expect(cacheSpriteRequest('https://basemaps.example.org/sprite.json', 'SpriteJSON')).toBeDefined();
    });
});

describe('protocol handler', () => {
    it('fetches the pair once for concurrent json and png requests, stores it, and serves later requests offline', async () => {
        const [json, png] = await Promise.all([viaMapLibre(`${LINZ}.json`), viaMapLibre(`${LINZ}.png`)]);
        expect(json.data).toEqual(JSON_BODY);
        expect(new Uint8Array(png.data as ArrayBuffer)).toEqual(PNG);
        expect(fetched.map((f) => f.url).sort()).toEqual([`${LINZ}.json`, `${LINZ}.png`]);
        expect((await db.sprite.get(KEY))?.json).toEqual(JSON_BODY);

        routes = {};
        expect((await viaMapLibre(`${LINZ}.json`)).data).toEqual(JSON_BODY);
        expect(fetched).toHaveLength(2);
    });

    it('caches a host nobody listed, such as a basemap added later', async () => {
        const base = 'https://some-future-basemap.example.org/styles/x/sprite';
        serve(base, { 'icon-z': { x: 0, y: 0, width: 8, height: 8, pixelRatio: 1 } });

        await viaMapLibre(`${base}.json`);
        routes = {};

        expect(Object.keys((await viaMapLibre(`${base}.json`)).data as object)).toEqual(['icon-z']);
        expect((await db.sprite.get(`${KEY_PREFIX}${base}`))?.id).toBe(`${KEY_PREFIX}${base}`);
    });

    it('stores @2x separately from the 1x pair', async () => {
        serve(`${LINZ}@2x`, { 'icon-b': { x: 0, y: 0, width: 32, height: 32, pixelRatio: 2 } });

        await viaMapLibre(`${LINZ}.json`);
        const dense = await viaMapLibre(`${LINZ}@2x.json`);

        expect(Object.keys(dense.data as object)).toEqual(['icon-b']);
        expect((await db.sprite.toArray()).map((r) => r.id).sort()).toEqual([`${KEY}`, `${KEY}@2x`]);
    });

    it('does not fetch anything it was not asked for, whatever URL reaches the handler', async () => {
        const call = (url: string) => (maplibre.handler as Handler)({ url }, new AbortController());
        await expect(call(`${SPRITE_CACHE_PROTOCOL}://${encodeURIComponent('http://evil.example.org/sprite.json')}`)).rejects.toThrow(/Not a cacheable/);
        await expect(call(`${SPRITE_CACHE_PROTOCOL}://${encodeURIComponent('https://tak.example.com/api/x/sprite.json')}`)).rejects.toThrow(/Not a cacheable/);
        await expect(call('somethingelse://x')).rejects.toThrow(/Unsupported/);
        await expect(call(`${SPRITE_CACHE_PROTOCOL}://%E0%A4%A`)).rejects.toThrow(/Unsupported/);
        expect(fetched).toHaveLength(0);
    });

    it('returns an empty sheet and stores nothing when there is no copy and no network', async () => {
        routes = {};
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const json = await viaMapLibre(`${LINZ}.json`);
        const png = await viaMapLibre(`${LINZ}.png`);

        expect(json.data).toEqual({});
        expect((png.data as ArrayBuffer).byteLength).toBeGreaterThan(0);
        expect(await db.sprite.count()).toBe(0);
    });

    it.each([
        ['an HTTP error', () => respond('nope', { status: 503 }), `${LINZ}.json`],
        ['JSON that does not parse', () => respond('<html>'), `${LINZ}.json`],
        ['JSON with no icons', () => respond('{}'), `${LINZ}.json`],
        ['a PNG without the signature', () => respond(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9])), `${LINZ}.png`],
    ])('does not store a pair when one half is %s', async (_name, bad, url) => {
        routes[url] = bad;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const json = await viaMapLibre(`${LINZ}.json`);

        expect(json.data).toEqual({});
        expect(await db.sprite.count()).toBe(0);
    });

    it('does not store a PNG that fails to decode (a truncated download)', async () => {
        vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('decode failed'); }));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await viaMapLibre(`${LINZ}.png`);

        expect(await db.sprite.count()).toBe(0);
    });

    it('keeps the cache to MAX_CACHED_SHEETS, dropping the oldest and never the one just stored, and leaves other rows alone', async () => {
        await db.sprite.put({ id: 'default', updated: 1, json: {}, image: PNG.slice().buffer });
        for (let i = 0; i < MAX_CACHED_SHEETS; i++) {
            await db.sprite.put({ id: `${KEY_PREFIX}https://old.example.org/${i}`, updated: 1000 + i, json: JSON_BODY, image: PNG.slice().buffer });
        }

        await viaMapLibre(`${LINZ}.json`);

        const rows = await db.sprite.toArray();
        expect(rows.filter((r) => r.id.startsWith(KEY_PREFIX))).toHaveLength(MAX_CACHED_SHEETS);
        expect(rows.some((r) => r.id === KEY)).toBe(true);
        expect(rows.some((r) => r.id === `${KEY_PREFIX}https://old.example.org/0`)).toBe(false);
        expect(rows.some((r) => r.id === 'default')).toBe(true);
    });
});

describe('refresh', () => {
    const NEW_JSON = { 'icon-new': { x: 0, y: 0, width: 16, height: 16, pixelRatio: 1 } };

    async function seed(ageMs: number): Promise<void> {
        await db.sprite.put({ id: KEY, updated: Date.now() - ageMs, json: JSON_BODY, image: PNG.slice().buffer });
    }

    it('does not touch the network while the stored copy is fresh', async () => {
        await seed(REFRESH_AFTER_MS - 60000);
        await viaMapLibre(`${LINZ}.json`);
        expect(fetched).toHaveLength(0);
    });

    it('serves the stale copy at once and replaces it in the background with a conditional request', async () => {
        await seed(REFRESH_AFTER_MS + 60000);
        serve(LINZ, NEW_JSON);

        const served = await viaMapLibre(`${LINZ}.json`);
        expect(served.data).toEqual(JSON_BODY);

        await vi.waitFor(async () => expect((await db.sprite.get(KEY))?.json).toEqual(NEW_JSON));
        expect(fetched.every((f) => f.cache === 'no-cache')).toBe(true);
    });

    it('keeps the stored pair when the refresh fails, and does not retry within an hour', async () => {
        await seed(REFRESH_AFTER_MS + 60000);
        routes = {};
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await viaMapLibre(`${LINZ}.json`);
        await vi.waitFor(() => expect(fetched.length).toBeGreaterThan(0));
        const attempts = fetched.length;

        await viaMapLibre(`${LINZ}.json`);
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(fetched).toHaveLength(attempts);
        expect((await db.sprite.get(KEY))?.json).toEqual(JSON_BODY);
        expect(REFRESH_RETRY_MS).toBeGreaterThan(0);
    });
});

describe('refresh while Data saver is on', () => {
    const NEW_JSON = { 'icon-new': { x: 0, y: 0, width: 16, height: 16, pixelRatio: 1 } };
    async function seed(ageMs: number): Promise<void> {
        await db.sprite.put({ id: KEY, updated: Date.now() - ageMs, json: JSON_BODY, image: PNG.slice().buffer });
    }
    it('serves the stored sheet and holds the refresh back', async () => {
        await seed(REFRESH_AFTER_MS + 60000);
        setLowDataState(true);
        const counts: number[] = [];
        const stop = onDeferredSprites((count) => counts.push(count));
        serve(LINZ, NEW_JSON);
        const served = await viaMapLibre(`${LINZ}.json`);
        await viaMapLibre(`${LINZ}.png`);
        stop();
        expect(served.data).toEqual(JSON_BODY);
        expect(fetched).toHaveLength(0);
        expect(deferredSpriteCount()).toBe(1);
        expect(counts).toEqual([1]);
    });
    it('still fetches a sheet that was never stored, because the map cannot draw without it', async () => {
        setLowDataState(true);
        await viaMapLibre(`${LINZ}.json`);
        expect(fetched.length).toBeGreaterThan(0);
        expect(await db.sprite.get(KEY)).toBeDefined();
    });
    it('refreshes what was held back when asked, and clears the list', async () => {
        await seed(REFRESH_AFTER_MS + 60000);
        setLowDataState(true);
        serve(LINZ, NEW_JSON);
        await viaMapLibre(`${LINZ}.json`);
        await refreshDeferredSprites();
        expect((await db.sprite.get(KEY))?.json).toEqual(NEW_JSON);
        expect(deferredSpriteCount()).toBe(0);
    });
    it('keeps a sheet on the list when its refresh fails', async () => {
        await seed(REFRESH_AFTER_MS + 60000);
        setLowDataState(true);
        await viaMapLibre(`${LINZ}.json`);
        routes = {};
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(refreshDeferredSprites()).rejects.toBeDefined();
        expect(deferredSpriteCount()).toBe(1);
        expect((await db.sprite.get(KEY))?.json).toEqual(JSON_BODY);
    });
});
describe('idle timeout', () => {
    const encoder = new TextEncoder();
    const json = JSON.stringify(JSON_BODY);
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('does not cut off a body that keeps arriving, even when the whole download takes longer than the limit', async () => {
        timing.idleMs = 200;
        routes[`${LINZ}.json`] = () => respond(new ReadableStream({
            async start(controller) {
                // Four chunks 120 ms apart: 360 ms in total, more than the 200 ms idle limit, never idle for 200 ms
                for (let i = 0; i < 4; i++) {
                    controller.enqueue(encoder.encode(i === 0 ? json.slice(0, 10) : i === 3 ? json.slice(10) : ''));
                    await pause(120);
                }
                controller.close();
            },
        }));

        expect((await viaMapLibre(`${LINZ}.json`)).data).toEqual(JSON_BODY);
    });

    it('gives up on a body that stops moving and stores nothing', async () => {
        timing.idleMs = 150;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        routes[`${LINZ}.json`] = () => respond(new ReadableStream({
            start(controller) {
                controller.enqueue(encoder.encode(json.slice(0, 10)));
            },
        }));

        expect((await viaMapLibre(`${LINZ}.json`)).data).toEqual({});
        expect(await db.sprite.count()).toBe(0);
    });

    it('gives up when the headers never arrive', async () => {
        timing.idleMs = 150;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })));

        expect((await viaMapLibre(`${LINZ}.json`)).data).toEqual({});
    });
});
