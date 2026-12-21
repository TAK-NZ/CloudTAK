import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makePMTilesWithTiles, toBase64 } from '../test/pmtiles-fixture.ts';

const state = vi.hoisted(() => ({ platform: 'android' }));
const filesystem = vi.hoisted(() => ({
    readFile: vi.fn(),
    stat: vi.fn(),
    readdir: vi.fn(),
    deleteFile: vi.fn(async () => undefined),
    getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///data/${path}` })),
}));

vi.mock('@capacitor/core', () => ({
    Capacitor: {
        getPlatform: () => state.platform,
        convertFileSrc: (uri: string) => `https://localhost/_capacitor_file_${uri.slice('file://'.length)}`,
    }
}));
vi.mock('@capacitor/filesystem', () => ({
    Directory: { Documents: 'DOCUMENTS', External: 'EXTERNAL' },
    Filesystem: filesystem,
}));

import {
    PackFileSource,
    attemptDownloadId,
    attemptFileName,
    deletePackFile,
    hashPackFile,
    listPackFiles,
    packDestination,
    packFileName,
    packFileSize,
    packFileStat,
    packFileUrl,
    packBasemaps,
    packId,
    packSlots,
    readPackBytes,
    supportsOfflinePacks,
    PACK_ID_PREFIX,
} from './offline-pack-files.ts';

beforeEach(() => {
    vi.clearAllMocks();
    state.platform = 'android';
});

describe('offline pack files', () => {
    it('supports packs on Android and iOS, not on the web', () => {
        expect(supportsOfflinePacks()).toBe(true);
        state.platform = 'ios';
        expect(supportsOfflinePacks()).toBe(true);
        state.platform = 'web';
        expect(supportsOfflinePacks()).toBe(false);
    });

    it('names a pack by its tileset, so basemaps that share a tileset share the pack', () => {
        const id = packId('linz-vector-north');
        expect(id).toBe('pack-t-linz-vector-north');
        expect(id.startsWith(PACK_ID_PREFIX)).toBe(true);
    });
    it('gives a pack two places, so an update can be downloaded next to it', () => {
        expect(packSlots('linz-vector-north')).toEqual(['pack-t-linz-vector-north', 'pack-u-linz-vector-north']);
    });
    it('never gives two packs the same id, whatever the tilesets are called', () => {
        // A tileset name may contain dots and start with digits
        const ids = ['north', 'north.update', '48-north', 'u-north', 't-north'].flatMap((tileset) => packSlots(tileset));
        expect(new Set(ids).size).toBe(ids.length);
        // Ids from before sharing have a basemap number straight after "pack-"
        for (const id of ids) expect(/^pack-\d+-/.test(id)).toBe(false);
    });
    it('says which basemaps a pack serves: the listed ones, or for an older row the one it was downloaded for', () => {
        expect(packBasemaps({ basemap: 48, basemaps: [48, 7] })).toEqual([48, 7]);
        expect(packBasemaps({ basemap: 48 })).toEqual([48]);
        expect(packBasemaps({ basemap: 48, basemaps: [] })).toEqual([48]);
    });
    it('gives every download attempt a file and a downloader id of its own', () => {
        const first = attemptFileName('pack-48-a', 1_000_000);
        const second = attemptFileName('pack-48-a', 1_000_001);
        expect(first).not.toBe(second);
        expect(first.startsWith('pack-48-a.')).toBe(true);
        expect(first.endsWith('.pmtiles')).toBe(true);
        expect(attemptDownloadId('pack-48-a', 1_000_000)).not.toBe(attemptDownloadId('pack-48-a', 1_000_001));
        expect(attemptDownloadId('pack-48-a').startsWith(PACK_ID_PREFIX)).toBe(true);
        expect(packDestination(first)).toBe(`OfflinePacks/${first}`);
    });

    it('uses <id>.pmtiles for a pack recorded before attempts had files of their own', () => {
        expect(packFileName({ id: 'pack-48-a' })).toBe('pack-48-a.pmtiles');
        expect(packFileName({ id: 'pack-48-a', file: 'pack-48-a.abc.pmtiles' })).toBe('pack-48-a.abc.pmtiles');
    });

    it('reports size and time of change, or nothing when the file is gone', async () => {
        filesystem.stat.mockResolvedValueOnce({ size: 1234, mtime: 99, type: 'file', uri: 'x' });
        expect(await packFileStat('a.pmtiles')).toEqual({ size: 1234, mtime: 99 });
        expect(filesystem.stat).toHaveBeenCalledWith({ directory: 'EXTERNAL', path: 'OfflinePacks/a.pmtiles' });
        filesystem.stat.mockResolvedValueOnce({ size: 7, mtime: 1 });
        expect(await packFileSize('a.pmtiles')).toBe(7);
        filesystem.stat.mockRejectedValueOnce(new Error('File does not exist'));
        expect(await packFileStat('a.pmtiles')).toBeUndefined();
    });

    it('keeps packs in the files directory on Android and in Documents on iOS', async () => {
        filesystem.stat.mockResolvedValue({ size: 1, mtime: 1 });
        await packFileSize('a.pmtiles');
        expect(filesystem.stat).toHaveBeenLastCalledWith({ directory: 'EXTERNAL', path: 'OfflinePacks/a.pmtiles' });
        state.platform = 'ios';
        await packFileSize('a.pmtiles');
        expect(filesystem.stat).toHaveBeenLastCalledWith({ directory: 'DOCUMENTS', path: 'OfflinePacks/a.pmtiles' });
    });

    it('lists the files in the packs folder, leaving out folders, and an empty list when there is no folder', async () => {
        filesystem.readdir.mockResolvedValueOnce({ files: [
            { name: 'a.pmtiles', type: 'file', mtime: 5, size: 1, uri: 'x' },
            { name: 'sub', type: 'directory', mtime: 6, size: 0, uri: 'y' },
        ] });
        expect(await listPackFiles()).toEqual([{ name: 'a.pmtiles', mtime: 5 }]);
        filesystem.readdir.mockRejectedValueOnce(new Error('Folder does not exist'));
        expect(await listPackFiles()).toEqual([]);
    });

    it('ignores a missing file when deleting', async () => {
        filesystem.deleteFile.mockRejectedValueOnce(new Error('File does not exist'));
        await expect(deletePackFile('a.pmtiles')).resolves.toBeUndefined();
    });

    it('gives a WebView URL for a plain GET of the whole file', async () => {
        expect(await packFileUrl('a.pmtiles')).toBe('https://localhost/_capacitor_file_/data/OfflinePacks/a.pmtiles');
    });
});

