/*
* Offline basemap packs on this device: download, verify, forget.
*
* The offline_pack table is the only record of a pack. A row is `pending` from the moment a download starts and
* `complete` once the file has the size and the sha256 the server gave.
*
* The system keeps downloading when the app is closed or the phone sleeps, but the Android downloader plugin forgets
* what it was doing when the app restarts. So "the plugin does not know this download" is not "the download failed":
* nothing is deleted on that account. What is true is told by the file: it has its full size and has stopped
* changing. Each attempt has a file of its own, so an attempt the app has lost track of can never share a file with
* the next one. A file that fails its check after the system said it was done is downloaded again, once; a file that
* fails while the system has not said so may simply not be finished, and is checked again later.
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
    attemptDownloadId,
    attemptFileName,
    deletePackFile,
    hashPackFile,
    listPackFiles,
    packDestination,
    packFileName,
    packBasemaps,
    packFileStat,
    packSlots,
    readPackBytes,
    supportsOfflinePacks,
} from '../../utils/offline-pack-files.ts';
import { HEADER_BYTES, structureProblem } from '../../utils/pmtiles-structure.ts';
import { isNewer } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';
import { loadPackRegistry, reloadPackRegistry } from './basemap-packs.ts';
import { currentLowData } from '../../utils/low-data-state.ts';

export type PackProgress = {
    state: 'downloading' | 'verifying' | 'failed';
    /** 0 to 1 */
    progress: number;
    /** The downloader is waiting for a network it may use, for example Wi-Fi */
    waiting: boolean;
    message?: string;
    /** Bytes a second while downloading, smoothed. Missing until there is something to measure */
    speed?: number;
    /** Something to tell the person while the download goes on, for example that it seems to have stopped */
    note?: string;
};

/** Every download in flight, by pack id, plus the ones that failed since the packs were last listed */
export const packDownloads = reactive(new Map<string, PackProgress>());

// A pending download that has shown nothing for this long is given up
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 2000;
// A file that has not changed for this long is not being written
const QUIET_MS = 20_000;
// No movement for this long and the person is told the download may have stopped. Nothing is deleted
const STALL_MS = 3 * 60_000;
// A file that does not match while the system has not said it is done is looked at again after this long
const RECHECK_MS = 60_000;
const MAX_CHECKS = 3;
// Fresh downloads, on their own, after a file failed its check once the system said it was done
const MAX_ATTEMPTS = 1;
// A file in the packs folder that no pack refers to is deleted once it is this old
const ORPHAN_MS = 10 * 60_000;
// Progress shown on the page changes at most this often
const REPORT_EVERY_MS = 250;
// Android DownloadManager status codes
const STATUS_PAUSED = 4;
const STATUS_SUCCESSFUL = 8;
const STATUS_FAILED = 16;

const finishing = new Set<string>();
const lastChecked = new Map<string, number>();
const lastReported = new Map<string, number>();
const flow = new Map<string, { bytes: number; at: number; changedAt: number; speed?: number }>();
let poll: ReturnType<typeof setInterval> | undefined;
let ticking = false;

/** A file that is not what it should be, as opposed to one that is not finished */
class PackFileError extends Error {}

type Status = { state: 'active' | 'paused' | 'done' | 'failed' | 'unknown'; progress: number };

function downloadIdOf(row: DBOfflinePack): string {
    return row.download ?? row.id;
}

