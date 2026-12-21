/*
* Offline basemap packs on this device: download, verify, forget.
*
* The offline_pack table is the only record of a pack. A row is `pending` from the moment a download starts and
* `complete` once the file has the size and the sha256 the server gave. The downloader keeps going when the app
* is closed, so whatever finished in the meantime is settled the next time the app starts or comes back.
*/
import { reactive } from 'vue';
import { App } from '@capacitor/app';
import { CapacitorDownloader } from '@capgo/capacitor-downloader';
import type { PluginListenerHandle } from '@capacitor/core';
import { db } from '../../database.ts';
import type { DBOfflinePack } from '../../database.ts';
import { getRuntimeToken, stdurl } from '../../std.ts';
import {
    PACK_ID_PREFIX,
    deletePackFile,
    hashPackFile,
    packDestination,
    packFileSize,
    packSlots,
    supportsOfflinePacks,
} from '../../utils/offline-pack-files.ts';
import { isNewer } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';
import { loadPackRegistry, reloadPackRegistry } from './basemap-packs.ts';

export type PackProgress = {
    state: 'downloading' | 'verifying' | 'failed';
    /** 0 to 1 */
    progress: number;
    /** The downloader is waiting for a network it may use, for example Wi-Fi */
    waiting: boolean;
    message?: string;
};

/** Every download in flight, by pack id, plus the ones that failed since the packs were last listed */
export const packDownloads = reactive(new Map<string, PackProgress>());

// A pending download that has shown nothing for this long is given up
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 2000;
// Android DownloadManager status codes
const STATUS_PAUSED = 4;
const STATUS_SUCCESSFUL = 8;
const STATUS_FAILED = 16;

const finishing = new Set<string>();
let poll: ReturnType<typeof setInterval> | undefined;

type Status = { state: 'active' | 'paused' | 'done' | 'failed' | 'unknown'; progress: number };

async function status(id: string): Promise<Status> {
    let raw: Record<string, unknown>;
    try {
        raw = await CapacitorDownloader.checkStatus({ id }) as unknown as Record<string, unknown>;
    } catch {
        return { state: 'unknown', progress: 0 };
    }
    // Android reports DownloadManager's { status, bytesDownloaded, bytesTotal }, iOS { state, progress }
    if (typeof raw.status === 'number') {
        const total = Number(raw.bytesTotal ?? 0);
        const progress = total > 0 ? Number(raw.bytesDownloaded ?? 0) / total : 0;
        if (raw.status === STATUS_SUCCESSFUL) return { state: 'done', progress: 1 };
        if (raw.status === STATUS_FAILED) return { state: 'failed', progress };
        return { state: raw.status === STATUS_PAUSED ? 'paused' : 'active', progress };
    }
    if (raw.state === 'DONE') return { state: 'done', progress: 1 };
    if (raw.state === 'ERROR') return { state: 'failed', progress: Number(raw.progress ?? 0) };
    if (raw.state === 'PAUSED') return { state: 'paused', progress: Number(raw.progress ?? 0) };
    return { state: 'active', progress: Number(raw.progress ?? 0) };
}

async function forget(id: string): Promise<void> {
    await CapacitorDownloader.stop({ id }).catch(() => undefined);
    await deletePackFile(id);
    await db.offline_pack.delete(id);
}

async function fail(id: string, message: string): Promise<void> {
    await forget(id);
    packDownloads.set(id, { state: 'failed', progress: 0, waiting: false, message });
    await reloadPackRegistry();
}

async function finish(id: string): Promise<void> {
    if (finishing.has(id)) return;
    finishing.add(id);
    try {
        const row = await db.offline_pack.get(id);
        if (!row || row.state === 'complete') return;

        const size = await packFileSize(id);
        if (size !== row.size) throw new Error(`The file has ${size ?? 0} bytes instead of ${row.size}`);

        if (row.sha256) {
            packDownloads.set(id, { state: 'verifying', progress: 0, waiting: false });
            const hex = await hashPackFile(id, row.size, (bytes) => {
                packDownloads.set(id, { state: 'verifying', progress: Math.min(bytes / row.size, 1), waiting: false });
            });
            if (hex !== row.sha256) throw new Error('The file does not match its checksum');
        }

        await db.offline_pack.update(id, { state: 'complete', installed: Date.now() });
        // The pack this one replaces goes now that the new file is in use: both are read until then, the newer first
        for (const other of await db.offline_pack.where('basemap').equals(row.basemap).toArray()) {
            if (other.id !== id && other.tileset === row.tileset && other.state === 'complete') await forget(other.id);
        }
        packDownloads.delete(id);
        await reloadPackRegistry();
    } catch (err) {
        await fail(id, err instanceof Error ? err.message : String(err));
    } finally {
        finishing.delete(id);
    }
}

async function tick(): Promise<void> {
    for (const [id, entry] of [...packDownloads]) {
        if (entry.state !== 'downloading') continue;
        const now = await status(id);
        if (now.state === 'done') {
            await finish(id);
        } else if (now.state === 'failed') {
            await fail(id, 'The download failed');
        } else if (now.state === 'unknown') {
            // The downloader no longer knows it: finished while this page was not running, or gone
            if (await packFileSize(id) === (await db.offline_pack.get(id))?.size) await finish(id);
            else await fail(id, 'The download was interrupted');
        } else {
            packDownloads.set(id, { state: 'downloading', progress: now.progress, waiting: now.state === 'paused' });
        }
    }
    if (![...packDownloads.values()].some((entry) => entry.state === 'downloading')) stopPolling();
}