describe('reading a pack', () => {
    it('reads bytes at an offset natively instead of with a Range request', async () => {
        const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
        filesystem.readFile.mockImplementation(async ({ offset, length }: { offset: number; length: number }) => ({
            data: toBase64(bytes.slice(offset, offset + length)),
        }));
        const result = await new PackFileSource('a.pmtiles').getBytes(10, 5);
        expect(new Uint8Array(result.data)).toEqual(Uint8Array.from([10, 11, 12, 13, 14]));
        expect(filesystem.readFile).toHaveBeenCalledWith({ directory: 'EXTERNAL', path: 'OfflinePacks/a.pmtiles', offset: 10, length: 5 });
        expect(await readPackBytes('a.pmtiles', 0, 3)).toEqual(Uint8Array.from([0, 1, 2]));
    });

    it('stops when the request was aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(new PackFileSource('a.pmtiles').getBytes(0, 1, controller.signal)).rejects.toThrow();
        expect(filesystem.readFile).not.toHaveBeenCalled();
    });

    it('is keyed by file, so a pack that moves to a new file is read afresh', () => {
        expect(new PackFileSource('a.1.pmtiles').getKey()).toBe('pack:a.1.pmtiles');
        expect(new PackFileSource('a.2.pmtiles').getKey()).not.toBe(new PackFileSource('a.1.pmtiles').getKey());
    });

    it('is readable by the PMTiles library through the source', async () => {
        const { PMTiles } = await import('pmtiles');
        const archive = makePMTilesWithTiles([
            { z: 3, x: 7, y: 4, data: Uint8Array.from([1, 2, 3]) },
            { z: 0, x: 0, y: 0, data: Uint8Array.from([9]) },
        ]);
        filesystem.readFile.mockImplementation(async ({ offset, length }: { offset: number; length: number }) => ({
            data: toBase64(archive.slice(offset, offset + length)),
        }));
        const pm = new PMTiles(new PackFileSource('a.pmtiles'));
        const found = await pm.getZxy(3, 7, 4);
        expect(new Uint8Array(found!.data)).toEqual(Uint8Array.from([1, 2, 3]));
        expect(await pm.getZxy(3, 7, 5)).toBeUndefined();
    });
});