async function status(downloadId: string): Promise<Status> {
    let raw: Record<string, unknown>;
    try {
        raw = await CapacitorDownloader.checkStatus({ id: downloadId }) as unknown as Record<string, unknown>;
    } catch {
        // The plugin forgets its downloads when the app restarts. That says nothing about the download itself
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

/** Show progress, at most a few times a second unless something other than the number changed */
function report(id: string, entry: PackProgress, force = false): void {
    const now = Date.now();
    const before = packDownloads.get(id);
    const same = before && before.state === entry.state && before.waiting === entry.waiting
        && before.note === entry.note && before.message === entry.message;
    if (!force && same && now - (lastReported.get(id) ?? 0) < REPORT_EVERY_MS) return;
    lastReported.set(id, now);
    packDownloads.set(id, entry);
}

/** How fast bytes arrive, and for how long they have not */
function observe(id: string, bytes: number, now: number): { speed?: number; idleMs: number } {
    const seen = flow.get(id);
    if (!seen) {
        flow.set(id, { bytes, at: now, changedAt: now });
        return { idleMs: 0 };
    }
    if (bytes !== seen.bytes) {
        const seconds = (now - seen.at) / 1000;
        if (seconds > 0 && bytes > seen.bytes) {
            const rate = (bytes - seen.bytes) / seconds;
            seen.speed = seen.speed ? seen.speed * 0.7 + rate * 0.3 : rate;
        }
        seen.bytes = bytes;
        seen.at = now;
        seen.changedAt = now;
    }
    return { speed: seen.speed, idleMs: now - seen.changedAt };
}

function clearTracking(id: string): void {
    flow.delete(id);
    lastChecked.delete(id);
    lastReported.delete(id);
}

/** Whether this attempt of the pack is still the one recorded: not cancelled, not replaced by a fresh one */
async function stillCurrent(row: DBOfflinePack): Promise<boolean> {
    const now = await db.offline_pack.get(row.id);
    return !!now && now.state === 'pending' && downloadIdOf(now) === downloadIdOf(row);
}

async function forget(id: string): Promise<void> {
    const row = await db.offline_pack.get(id);
    await CapacitorDownloader.stop({ id: row ? downloadIdOf(row) : id }).catch(() => undefined);
    await deletePackFile(row ? packFileName(row) : `${id}.pmtiles`);
    await db.offline_pack.delete(id);
    clearTracking(id);
}

async function fail(id: string, message: string): Promise<void> {
    await forget(id);
    packDownloads.set(id, { state: 'failed', progress: 0, waiting: false, message });
    await reloadPackRegistry();
}

/** Hand a pack's current attempt to the system downloader */
async function beginDownload(row: DBOfflinePack): Promise<void> {
    // The token goes in the URL, not a header: the API answers with a redirect to a signed storage link, and
    // storage refuses a signed link that also carries an Authorization header
    const url = stdurl(`/api/basemap/${row.basemap}/offline/pack/${encodeURIComponent(row.tileset)}/download`);
    const token = await getRuntimeToken();
    if (token) url.searchParams.set('token', token);

    await CapacitorDownloader.download({
        id: downloadIdOf(row),
        url: String(url),
        destination: packDestination(packFileName(row)),
        network: row.wifiOnly === false ? 'cellular' : 'wifi-only',
        notification: 'progress',
        title: row.label,
        description: 'Downloading for offline use',
        downloadCompletedNotificationText: `${row.label} is available offline`,
    });
}

/** Download a pack again, into a new file, after the one it had failed its check */
async function redownload(row: DBOfflinePack, why: string): Promise<void> {
    await CapacitorDownloader.stop({ id: downloadIdOf(row) }).catch(() => undefined);
    await deletePackFile(packFileName(row));
    clearTracking(row.id);
    // The row as it is now, not as the check began with: the catalog may have changed which basemaps the pack serves since
    const latest = await db.offline_pack.get(row.id);
    if (!latest || latest.state === 'complete') return;
    const next: DBOfflinePack = {
        ...latest,
        file: attemptFileName(row.id),
        download: attemptDownloadId(row.id),
        attempts: (row.attempts ?? 0) + 1,
        checks: 0,
        state: 'pending',
        started: Date.now(),
    };
    await db.offline_pack.put(next);
    report(row.id, { state: 'downloading', progress: 0, waiting: false, note: `${why} Downloading it again.` }, true);
    try {
        await beginDownload(next);
    } catch (err) {
        await fail(row.id, `Could not download it again: ${err instanceof Error ? err.message : String(err)}`);
        return;
    }
    startPolling();
}

/**
 * The file is, or may be, all there: look at it, and make the pack usable if it is right. `confirmed` says that the
 * system downloader reported the download finished. Without that, a file that does not match may just be unfinished.
 */
async function verify(id: string, confirmed: boolean): Promise<void> {
    if (finishing.has(id)) return;
    finishing.add(id);
    let row: DBOfflinePack | undefined;
    try {
        row = await db.offline_pack.get(id);
        if (!row || row.state === 'complete') return;
        const file = packFileName(row);

        const stat = await packFileStat(file);
        if (!stat || stat.size !== row.size) {
            if (!confirmed) return;
            throw new PackFileError(`The file has ${stat?.size ?? 0} bytes instead of ${row.size}.`);
        }
        const problem = structureProblem(await readPackBytes(file, 0, HEADER_BYTES), row);
        if (problem) throw new PackFileError(problem);

        if (row.sha256) {
            report(id, { state: 'verifying', progress: 0, waiting: false }, true);
            lastChecked.set(id, Date.now());
            let cancelled = false;
            let hex: string;
            try {
                hex = await hashPackFile(file, row.size, (bytes) => {
                    // Progress of a pack that was cancelled meanwhile must not bring it back onto the screen
                    if (cancelled || !packDownloads.has(id)) { cancelled = true; return; }
                    report(id, { state: 'verifying', progress: Math.min(bytes / row!.size, 1), waiting: false });
                });
            } catch (err) {
                // A file that cannot be read is not a file that is wrong: keep it, try again a few times, then say why
                if (!(await stillCurrent(row))) return;
                const checks = (row.checks ?? 0) + 1;
                await db.offline_pack.update(id, { checks });
                const why = err instanceof Error ? err.message : String(err);
                report(id, {
                    state: 'downloading',
                    progress: 0.99,
                    waiting: false,
                    note: checks > MAX_CHECKS
                        ? `The file could not be checked (${why}). Cancel and try again.`
                        : `The file could not be read to be checked (${why}). Trying again shortly.`,
                }, true);
                return;
            }
            // Cancelled or replaced while the file was being checked: what is recorded now is not this attempt's to finish
            if (!(await stillCurrent(row))) return;
            if (hex !== row.sha256) {
                if (!confirmed && (row.checks ?? 0) < MAX_CHECKS) {
                    // The system may still be writing it: look again later, without deleting anything
                    await db.offline_pack.update(id, { checks: (row.checks ?? 0) + 1 });
                    report(id, { state: 'downloading', progress: 0.99, waiting: false, note: 'Checking the file again in a moment.' }, true);
                    return;
                }
                throw new PackFileError('The file does not match its checksum.');
            }
        }

        await db.offline_pack.update(id, { state: 'complete', installed: Date.now() });
        // The pack this one replaces goes now that the new file is in use: both are read until then, the newer first
        // One with newer source data than this stays: this was only the newest the catalog knew when it started. A copy that
        // cannot be deleted now is not a reason to fail a pack that is verified: it is found again at the next update
        for (const other of await db.offline_pack.toArray()) {
            if (other.id === id || other.tileset !== row.tileset || other.state !== 'complete') continue;
            if ((other.source_date ?? '') > (row.source_date ?? '')) continue;
            try {
                await forget(other.id);
            } catch (err) {
                console.warn('Failed to delete the offline pack this one replaces', err);
            }
        }
        packDownloads.delete(id);
        clearTracking(id);
        await reloadPackRegistry();
    } catch (err) {
        // A pack cancelled meanwhile stays cancelled
        if (row && !(await stillCurrent(row))) return;
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof PackFileError && row && (row.attempts ?? 0) < MAX_ATTEMPTS) {
            // TAK.NZ: a second copy of a large file is not fetched behind the user's back while Data saver is on
            if (currentLowData()) {
                await fail(id, `${message} It was not downloaded again because Data saver is on. Tap Download to try again.`);
            } else {
                await redownload(row, message);
            }
        } else {
            await fail(id, message);
        }
    } finally {
        finishing.delete(id);
    }
}

/** Not again straight after the last check, which can take minutes, and not for ever */
function shouldCheck(id: string, row: DBOfflinePack, now: number): boolean {
    return (row.checks ?? 0) <= MAX_CHECKS && now - (lastChecked.get(id) ?? 0) >= RECHECK_MS;
}

/**
 * Look at one pack that is not finished and settle what can be settled. Never waits for a check of the file, which can
 * take minutes, so that the other packs keep moving.
 */
async function settle(id: string): Promise<void> {
    if (finishing.has(id)) return;
    const row = await db.offline_pack.get(id);
    if (!row || row.state === 'complete') return;
    const now = Date.now();
    const [system, stat] = await Promise.all([status(downloadIdOf(row)), packFileStat(packFileName(row))]);

    if (system.state === 'failed') {
        await fail(id, 'The download failed.');
        return;
    }
    if (system.state === 'done') {
        if (shouldCheck(id, row, now)) void verify(id, true);
        return;
    }
    if (system.state === 'active' || system.state === 'paused') {
        const { speed } = observe(id, system.progress * row.size, now);
        report(id, { state: 'downloading', progress: system.progress, waiting: system.state === 'paused', speed: system.state === 'paused' ? undefined : speed });
        return;
    }

    // The plugin does not know this download. The file says how it is going
    if (stat && stat.size === row.size && now - stat.mtime > QUIET_MS) {
        if (shouldCheck(id, row, now)) void verify(id, false);
        return;
    }
    if (now - row.started > PENDING_TTL_MS) {
        await fail(id, 'The download did not finish.');
        return;
    }
    const { speed, idleMs } = observe(id, stat?.size ?? 0, now);
    report(id, {
        state: 'downloading',
        // A file the system reserved at its full size is not a finished one
        progress: stat ? Math.min(stat.size / row.size, 0.99) : 0,
        waiting: false,
        speed,
        note: idleMs > STALL_MS ? 'The download may have stopped. Cancel and try again if it does not continue.' : undefined,
    });
}

async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
        const pending = (await db.offline_pack.toArray()).filter((row) => row.state === 'pending');
        await Promise.all(pending.map((row) => settle(row.id).catch((err) => console.warn('Failed to check an offline pack download', err))));
        if (!pending.length) stopPolling();
    } finally {
        ticking = false;
    }
}

