/*
* Where an offline pack lives on the device and how it is read.
*
* A pack is read through the Filesystem plugin with a native offset and length, not through the WebView file URL:
* Capacitor's Android file server answers a Range request with the rest of the file instead of the range
* (ionic-team/capacitor#8418), which breaks every PMTiles read. A plain GET of the whole file is fine, so that is
* how a pack is hashed.
*
* Every download attempt has a file name of its own (`attemptFileName`). The Android downloader forgets what it is
* doing when the app restarts, but the system keeps downloading, so a name that is reused could be written by two
* downloads at once.
*/
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { RangeResponse, Source } from 'pmtiles';
import { sha256Ranged, sha256Stream } from './sha256.ts';
import type { HashReply, HashRequest } from '../workers/sha256.ts';
import Sha256Worker from '../workers/sha256.ts?worker&url';

export const PACKS_DIR = 'OfflinePacks';

/** Offline packs are kept on Android and iOS. They are not tested on iOS yet: see FORK-DELTA.md */
export function supportsOfflinePacks(): boolean {
    const platform = Capacitor.getPlatform();
    return platform === 'android' || platform === 'ios';
}

/** Every pack id starts with this, which is how the downloader events of a pack are told from those of an overlay file */
export const PACK_ID_PREFIX = 'pack-';

/**
 * One pack per tileset: basemaps that list the same tileset share the file, and it is downloaded once. The `t-` and `u-`
 * (below) keep one pack's ids from ever being another's, whatever a tileset is called: a tileset name may contain dots and
 * start with digits, so `pack-<tileset>` could equal `pack-<basemap>-<tileset>` of a pack saved before sharing, and
 * `<id>.update` could equal the id of a tileset called `<name>.update`. Ids from before always have a number after `pack-`.
 */
export function packId(tileset: string): string {
    return `${PACK_ID_PREFIX}t-${tileset}`;
}
/** The basemaps a pack on the device serves */
export function packBasemaps(row: { basemap: number; basemaps?: Array<number> }): Array<number> {
    return row.basemaps?.length ? row.basemaps : [row.basemap];
}

/**
 * A pack has two places on the device, so an update can be downloaded next to the pack it replaces: the pack in use
 * stays until the new file is verified, then the old one is deleted. Which of the two holds the pack in use changes
 * with each update.
 */
export function packSlots(tileset: string): [string, string] {
    return [packId(tileset), `${PACK_ID_PREFIX}u-${tileset}`];
}

/** What names a pack's file: its row, or just the pack id */
export type PackFileRef = { id: string; file?: string };

/** The file name of a pack. Rows from before attempts had names of their own use `<id>.pmtiles` */
export function packFileName(pack: PackFileRef): string {
    return pack.file ?? `${pack.id}.pmtiles`;
}

/** Time and a few random characters, so two attempts in the same instant still differ */
function attemptToken(now: number): string {
    return `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A new file name for one download attempt of a pack */
export function attemptFileName(id: string, now = Date.now()): string {
    return `${id}.${attemptToken(now)}.pmtiles`;
}

/** A new id for the system downloader, for one download attempt of a pack */
export function attemptDownloadId(id: string, now = Date.now()): string {
    return `${id}~${attemptToken(now)}`;
}

/** Relative to the app's own files directory, which is where the downloader puts it */
export function packDestination(file: string): string {
    return `${PACKS_DIR}/${file}`;
}

function location(file: string): { directory: Directory; path: string } {
    return {
        directory: packDirectory(),
        path: packDestination(file),
    };
}

function packDirectory(): Directory {
    return Capacitor.getPlatform() === 'ios' ? Directory.Documents : Directory.External;
}

export type PackFileStat = { size: number; mtime: number };

/** Size and time of last change, or undefined when there is no file */
export async function packFileStat(file: string): Promise<PackFileStat | undefined> {
    try {
        const { size, mtime } = await Filesystem.stat(location(file));
        return { size, mtime };
    } catch {
        return undefined;
    }
}

/** Bytes on disk, or undefined when there is no file */
export async function packFileSize(file: string): Promise<number | undefined> {
    return (await packFileStat(file))?.size;
}

export async function deletePackFile(file: string): Promise<void> {
    await Filesystem.deleteFile(location(file)).catch(() => undefined);
}

/** Every file in the packs folder, to find the ones nothing refers to any more */
export async function listPackFiles(): Promise<Array<{ name: string; mtime: number }>> {
    try {
        const { files } = await Filesystem.readdir({ directory: packDirectory(), path: PACKS_DIR });
        return files.filter((file) => file.type === 'file').map((file) => ({ name: file.name, mtime: file.mtime }));
    } catch {
        return [];
    }
}

/** A URL the WebView can GET the whole file from. Not for Range requests */
export async function packFileUrl(file: string): Promise<string> {
    const { uri } = await Filesystem.getUri(location(file));
    return Capacitor.convertFileSrc(uri);
}

/** Read the first bytes of a pack file, for a check of its structure */
export async function readPackBytes(file: string, offset: number, length: number): Promise<Uint8Array> {
    const result = await Filesystem.readFile({ ...location(file), offset, length });
    const binary = atob(result.data as string);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

type HashRun = { url: string; size: number; ranged: boolean; onProgress?: (bytes: number) => void };

/** Hash on the page itself. Android streams one plain GET; iOS reads ranges */
async function hashHere(run: HashRun): Promise<string> {
    const { hex } = run.ranged
        ? await sha256Ranged(run.url, run.size, run.onProgress)
        : await sha256Stream(run.url, run.onProgress);
    return hex;
}

/**
 * Hash in a worker, so that hashing a file of a gigabyte does not take the page's time. Resolves undefined whenever the
 * worker cannot do it, whether it cannot start, dies or cannot read the file: the page may be able to, and a file that
 * cannot be read must not look like a file that is wrong.
 */
function hashInWorker(run: HashRun): Promise<string | undefined> {
    if (typeof Worker === 'undefined') return Promise.resolve(undefined);
    return new Promise((resolve) => {
        let worker: Worker;
        try {
            worker = new Worker(Sha256Worker, { type: 'module' });
        } catch {
            resolve(undefined);
            return;
        }
        worker.onmessage = (event: MessageEvent<HashReply>) => {
            const reply = event.data;
            if (reply.type === 'progress') {
                run.onProgress?.(reply.bytes);
                return;
            }
            worker.terminate();
            resolve(reply.type === 'done' ? reply.hex : undefined);
        };
        worker.onerror = () => {
            worker.terminate();
            resolve(undefined);
        };
        worker.postMessage({ url: run.url, size: run.size, ranged: run.ranged } satisfies HashRequest);
    });
}

/**
 * The sha256 of a pack file. Android streams one plain GET (its file server only gets Range requests wrong). iOS reads
 * ranges, because its file server loads the whole file into memory for a plain GET.
 */
export async function hashPackFile(file: string, size: number, onProgress?: (bytes: number) => void): Promise<string> {
    const run: HashRun = { url: await packFileUrl(file), size, ranged: Capacitor.getPlatform() === 'ios', onProgress };
    return await hashInWorker(run) ?? await hashHere(run);
}

/** PMTiles bytes of a pack, read natively at an offset */
export class PackFileSource implements Source {
    constructor(private readonly file: string) {}

    getKey(): string {
        return `pack:${this.file}`;
    }

    async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
        signal?.throwIfAborted();
        const bytes = await readPackBytes(this.file, offset, length);
        return { data: bytes.buffer as ArrayBuffer };
    }
}