describe('hashing a pack', () => {
    it('hashes on the page when there is no worker, with one plain GET on Android and with ranges on iOS', async () => {
        const sha = await import('./sha256.ts');
        const stream = vi.spyOn(sha, 'sha256Stream').mockResolvedValue({ hex: 'stream', bytes: 5 });
        const ranged = vi.spyOn(sha, 'sha256Ranged').mockResolvedValue({ hex: 'ranged', bytes: 5 });
        expect(typeof Worker).toBe('undefined');
        expect(await hashPackFile('a.pmtiles', 5)).toBe('stream');
        expect(stream).toHaveBeenCalledTimes(1);
        state.platform = 'ios';
        expect(await hashPackFile('a.pmtiles', 5)).toBe('ranged');
        expect(ranged).toHaveBeenCalledWith('https://localhost/_capacitor_file_/data/OfflinePacks/a.pmtiles', 5, undefined);
        stream.mockRestore();
        ranged.mockRestore();
    });

    it('uses the worker when there is one, and the page when the worker cannot start', async () => {
        const sha = await import('./sha256.ts');
        const stream = vi.spyOn(sha, 'sha256Stream').mockResolvedValue({ hex: 'page', bytes: 5 });
        const seen: Array<unknown> = [];
        class Working {
            onmessage?: (event: { data: unknown }) => void;
            onerror?: () => void;
            postMessage(message: unknown) {
                seen.push(message);
                queueMicrotask(() => {
                    this.onmessage?.({ data: { type: 'progress', bytes: 2 } });
                    this.onmessage?.({ data: { type: 'done', hex: 'worker' } });
                });
            }
            terminate() {}
        }
        vi.stubGlobal('Worker', Working);
        const progress = vi.fn();
        expect(await hashPackFile('a.pmtiles', 5, progress)).toBe('worker');
        expect(progress).toHaveBeenCalledWith(2);
        expect(seen).toEqual([{ url: 'https://localhost/_capacitor_file_/data/OfflinePacks/a.pmtiles', size: 5, ranged: false }]);
        expect(stream).not.toHaveBeenCalled();

        class Broken {
            onerror?: () => void;
            postMessage() { queueMicrotask(() => this.onerror?.()); }
            terminate() {}
        }
        vi.stubGlobal('Worker', Broken);
        expect(await hashPackFile('a.pmtiles', 5)).toBe('page');
        vi.unstubAllGlobals();
        stream.mockRestore();
    });

    it('hashes on the page when the worker reports an error, since the page may read what the worker cannot', async () => {
        const sha = await import('./sha256.ts');
        const stream = vi.spyOn(sha, 'sha256Stream').mockResolvedValue({ hex: 'page', bytes: 5 });
        class CannotRead {
            onmessage?: (event: { data: unknown }) => void;
            onerror?: () => void;
            postMessage() { queueMicrotask(() => this.onmessage?.({ data: { type: 'error', message: 'Failed to fetch' } })); }
            terminate() {}
        }
        vi.stubGlobal('Worker', CannotRead);
        expect(await hashPackFile('a.pmtiles', 5)).toBe('page');
        expect(stream).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
        stream.mockRestore();
    });

    it('hashes on the page when the worker dies after it started, and reports the page\'s own failure', async () => {
        const sha = await import('./sha256.ts');
        const stream = vi.spyOn(sha, 'sha256Stream').mockRejectedValue(new Error('Stream read failed (404)'));
        class Dies {
            onmessage?: (event: { data: unknown }) => void;
            onerror?: () => void;
            postMessage() {
                queueMicrotask(() => {
                    this.onmessage?.({ data: { type: 'progress', bytes: 1 } });
                    this.onerror?.();
                });
            }
            terminate() {}
        }
        vi.stubGlobal('Worker', Dies);
        await expect(hashPackFile('a.pmtiles', 5)).rejects.toThrow('Stream read failed (404)');
        vi.unstubAllGlobals();
        stream.mockRestore();
    });
});
