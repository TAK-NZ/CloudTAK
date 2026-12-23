/*
* cloudtak-sprite-cache://<url> - a local copy of every sprite sheet the map style loads from another host.
*
* MapLibre asks the map's `transformRequest` for the URL of each sprite `.json` and `.png` before it fetches
* them. `cacheSpriteRequest()` is called from there and points those requests at this protocol, so any
* sprite, whether it is built into the style, set on a basemap by an admin or added by a style in future, is
* cached without being listed anywhere.
*
* The first request for a sheet fetches the JSON and PNG as a pair, validates both and stores them in the
* Dexie `sprite` table. Every later request is served from there, so the sheets survive offline launches and
* cost nothing on a slow link. A sheet older than REFRESH_AFTER_MS is refreshed in the background with a
* conditional request, and a failed refresh keeps the stored pair.
*
* This is separate from `cloudtak-sprite://` (stores/modules/icons.ts), which serves the sheets of our own API.
*/
import * as mapgl from 'maplibre-gl';
import { db, type DBSprite } from '../../database.ts';
import { stdurl } from '../../std.ts';
import { currentLowData } from '../../utils/low-data-state.ts';
import { shouldDeferTransfer } from '../../utils/low-data.ts';

export const SPRITE_CACHE_PROTOCOL = 'cloudtak-sprite-cache';

/**
 * Hosts whose sprites are fetched as usual and never stored. Empty on purpose: the sheets are public icon
 * images, not map tiles or other Location Data. Add a host here if a provider's terms ever require it
 */
export const UNCACHED_SPRITE_HOSTS: string[] = [];

/** Rows in the Dexie `sprite` table that belong to this cache start with this, so they are told apart from `default` */
export const KEY_PREFIX = 'sprite-cache:';
/** The oldest sheets are dropped beyond this many, so many configured basemaps cannot grow the cache without limit */
export const MAX_CACHED_SHEETS = 30;
/** A stored sheet is refreshed in the background once it is this old */
export const REFRESH_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
/** A failed refresh is not tried again for this long */
export const REFRESH_RETRY_MS = 60 * 60 * 1000;
/**
 * A request is abandoned when no bytes (headers or body) have arrived for this long. This is an idle
 * timeout, not a total one, so a slow link can still finish a 2 MB sheet as long as it keeps moving
 */
export const IDLE_TIMEOUT_MS = 30000;
/** Adjustable so the tests do not have to wait 30 seconds */
export const timing = { idleMs: IDLE_TIMEOUT_MS };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// 1x1 transparent PNG served when a sheet has never been fetched and cannot be now. Nothing is stored for it
const EMPTY_PNG = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
    (c) => c.charCodeAt(0)
);

let registered = false;
const inflight = new Map<string, Promise<DBSprite>>();
const lastRefreshAttempt = new Map<string, number>();
// TAK.NZ: sheets whose background refresh Data saver is holding back (TAK-NZ/CloudTAK#354)
const deferredRefresh = new Set<string>();
const deferredListeners = new Set<(count: number) => void>();

function deferredChanged(): void {
    for (const listener of [...deferredListeners]) listener(deferredRefresh.size);
}

/** How many sheets are waiting for their refresh */
export function deferredSpriteCount(): number {
    return deferredRefresh.size;
}

/** Calls `listener` with the number of waiting sheets whenever it changes. Returns the function that stops it */
export function onDeferredSprites(listener: (count: number) => void): () => void {
    deferredListeners.add(listener);
    return () => { deferredListeners.delete(listener); };
}

/**
 * Refresh the sheets that were held back. Run when the user asks or the link is no longer constrained. A sheet that
 * cannot be refreshed keeps its stored copy and stays on the list for the next try.
 */
export async function refreshDeferredSprites(): Promise<void> {
    const bases = [...deferredRefresh];
    const results = await Promise.allSettled(bases.map(async (base) => {
        await singleFlight(base, true);
        deferredRefresh.delete(base);
    }));
    deferredChanged();
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
}

