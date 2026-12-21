/*
* Where an offline pack lives on the device and how it is read.
*
* A pack is read through the Filesystem plugin with a native offset and length, not through the WebView file URL:
* Capacitor's Android file server answers a Range request with the rest of the file instead of the range
* (ionic-team/capacitor#8418), which breaks every PMTiles read. A plain GET of the whole file is fine, so that is
* how a pack is hashed.
*/
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { RangeResponse, Source } from 'pmtiles';
import { sha256Ranged, sha256Stream } from './sha256.ts';

export const PACKS_DIR = 'OfflinePacks';

/** Offline packs are kept on Android and iOS. They are not tested on iOS yet: see FORK-DELTA.md */
export function supportsOfflinePacks(): boolean {
    const platform = Capacitor.getPlatform();
    return platform === 'android' || platform === 'ios';
}

/** Every pack id starts with this, which is how the downloader events of a pack are told from those of an overlay file */
export const PACK_ID_PREFIX = 'pack-';

export function packId(basemap: number, tileset: string): string {
    return `${PACK_ID_PREFIX}${basemap}-${tileset}`;
}

/**
 * A pack has two places on the device, so an update can be downloaded next to the pack it replaces: the pack in use
 * stays until the new file is verified, then the old one is deleted. Which of the two holds the pack in use changes
 * with each update.
 */
export function packSlots(basemap: number, tileset: string): [string, string] {
    const id = packId(basemap, tileset);
    return [id, `${id}.update`];
}

/** Relative to the app's own files directory, which is where the downloader puts it */
export function packDestination(id: string): string {
    return `${PACKS_DIR}/${id}.pmtiles`;
}

function location(id: string): { directory: Directory; path: string } {
    return {
        directory: Capacitor.getPlatform() === 'ios' ? Directory.Documents : Directory.External,
        path: packDestination(id),
    };
}

/** Bytes on disk, or undefined when there is no file */
export async function packFileSize(id: string): Promise<number | undefined> {
    try {
        return (await Filesystem.stat(location(id))).size;
    } catch {
        return undefined;
    }
}

export async function deletePackFile(id: string): Promise<void> {
    await Filesystem.deleteFile(location(id)).catch(() => undefined);
}

/** A URL the WebView can GET the whole file from. Not for Range requests */
export async function packFileUrl(id: string): Promise<string> {
    const { uri } = await Filesystem.getUri(location(id));
    return Capacitor.convertFileSrc(uri);
}

/**
 * The sha256 of a pack file. Android streams one plain GET (its file server only gets Range requests wrong). iOS reads
 * ranges, because its file server loads the whole file into memory for a plain GET.
 */
export async function hashPackFile(id: string, size: number, onProgress?: (bytes: number) => void): Promise<string> {
    const url = await packFileUrl(id);
    const { hex } = Capacitor.getPlatform() === 'ios'
        ? await sha256Ranged(url, size, onProgress)
        : await sha256Stream(url, onProgress);
    return hex;
}

/** PMTiles bytes of a pack, read natively at an offset */
export class PackFileSource implements Source {
    constructor(private readonly id: string) {}

    getKey(): string {
        return `pack:${this.id}`;
    }

    async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
        signal?.throwIfAborted();
        const result = await Filesystem.readFile({ ...location(this.id), offset, length });
        const binary = atob(result.data as string);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return { data: bytes.buffer };
    }
}