function startPolling(): void {
    poll ??= setInterval(() => void tick().catch((err) => console.warn('Failed to check offline pack downloads', err)), POLL_MS);
}

function stopPolling(): void {
    if (poll) clearInterval(poll);
    poll = undefined;
}

export type PackBasemap = { id: number; name: string };


/**
 * Start downloading a pack of a basemap. Resolves when the download has been handed to the system, not when it ends:
 * watch packDownloads for that.
 */
export async function installOfflinePack(basemap: PackBasemap, pack: OfflinePack, opts: { wifiOnly: boolean }): Promise<void> {
    if (!supportsOfflinePacks()) throw new Error('Offline packs are not available on this device yet');
    const slots = packSlots(basemap.id, pack.tileset);
    if (slots.some((slot) => {
        const running = packDownloads.get(slot);
        return running && running.state !== 'failed';
    })) return;
    const rows = await Promise.all(slots.map((slot) => db.offline_pack.get(slot)));
    const current = rows.find((row) => row?.state === 'complete');
    // A pack that is already here is only downloaded again when the source data is newer. The new file goes to the
    // other place, and the pack in use stays until it is done
    if (current && !isNewer(pack.source_date, current.source_date)) return;
    const id = current ? slots.find((slot) => slot !== current.id)! : slots[0];
    // Whatever a failed or abandoned try left behind
    await forget(id);
    const row: DBOfflinePack = {
        id,
        basemap: basemap.id,
        basemap_name: basemap.name,
        tileset: pack.tileset,
        label: pack.label,
        group: pack.group,
        size: pack.size,
        sha256: pack.sha256,
        source_date: pack.source_date,
        tile_type: pack.tile_type,
        // Plain copies: the pack usually comes from reactive component state, and IndexedDB cannot store a Vue proxy
        bounds: [...pack.bounds] as DBOfflinePack['bounds'],
        minzoom: pack.minzoom,
        maxzoom: pack.maxzoom,
        layers: [...pack.layers],
        state: 'pending',
        started: Date.now(),
        installed: 0,
    };
    try {
        await db.offline_pack.put(row);
    } catch (err) {
        // Show it on the row, with "Try again", instead of leaving a tap that does nothing
        packDownloads.set(id, { state: 'failed', progress: 0, waiting: false, message: `Could not start the download: ${err instanceof Error ? err.message : String(err)}` });
        throw err;
    }
    packDownloads.set(id, { state: 'downloading', progress: 0, waiting: false });

    // The token goes in the URL, not a header: the API answers with a redirect to a signed storage link, and
    // storage refuses a signed link that also carries an Authorization header
    const url = stdurl(`/api/basemap/${basemap.id}/offline/pack/${encodeURIComponent(pack.tileset)}/download`);
    const token = await getRuntimeToken();
    if (token) url.searchParams.set('token', token);

    try {
        await CapacitorDownloader.download({
            id,
            url: String(url),
            destination: packDestination(id),
            network: opts.wifiOnly ? 'wifi-only' : 'cellular',
            notification: 'progress',
            title: pack.label,
            description: 'Downloading for offline use',
            downloadCompletedNotificationText: `${pack.label} is available offline`,
        });
    } catch (err) {
        await fail(id, err instanceof Error ? err.message : String(err));
        throw err;
    }
    startPolling();
}

/** Stop a download, or delete a finished pack */
export async function removeOfflinePack(id: string): Promise<void> {
    await forget(id);
    packDownloads.delete(id);
    await reloadPackRegistry();
}

/** Settle what happened while this page was not watching: finished downloads, downloads that died, files that went missing */
export async function reconcileOfflinePacks(): Promise<void> {
    for (const row of await db.offline_pack.toArray()) {
        if (finishing.has(row.id)) continue;
        if (row.state === 'complete') {
            // The user can delete the file from outside the app
            if (await packFileSize(row.id) !== row.size) {
                await db.offline_pack.delete(row.id);
                await reloadPackRegistry();
            }
            continue;
        }

        const now = await status(row.id);
        const size = await packFileSize(row.id);
        if (now.state === 'done' || size === row.size) {
            await finish(row.id);
        } else if (now.state === 'active' || now.state === 'paused') {
            packDownloads.set(row.id, { state: 'downloading', progress: now.progress, waiting: now.state === 'paused' });
        } else if (now.state === 'failed' || Date.now() - row.started > PENDING_TTL_MS || now.state === 'unknown') {
            await fail(row.id, 'The download was interrupted');
        }
    }
    if ([...packDownloads.values()].some((entry) => entry.state === 'downloading')) startPolling();
}

/** Start watching the downloader. Returns the function that stops. Does nothing where packs are not supported */
export function initOfflinePacks(): () => void {
    if (!supportsOfflinePacks()) return () => undefined;

    const handles: Array<Promise<PluginListenerHandle>> = [
        CapacitorDownloader.addListener('downloadCompleted', ({ id }) => {
            if (id.startsWith(PACK_ID_PREFIX)) void finish(id);
        }),
        CapacitorDownloader.addListener('downloadFailed', ({ id, error }) => {
            if (id.startsWith(PACK_ID_PREFIX)) void fail(id, error || 'The download failed');
        }),
        App.addListener('resume', () => {
            void reconcileOfflinePacks().catch((err) => console.warn('Failed to settle offline packs', err));
        }),
    ];

    void loadPackRegistry()
        .then(reconcileOfflinePacks)
        .catch((err) => console.warn('Failed to load offline packs', err));

    return () => {
        stopPolling();
        for (const handle of handles) void handle.then((h) => h.remove());
    };
}