/** The sprite URL for MapLibre to fetch instead, or undefined to leave the request alone */
export function cacheSpriteRequest(url: string, resourceType?: string): { url: string } | undefined {
    if (resourceType !== 'SpriteJSON' && resourceType !== 'SpriteImage') return undefined;
    if (!isCacheable(url)) return undefined;

    registerSpriteCacheProtocol();
    return { url: `${SPRITE_CACHE_PROTOCOL}://${encodeURIComponent(url)}` };
}

/**
 * Only plain public https sprite files: nothing from our own server (those carry tokens and the default
 * sheet already has its own cache), nothing with a query string or credentials in the URL
 */
function isCacheable(url: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }

    if (parsed.protocol !== 'https:' || parsed.search || parsed.hash || parsed.username || parsed.password) return false;
    if (!/\.(json|png)$/.test(parsed.pathname)) return false;
    if (UNCACHED_SPRITE_HOSTS.includes(parsed.host)) return false;

    try {
        if (parsed.origin === new URL(stdurl('/api')).origin) return false;
    } catch {
        // No server URL to compare with: treat it as a public host
    }
    return true;
}

export function registerSpriteCacheProtocol(): void {
    if (registered) return;
    registered = true;

    mapgl.addProtocol(SPRITE_CACHE_PROTOCOL, async (params) => {
        const prefix = `${SPRITE_CACHE_PROTOCOL}://`;
        if (!params.url.startsWith(prefix)) throw new Error(`Unsupported cached sprite URL: ${params.url}`);

        let url: string;
        try {
            url = decodeURIComponent(params.url.slice(prefix.length));
        } catch {
            throw new Error(`Unsupported cached sprite URL: ${params.url}`);
        }
        // Whatever asked for this, never fetch more than the transform would have let through
        if (!isCacheable(url)) throw new Error(`Not a cacheable sprite URL: ${url}`);

        const ext = url.endsWith('.json') ? 'json' : 'png';
        const base = url.slice(0, -(ext.length + 1));
        const sheet = await resolveSheet(base);

        if (ext === 'json') return { data: sheet.json };
        return { data: await bytesOf(sheet.image) };
    });
}

/** Test hook: forget what has been registered or attempted */
export function resetSpriteCache(): void {
    timing.idleMs = IDLE_TIMEOUT_MS;
    UNCACHED_SPRITE_HOSTS.length = 0;
    registered = false;
    inflight.clear();
    lastRefreshAttempt.clear();
    deferredRefresh.clear();
}

/**
 * The stored sheet, or a fresh fetch when there is none. Never rejects: with nothing stored and no network
 * it returns an empty sheet, because MapLibre waits for every sprite of a style and one failure would take
 * the others down with it. An empty sheet is never stored.
 */
/**
 * Sheets are stored as bytes (a database that holds Blobs is slow to write on WebKit), but one stored by an earlier
 * release is still a Blob
 */
async function bytesOf(image: ArrayBuffer | Blob): Promise<ArrayBuffer> {
    return image instanceof Blob ? await image.arrayBuffer() : image;
}

async function resolveSheet(base: string): Promise<DBSprite> {
    const key = `${KEY_PREFIX}${base}`;

    let stored: DBSprite | undefined;
    try {
        stored = await db.sprite.get(key);
    } catch (err) {
        console.warn(`Sprite '${base}' could not be read from the local database`, err);
    }

    if (stored) {
        if (Date.now() - stored.updated > REFRESH_AFTER_MS) void refreshInBackground(base);
        return stored;
    }

    try {
        return await singleFlight(base, false);
    } catch (err) {
        console.warn(`Sprite '${base}' is not available and has not been stored yet, using an empty sheet`, err);
        return { id: key, updated: 0, json: {}, image: EMPTY_PNG.slice().buffer };
    }
}