function startPolling(): void {
    poll ??= setInterval(() => void tick(), POLL_MS);
}

function stopPolling(): void {
    if (poll) clearInterval(poll);
    poll = undefined;
}

export type PackBasemap = { id: number; name: string; /** vector, raster or raster-dem */ type?: string };

/**
 * Start downloading a pack of a basemap. Resolves when the download has been handed to the system, not when it ends:
 * watch packDownloads for that.
 */
export async function installOfflinePack(
    basemap: PackBasemap,
    pack: OfflinePack,
    opts: { wifiOnly: boolean, basemaps?: Array<number> },
): Promise<void> {
    if (!supportsOfflinePacks()) throw new Error('Offline packs are not available on this device yet');
    const slots = packSlots(pack.tileset);
    if (slots.some((slot) => {
        const running = packDownloads.get(slot);
        return running && running.state !== 'failed';
    })) return;
    // By tileset, whichever basemap it was downloaded for: one file serves every basemap that lists the tileset. Packs saved
    // before sharing can leave two complete rows for one tileset, and the newest source data is the one that counts
    const current = (await db.offline_pack.toArray())
        .filter((row) => row.tileset === pack.tileset && row.state === 'complete')
        .sort((a, b) => (b.source_date ?? '').localeCompare(a.source_date ?? '') || b.installed - a.installed)[0];
    // A pack that is already here is only downloaded again when the source data is newer. The new file goes to the
    // other place, and the pack in use stays until it is done
    if (current && !isNewer(pack.source_date, current.source_date)) return;
    const id = current ? slots.find((slot) => slot !== current.id)! : slots[0];
    // Whatever a failed or abandoned try left behind
    await forget(id);
    const row: DBOfflinePack = {
        id,
        file: attemptFileName(id),
        download: attemptDownloadId(id),
        attempts: 0,
        wifiOnly: opts.wifiOnly,
        basemap: basemap.id,
        basemap_name: basemap.name,
        basemap_type: basemap.type,
        basemaps: [...new Set([basemap.id, ...(opts.basemaps ?? [])])],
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

    try {
        await beginDownload(row);
    } catch (err) {
        await fail(id, err instanceof Error ? err.message : String(err));
        throw err;
    }
    startPolling();
}

/**
 * Tell the packs on the device which basemaps use them, from the catalog: a tileset an admin attached to another basemap
 * afterwards serves that basemap too, with no new download. A tileset the catalog no longer lists keeps what it had.
 */
export async function syncPackBasemaps(catalog: Array<{ id: number, name?: string, packs: Array<{ tileset: string }> }>): Promise<void> {
    let changed = false;
    for (const row of await db.offline_pack.toArray()) {
        const listing = catalog.filter((item) => item.packs.some((pack) => pack.tileset === row.tileset));
        const ids = listing.map((item) => item.id).sort((a, b) => a - b);
        if (!ids.length) continue;
        const have = [...packBasemaps(row)].sort((a, b) => a - b);
        // The download address names `basemap`, and the server only serves a tileset through a basemap that lists it: when
        // that basemap no longer does, a retry would be refused, so the pack is moved to one that does
        const via = ids.includes(row.basemap) ? undefined : listing.find((item) => item.id === ids[0])!;
        const same = ids.length === have.length && ids.every((id, i) => id === have[i]);
        if (same && !via) continue;
        await db.offline_pack.update(row.id, {
            basemaps: ids,
            ...(via ? { basemap: via.id, basemap_name: via.name ?? row.basemap_name } : {}),
        });
        changed = true;
    }
    if (changed) await reloadPackRegistry();
}
/** Stop a download, or delete a finished pack */
export async function removeOfflinePack(id: string): Promise<void> {
    await forget(id);
    packDownloads.delete(id);
    await reloadPackRegistry();
}

/** Stop every download and delete every pack on the device, including files no pack refers to, for a sign-out */
export async function clearOfflinePacks(): Promise<void> {
    if (!supportsOfflinePacks()) return;
    stopPolling();

    for (const row of await db.offline_pack.toArray().catch(() => [])) {
        await forget(row.id).catch((err) => console.warn('Failed to delete an offline pack', err));
    }

    for (const file of await listPackFiles()) await deletePackFile(file.name);

    packDownloads.clear();
    await reloadPackRegistry();
}

/** Delete the files in the packs folder that no pack refers to: attempts that were given up or lost track of */
async function collectOrphans(rows: Array<DBOfflinePack>): Promise<void> {
    const kept = new Set(rows.map((row) => packFileName(row)));
    const now = Date.now();
    for (const file of await listPackFiles()) {
        if (!kept.has(file.name) && now - file.mtime > ORPHAN_MS) await deletePackFile(file.name);
    }
}

/** Settle what happened while this page was not watching: finished downloads, downloads that went on, files that went missing */
export async function reconcileOfflinePacks(): Promise<void> {
    for (const row of await db.offline_pack.toArray()) {
        // The person can delete the file from outside the app
        if (row.state === 'complete' && (await packFileStat(packFileName(row)))?.size !== row.size) {
            await db.offline_pack.delete(row.id);
            await reloadPackRegistry();
        }
    }
    await collectOrphans(await db.offline_pack.toArray());
    await tick();
    if ((await db.offline_pack.toArray()).some((row) => row.state === 'pending')) startPolling();
}

/** The pack whose current attempt the system downloader calls `downloadId` */
async function rowOfDownload(downloadId: string): Promise<DBOfflinePack | undefined> {
    return (await db.offline_pack.toArray()).find((row) => downloadIdOf(row) === downloadId);
}

/** Start watching the downloader. Returns the function that stops. Does nothing where packs are not supported */
export function initOfflinePacks(): () => void {
    if (!supportsOfflinePacks()) return () => undefined;

    const handles: Array<Promise<PluginListenerHandle>> = [
        CapacitorDownloader.addListener('downloadCompleted', ({ id }) => {
            if (!id.startsWith(PACK_ID_PREFIX)) return;
            void rowOfDownload(id).then((row) => row && verify(row.id, true));
        }),
        CapacitorDownloader.addListener('downloadFailed', ({ id, error }) => {
            if (!id.startsWith(PACK_ID_PREFIX)) return;
            void rowOfDownload(id).then((row) => row && fail(row.id, error || 'The download failed.'));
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
