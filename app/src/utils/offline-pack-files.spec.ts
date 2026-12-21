import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makePMTilesWithTiles, toBase64 } from '../test/pmtiles-fixture.ts';

const state = vi.hoisted(() => ({ platform: 'android' }));
const filesystem = vi.hoisted(() => ({
    readFile: vi.fn(),
    stat: vi.fn(),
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
    packDestination,
    packFileSize,
    packFileUrl,
    packId,
    packSlots,
    deletePackFile,
    hashPackFile,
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

    it('keeps packs in the files directory on Android and in Documents on iOS', async () => {
        filesystem.stat.mockResolvedValue({ size: 1 });
        await packFileSize('pack-1-a');
        expect(filesystem.stat).toHaveBeenLastCalledWith({ directory: 'EXTERNAL', path: 'OfflinePacks/pack-1-a.pmtiles' });
        state.platform = 'ios';
        await packFileSize('pack-1-a');
        expect(filesystem.stat).toHaveBeenLastCalledWith({ directory: 'DOCUMENTS', path: 'OfflinePacks/pack-1-a.pmtiles' });
    });

    it('hashes with one plain GET on Android and with ranges on iOS', async () => {
        const sha = await import('./sha256.ts');
        const stream = vi.spyOn(sha, 'sha256Stream').mockResolvedValue({ hex: 'stream', bytes: 5 });
        const ranged = vi.spyOn(sha, 'sha256Ranged').mockResolvedValue({ hex: 'ranged', bytes: 5 });
        expect(await hashPackFile('pack-1-a', 5)).toBe('stream');
        expect(stream).toHaveBeenCalledTimes(1);
        state.platform = 'ios';
        expect(await hashPackFile('pack-1-a', 5)).toBe('ranged');
        expect(ranged).toHaveBeenCalledWith('https://localhost/_capacitor_file_/data/OfflinePacks/pack-1-a.pmtiles', 5, undefined);
        stream.mockRestore();
        ranged.mockRestore();
    });

    it('names a pack by basemap and tileset, in a place the downloader can write', () => {
        const id = packId(48, 'linz-vector-north');
        expect(id).toBe('pack-48-linz-vector-north');
        expect(id.startsWith(PACK_ID_PREFIX)).toBe(true);
        expect(packDestination(id)).toBe('OfflinePacks/pack-48-linz-vector-north.pmtiles');
    });

    it('gives a pack two places, so an update can be downloaded next to it', () => {
        expect(packSlots(48, 'linz-vector-north')).toEqual(['pack-48-linz-vector-north', 'pack-48-linz-vector-north.update']);
        expect(packDestination('pack-48-linz-vector-north.update')).toBe('OfflinePacks/pack-48-linz-vector-north.update.pmtiles');
    });

    it('reports the size on disk, or nothing when the file is gone', async () => {
        filesystem.stat.mockResolvedValueOnce({ size: 1234 });
        expect(await packFileSize('pack-1-a')).toBe(1234);
        expect(filesystem.stat).toHaveBeenCalledWith({ directory: 'EXTERNAL', path: 'OfflinePacks/pack-1-a.pmtiles' });
        filesystem.stat.mockRejectedValueOnce(new Error('File does not exist'));
        expect(await packFileSize('pack-1-a')).toBeUndefined();
    });

    it('ignores a missing file when deleting', async () => {
        filesystem.deleteFile.mockRejectedValueOnce(new Error('File does not exist'));
        await expect(deletePackFile('pack-1-a')).resolves.toBeUndefined();
    });

    it('gives a WebView URL for a plain GET of the whole file', async () => {
        expect(await packFileUrl('pack-1-a')).toBe('https://localhost/_capacitor_file_/data/OfflinePacks/pack-1-a.pmtiles');
    });
});

describe('PackFileSource', () => {
    it('reads bytes at an offset natively instead of with a Range request', async () => {
        const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
        filesystem.readFile.mockImplementation(async ({ offset, length }: { offset: number; length: number }) => ({
            data: toBase64(bytes.slice(offset, offset + length)),
        }));
        const result = await new PackFileSource('pack-1-a').getBytes(10, 5);
        expect(new Uint8Array(result.data)).toEqual(Uint8Array.from([10, 11, 12, 13, 14]));
        expect(filesystem.readFile).toHaveBeenCalledWith({
            directory: 'EXTERNAL',
            path: 'OfflinePacks/pack-1-a.pmtiles',
            offset: 10,
            length: 5,
        });
    });

    it('stops when the request was aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(new PackFileSource('pack-1-a').getBytes(0, 1, controller.signal)).rejects.toThrow();
        expect(filesystem.readFile).not.toHaveBeenCalled();
    });

    it('is keyed by pack', () => {
        expect(new PackFileSource('pack-1-a').getKey()).toBe('pack:pack-1-a');
    });
});

describe('pmtiles fixture', () => {
    it('is readable by the PMTiles library through the source', async () => {
        const { PMTiles } = await import('pmtiles');
        const archive = makePMTilesWithTiles([
            { z: 3, x: 7, y: 4, data: Uint8Array.from([1, 2, 3]) },
            { z: 0, x: 0, y: 0, data: Uint8Array.from([9]) },
        ]);
        filesystem.readFile.mockImplementation(async ({ offset, length }: { offset: number; length: number }) => ({
            data: toBase64(archive.slice(offset, offset + length)),
        }));
        const pm = new PMTiles(new PackFileSource('pack-1-a'));
        const found = await pm.getZxy(3, 7, 4);
        expect(new Uint8Array(found!.data)).toEqual(Uint8Array.from([1, 2, 3]));
        expect(await pm.getZxy(3, 7, 5)).toBeUndefined();
    });
});