async function refreshInBackground(base: string): Promise<void> {
    // TAK.NZ: the stored copy is used as it is; the refresh waits for the user or an unconstrained link
    if (shouldDeferTransfer(currentLowData(), false)) {
        if (!deferredRefresh.has(base)) {
            deferredRefresh.add(base);
            deferredChanged();
        }
        return;
    }
    const last = lastRefreshAttempt.get(base);
    if (last !== undefined && Date.now() - last < REFRESH_RETRY_MS) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    lastRefreshAttempt.set(base, Date.now());

    try {
        await singleFlight(base, true);
    } catch (err) {
        console.warn(`Sprite '${base}' could not be refreshed, keeping the stored copy`, err);
    }
}

function singleFlight(base: string, revalidate: boolean): Promise<DBSprite> {
    let pending = inflight.get(base);
    if (!pending) {
        pending = fetchPair(base, revalidate).finally(() => inflight.delete(base));
        inflight.set(base, pending);
    }
    return pending;
}

/** Fetch both halves, validate them, and replace the stored pair only when both are good */
async function fetchPair(base: string, revalidate: boolean): Promise<DBSprite> {
    const [jsonBytes, image] = await Promise.all([
        download(`${base}.json`, revalidate),
        download(`${base}.png`, revalidate),
    ]);

    let json: unknown;
    try {
        json = JSON.parse(await jsonBytes.text());
    } catch {
        throw new Error(`Sprite '${base}' JSON is not valid`);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json) || !Object.keys(json).length) {
        throw new Error(`Sprite '${base}' JSON has no icons`);
    }

    const head = new Uint8Array(await image.slice(0, PNG_SIGNATURE.length).arrayBuffer());
    if (PNG_SIGNATURE.some((byte, i) => head[i] !== byte)) throw new Error(`Sprite '${base}' PNG is not a PNG`);
    // A truncated download has a valid signature but does not decode
    const decoded = await createImageBitmap(image);
    decoded.close?.();

    const row: DBSprite = { id: `${KEY_PREFIX}${base}`, updated: Date.now(), json: json as Record<string, unknown>, image: await image.arrayBuffer() };
    try {
        await db.sprite.put(row);
        await trim(row.id);
    } catch (err) {
        // Still usable for this session
        console.warn(`Sprite '${base}' could not be stored in the local database`, err);
    }
    return row;
}

/** Drop the oldest cached sheets beyond MAX_CACHED_SHEETS, never the one just stored */
async function trim(keep: string): Promise<void> {
    const rows = await db.sprite.where('id').startsWith(KEY_PREFIX).toArray();
    if (rows.length <= MAX_CACHED_SHEETS) return;

    const drop = rows
        .filter((row) => row.id !== keep)
        .sort((a, b) => a.updated - b.updated)
        .slice(0, rows.length - MAX_CACHED_SHEETS)
        .map((row) => row.id);
    await db.sprite.bulkDelete(drop);
}

/**
 * Download a URL into a Blob. The request is abandoned when nothing has arrived for the idle timeout, whether
 * that is the headers or a chunk of the body, so a slow link that keeps moving is never cut off
 */
async function download(url: string, revalidate: boolean): Promise<Blob> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            controller.abort();
            // An abort errors a network body by itself; cancelling also ends a read that would otherwise wait
            reader?.cancel().catch(() => undefined);
        }, timing.idleMs);
    };

    arm();
    try {
        // `no-cache` makes the browser revalidate with the ETag it already holds, so an unchanged sheet
        // costs a 304 instead of a download
        const res = await fetch(url, { signal: controller.signal, ...(revalidate ? { cache: 'no-cache' as const } : {}) });
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        arm();

        if (!res.body) return await res.blob();

        reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            arm();
        }
        // A cancelled read ends like a finished one, so do not mistake a stalled body for a complete one
        if (controller.signal.aborted) throw new Error('aborted');
        return new Blob(chunks as BlobPart[], { type: res.headers.get('Content-Type') ?? undefined });
    } catch (err) {
        if (controller.signal.aborted) throw new Error(`${url} stalled for ${timing.idleMs / 1000} seconds`, { cause: err });
        throw err;
    } finally {
        clearTimeout(timer);
    }
}
