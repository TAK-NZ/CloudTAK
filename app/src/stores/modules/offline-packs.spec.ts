import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makePMTilesWithTiles, toBase64 } from '../../test/pmtiles-fixture.ts';
import type { DBOfflinePack } from '../../database.ts';

const ARCHIVE = makePMTilesWithTiles([{ z: 0, x: 0, y: 0, data: Uint8Array.from([1, 2, 3]) }], { tileType: 1, minzoom: 0, maxzoom: 15 });

const state = vi.hoisted(() => ({
    platform: 'android',
    /** Files on the device by path: what the filesystem plugin sees */
    files: new Map<string, { size: number; mtime: number }>(),
    /** What the downloader plugin remembers, by download id. Missing means it has forgotten, as after a restart */
    plugin: new Map<string, unknown>(),
    listeners: new Map<string, (event: Record<string, unknown>) => void>(),
    hash: 'abc123',
    hashCalls: 0,
    /** Set to hold a hash back until released */
    hold: undefined as Promise<void> | undefined,
    /** What a hash does unless a test says otherwise */
    defaultHash: undefined as unknown,
}));
const downloader = vi.hoisted(() => ({
    download: vi.fn(async () => ({})),
    stop: vi.fn(async () => undefined),
    checkStatus: vi.fn(async ({ id }: { id: string }) => {
        if (!state.plugin.has(id)) throw new Error('Download not found');
        return state.plugin.get(id);
    }),
    addListener: vi.fn(async (name: string, fn: (event: Record<string, unknown>) => void) => {
        state.listeners.set(name, fn);
        return { remove: async () => undefined };
    }),
}));

vi.mock('maplibre-gl', () => ({ addProtocol: vi.fn() }));
vi.mock('@capacitor/core', () => ({
    Capacitor: { getPlatform: () => state.platform, convertFileSrc: (uri: string) => uri }
}));
vi.mock('@capacitor/app', () => ({
    App: {
        addListener: vi.fn(async (name: string, fn: (event: Record<string, unknown>) => void) => {
            state.listeners.set(name, fn);
            return { remove: async () => undefined };
        })
    }
}));
vi.mock('@capgo/capacitor-downloader', () => ({ CapacitorDownloader: downloader }));
vi.mock('@capacitor/filesystem', () => ({
    Directory: { Documents: 'DOCUMENTS', External: 'EXTERNAL' },
    Filesystem: {
        stat: vi.fn(async ({ path }: { path: string }) => {
            const file = state.files.get(path);
            if (!file) throw new Error('File does not exist');
            return { uri: `file:///data/${path}`, type: 'file', ...file };
        }),
        deleteFile: vi.fn(async ({ path }: { path: string }) => { state.files.delete(path); }),
        getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///data/${path}` })),
        readdir: vi.fn(async () => ({
            files: [...state.files.entries()].map(([path, file]) => ({ name: path.split('/').pop(), type: 'file', uri: path, ...file })),
        })),
        readFile: vi.fn(async ({ offset, length }: { offset: number; length: number }) => ({
            data: toBase64(ARCHIVE.slice(offset, offset + length)),
        })),
    }
}));
vi.mock('../../utils/sha256.ts', () => {
    const run = async (_url: string, ...rest: Array<unknown>) => {
        const onProgress = rest.find((arg) => typeof arg === 'function') as ((bytes: number) => void) | undefined;
        state.hashCalls++;
        onProgress?.(50);
        await state.hold;
        return { hex: state.hash, bytes: ARCHIVE.length };
    };
    state.defaultHash = run;
    return { sha256Ranged: vi.fn(run), sha256Stream: vi.fn(run) };
});
vi.mock('../../std.ts', () => ({
    stdurl: (path: string) => new URL(path, 'https://api.example.com'),
    getRuntimeToken: async () => 'secret-token',
}));

const PACK = {
    tileset: 'linz-vector-north',
    label: 'North Island',
    group: 'Islands',
    size: ARCHIVE.length,
    sha256: 'abc123',
    source_date: '2026-11-01',
    tile_type: 'mvt',
    bounds: [172.5, -41.8, 178.9, -34.2],
    minzoom: 0,
    maxzoom: 15,
    layers: ['water'],
} as never;
const OTHER = { ...PACK as object, tileset: 'linz-vector-south', label: 'South Island' } as never;
const BASEMAP = { id: 48, name: 'LINZ Topographic' };
const ID = 'pack-t-linz-vector-north';
const QUIET = 60_000;

type Loaded = Awaited<ReturnType<typeof load>>;
const stops: Array<() => void> = [];

async function load() {
    vi.resetModules();
    const store = await import('./offline-packs.ts');
    const registry = await import('./basemap-packs.ts');
    const { db } = await import('../../database.ts');
    const files = await import('../../utils/offline-pack-files.ts');
    stops.push(store.initOfflinePacks());
    await vi.waitFor(() => expect(state.listeners.has('downloadCompleted')).toBe(true));
    return { store, registry, db, files };
}

const pathOf = (file: string) => `OfflinePacks/${file}`;
/** Put a file on the device, last changed `ago` ms ago */
function put(file: string, size: number, ago = QUIET) {
    state.files.set(pathOf(file), { size, mtime: Date.now() - ago });
}
async function rowOf({ db }: Loaded, id = ID) {
    const row = await db.offline_pack.get(id);
    if (!row) throw new Error(`No row ${id}`);
    return row;
}
function emit(name: string, event: Record<string, unknown>) {
    state.listeners.get(name)?.(event);
}

// A check writes its result to the database before it has finished acting on it, so a test that goes on to look at
// anything else waits for the last thing the check does

/** A check which passed ends by listing the pack */
async function listed({ registry }: Loaded, id = ID) {
    await vi.waitFor(() => expect(registry.packsOf(48).map((pack) => pack.id)).toContain(id));
}

/** A check which could not settle the file ends by saying so on the pack */
async function noted({ store }: Loaded, text: string) {
    await vi.waitFor(() => expect(store.packDownloads.get(ID)?.note).toContain(text));
}

// The store's poll does not run here: each test asks for the looks it wants. A store left over from an earlier test
// can start its poll after that test ended, and would then go on checking the packs of the tests which follow
vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval);

beforeEach(async () => {
    const sha = await import('../../utils/sha256.ts');
    vi.mocked(sha.sha256Stream).mockReset().mockImplementation(state.defaultHash as never);
    vi.mocked(sha.sha256Ranged).mockReset().mockImplementation(state.defaultHash as never);
    await Dexie.delete('CloudTAK');
    vi.useRealTimers();
    state.platform = 'android';
    state.files.clear();
    state.plugin.clear();
    state.listeners.clear();
    state.hash = 'abc123';
    state.hashCalls = 0;
    state.hold = undefined;
    vi.clearAllMocks();
});

afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    vi.useRealTimers();
});

describe('starting a download', () => {
    it('refuses where packs are not supported', async () => {
        state.platform = 'web';
        vi.resetModules();
        const store = await import('./offline-packs.ts');
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('not available');
        expect(downloader.download).not.toHaveBeenCalled();
    });

    it('hands the download to the system with the token in the URL, Wi-Fi only, and a file and id of its own', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const call = (downloader.download.mock.calls[0] as unknown as [Record<string, unknown>])[0];
        const row = await rowOf(loaded);
        expect(call).toMatchObject({ id: row.download, destination: pathOf(row.file!), network: 'wifi-only' });
        expect(row.file).toMatch(new RegExp(`^${ID}\\.[a-z0-9]+\\.pmtiles$`));
        expect(row.download).toMatch(new RegExp(`^${ID}~[a-z0-9]+$`));
        expect(row).toMatchObject({ state: 'pending', wifiOnly: true, attempts: 0 });
        expect(call).not.toHaveProperty('headers');
        const url = new URL(String(call.url));
        expect(url.pathname).toBe('/api/basemap/48/offline/pack/linz-vector-north/download');
        expect(url.searchParams.get('token')).toBe('secret-token');
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading' });
    });

    it('allows cellular when the person chose so', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: false });
        expect((downloader.download.mock.calls[0] as unknown as [Record<string, unknown>])[0].network).toBe('cellular');
    });

    it('does not start a second download of the same pack', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledTimes(1);
    });

    it('forgets the pack when the system refuses the download', async () => {
        downloader.download.mockRejectedValueOnce(new Error('No space'));
        const { store, db } = await load();
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('No space');
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'No space' });
    });

    it('starts a pack taken from reactive component state, which the database cannot store as it is', async () => {
        const { reactive } = await import('vue');
        const loaded = await load();
        const fromScreen = reactive({ ...(PACK as object), bounds: [172.5, -41.8, 178.9, -34.2], layers: ['water', 'road'] }) as never;
        await loaded.store.installOfflinePack(BASEMAP, fromScreen, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledTimes(1);
        const stored = await rowOf(loaded);
        expect(stored.bounds).toEqual([172.5, -41.8, 178.9, -34.2]);
        expect(stored.layers).toEqual(['water', 'road']);
    });

    it('shows the reason on the pack when it cannot be recorded', async () => {
        const { store, db } = await load();
        const put = vi.spyOn(db.offline_pack, 'put').mockRejectedValueOnce(new Error('Quota exceeded'));
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('Quota exceeded');
        expect(store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'Could not start the download: Quota exceeded' });
        expect(downloader.download).not.toHaveBeenCalled();
        put.mockRestore();
    });
});

describe('a download the system reports finished', () => {
    async function started() {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        return { ...loaded, row: await rowOf(loaded) };
    }

    it('makes the pack usable once its size, structure and checksum are right', async () => {
        const loaded = await started();
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await listed(loaded);
        expect((await rowOf(loaded)).state).toBe('complete');
        expect((await rowOf(loaded)).installed).toBeGreaterThan(0);
        expect(loaded.store.packDownloads.has(ID)).toBe(false);
        expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
    });

    it('downloads again, into a new file, when the checksum differs, and deletes the bad one', async () => {
        const loaded = await started();
        state.hash = 'deadbeef';
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).attempts).toBe(1));
        const again = await rowOf(loaded);
        expect(again.file).not.toBe(loaded.row.file);
        expect(again.download).not.toBe(loaded.row.download);
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(false);
        expect(downloader.download).toHaveBeenCalledTimes(2);
        expect(downloader.download).toHaveBeenLastCalledWith(expect.objectContaining({ id: again.download, destination: pathOf(again.file!) }));
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading' });
        expect(loaded.store.packDownloads.get(ID)?.note).toContain('does not match its checksum');
    });

    it('does not download a second copy behind the person\'s back while Data saver is on', async () => {
        const loaded = await started();
        const { setLowDataState } = await import('../../utils/low-data-state.ts');
        setLowDataState(true);
        state.hash = 'deadbeef';
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('failed'));
        expect(loaded.store.packDownloads.get(ID)?.message).toContain('does not match its checksum');
        expect(loaded.store.packDownloads.get(ID)?.message).toContain('Data saver is on');
        expect(downloader.download).toHaveBeenCalledTimes(1);
        expect(state.files.size).toBe(0);
        setLowDataState(false);
    });
    it('gives up with the reason when the second file fails too, and leaves nothing behind', async () => {
        const loaded = await started();
        state.hash = 'deadbeef';
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).attempts).toBe(1));
        const again = await rowOf(loaded);
        put(again.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: again.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('failed'));
        expect(loaded.store.packDownloads.get(ID)?.message).toContain('does not match its checksum');
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(state.files.size).toBe(0);
    });

    it('keeps what the catalog said about the basemaps while a file was being checked, when it then downloads again', async () => {
        const loaded = await started();
        let release!: () => void;
        state.hold = new Promise<void>((resolve) => { release = resolve; });
        state.hash = 'deadbeef';
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('verifying'));
        await loaded.store.syncPackBasemaps([
            { id: 50, name: 'LINZ Topolite', packs: [{ tileset: 'linz-vector-north' }] },
        ]);
        release();
        await vi.waitFor(async () => expect((await rowOf(loaded)).attempts).toBe(1));
        expect(await rowOf(loaded)).toMatchObject({ basemap: 50, basemaps: [50], basemap_name: 'LINZ Topolite' });
        expect(downloader.download).toHaveBeenLastCalledWith(expect.objectContaining({ url: expect.stringContaining('/api/basemap/50/') }));
    });
    it('downloads again when the file is not the size the server gave', async () => {
        const loaded = await started();
        put(loaded.row.file!, ARCHIVE.length - 5);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).attempts).toBe(1));
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(false);
    });

    it('refuses a file that is not the kind of pack the server described, before hashing it', async () => {
        const loaded = await started();
        const odd = await loaded.db.offline_pack.get(ID);
        await loaded.db.offline_pack.update(ID, { tile_type: 'png', attempts: 1, size: odd!.size });
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('failed'));
        expect(loaded.store.packDownloads.get(ID)?.message).toContain('mvt tiles, not png');
        expect(state.hashCalls).toBe(0);
    });

    it('reports a failed download and removes what it left', async () => {
        const loaded = await started();
        put(loaded.row.file!, 10, 0);
        emit('downloadFailed', { id: loaded.row.download, error: 'HTTP 403' });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.message).toBe('HTTP 403'));
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(state.files.size).toBe(0);
    });

    it('ignores downloader events of other files and of downloads it does not know', async () => {
        const loaded = await started();
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: '1db1f443-23e2-44b1-b879-fab2db95ce66' });
        emit('downloadCompleted', { id: `${ID}~zzzz` });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(state.hashCalls).toBe(0);
    });

    it('checks the file in ranges on iOS and puts it in Documents', async () => {
        state.platform = 'ios';
        const loaded = await started();
        put(loaded.row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: loaded.row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        const sha = await import('../../utils/sha256.ts');
        expect(sha.sha256Ranged).toHaveBeenCalled();
        expect(sha.sha256Stream).not.toHaveBeenCalled();
    });
});

describe('after the app restarted and the downloader forgot the download', () => {
    async function pending(over: Partial<DBOfflinePack> = {}) {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        // What a restart does: the page and the plugin start afresh, the system carries on
        loaded.store.packDownloads.clear();
        state.plugin.clear();
        downloader.stop.mockClear();
        if (Object.keys(over).length) await loaded.db.offline_pack.update(ID, over);
        return { ...loaded, row };
    }

    it('keeps a download that is still being written, shows how far it got, and deletes nothing', async () => {
        const loaded = await pending();
        put(loaded.row.file!, Math.floor(ARCHIVE.length / 2), 1000);
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading', waiting: false });
        expect(loaded.store.packDownloads.get(ID)!.progress).toBeCloseTo(0.5, 1);
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(true);
        expect(downloader.stop).not.toHaveBeenCalled();
    });

    it('keeps a download that has not written anything yet, for example one waiting for Wi-Fi', async () => {
        const loaded = await pending();
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading', progress: 0 });
        expect((await rowOf(loaded)).state).toBe('pending');
    });

    it('does not take a file of the full size for finished while it is still being written', async () => {
        const loaded = await pending();
        put(loaded.row.file!, ARCHIVE.length, 1000);
        await loaded.store.reconcileOfflinePacks();
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(state.hashCalls).toBe(0);
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(loaded.store.packDownloads.get(ID)!.progress).toBeLessThan(1);
    });

    it('checks and finishes a file of the full size that has stopped changing', async () => {
        const loaded = await pending();
        put(loaded.row.file!, ARCHIVE.length);
        await loaded.store.reconcileOfflinePacks();
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        await vi.waitFor(() => expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]));
    });

    it('does not delete or fail a file that does not match yet, when the system never said it was done', async () => {
        const loaded = await pending();
        state.hash = 'not-yet';
        put(loaded.row.file!, ARCHIVE.length);
        await loaded.store.reconcileOfflinePacks();
        await noted(loaded, 'again');
        expect((await rowOf(loaded)).checks).toBe(1);
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(true);
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading' });
        expect(downloader.download).toHaveBeenCalledTimes(1);
    });

    it('keeps a file that cannot be read to be checked, tries again a few times, and in the end says why', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const loaded = await pending();
        const sha = await import('../../utils/sha256.ts');
        vi.mocked(sha.sha256Stream).mockRejectedValue(new Error('Stream read failed (500)'));
        put(loaded.row.file!, ARCHIVE.length);
        await loaded.store.reconcileOfflinePacks();
        await noted(loaded, 'could not be read to be checked');
        expect((await rowOf(loaded)).checks).toBe(1);
        for (let n = 2; n <= 4; n++) {
            // Not again at once
            await loaded.store.reconcileOfflinePacks();
            expect((await rowOf(loaded)).checks).toBe(n - 1);
            vi.setSystemTime(Date.now() + 61_000);
            // Asked again until it takes: a pack whose last check is still finishing is passed over
            await vi.waitFor(async () => {
                await loaded.store.reconcileOfflinePacks();
                expect((await rowOf(loaded)).checks).toBe(n);
            });
        }
        await noted(loaded, 'Cancel and try again');
        expect(loaded.store.packDownloads.get(ID)?.note).toContain('Stream read failed (500)');
        // Enough: no more checks of a file that cannot be read, and nothing deleted
        const calls = vi.mocked(sha.sha256Stream).mock.calls.length;
        vi.setSystemTime(Date.now() + 10 * 60_000);
        await loaded.store.reconcileOfflinePacks();
        expect(vi.mocked(sha.sha256Stream).mock.calls.length).toBe(calls);
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(true);
    });

    it('does not check a finished download again every few seconds', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        state.hash = 'not-yet';
        put(row.file!, ARCHIVE.length);
        state.plugin.set(row.download!, { status: 8, bytesDownloaded: row.size, bytesTotal: row.size });
        await loaded.store.reconcileOfflinePacks();
        await vi.waitFor(() => expect(state.hashCalls).toBe(1));
        for (let i = 0; i < 5; i++) {
            vi.setSystemTime(Date.now() + 2000);
            await loaded.store.reconcileOfflinePacks();
        }
        expect(state.hashCalls).toBe(1);
    });

    it('checks again later, and finishes once the file is right', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const loaded = await pending();
        state.hash = 'not-yet';
        put(loaded.row.file!, ARCHIVE.length);
        await loaded.store.reconcileOfflinePacks();
        await noted(loaded, 'Checking the file again');
        expect((await rowOf(loaded)).checks).toBe(1);
        // Too soon: no second hash of a gigabyte
        await loaded.store.reconcileOfflinePacks();
        expect(state.hashCalls).toBe(1);
        state.hash = 'abc123';
        vi.setSystemTime(Date.now() + 61_000);
        await loaded.store.reconcileOfflinePacks();
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        expect(state.hashCalls).toBe(2);
    });

    it('says the download may have stopped when nothing has moved for a while, and still deletes nothing', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const loaded = await pending();
        put(loaded.row.file!, 1000, 0);
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)?.note).toBeUndefined();
        vi.setSystemTime(Date.now() + 4 * 60_000);
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)?.note).toContain('may have stopped');
        expect((await rowOf(loaded)).state).toBe('pending');
        expect(state.files.has(pathOf(loaded.row.file!))).toBe(true);
    });

    it('gives up on a download after a day, with nothing written', async () => {
        const loaded = await pending({ started: Date.now() - 25 * 60 * 60 * 1000 });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'The download did not finish.' });
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
    });

    it('does not let the next try write into the file the lost one may still be filling', async () => {
        const loaded = await pending();
        const lost = loaded.row.file!;
        put(lost, 1000, 0);
        await loaded.store.removeOfflinePack(ID);
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const next = await rowOf(loaded);
        expect(next.file).not.toBe(lost);
        expect(next.download).not.toBe(loaded.row.download);
        const second = (downloader.download.mock.calls[1] as unknown as [Record<string, unknown>])[0];
        expect(second.destination).toBe(pathOf(next.file!));
    });
});

describe('a download the system still knows', () => {
    it('shows its progress and speed, and a pause as waiting', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        const total = row.size;
        state.plugin.set(row.download!, { status: 2, bytesDownloaded: total * 0.1, bytesTotal: total });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading', waiting: false });
        vi.setSystemTime(Date.now() + 10_000);
        state.plugin.set(row.download!, { status: 2, bytesDownloaded: total * 0.1 + 10_000_000, bytesTotal: total });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)!.speed).toBeCloseTo(1_000_000, -4);
        state.plugin.set(row.download!, { status: 4, bytesDownloaded: total * 0.2, bytesTotal: total });
        vi.setSystemTime(Date.now() + 1000);
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ waiting: true, speed: undefined });
    });

    it('shows an iOS download the system has paused as waiting', async () => {
        state.platform = 'ios';
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        state.plugin.set(row.download!, { state: 'PAUSED', progress: 0.3 });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'downloading', waiting: true });
        expect(loaded.store.packDownloads.get(ID)!.progress).toBeCloseTo(0.3);
    });

    it('fails a download the system says failed, and removes what it left', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        put(row.file!, 10);
        state.plugin.set(row.download!, { status: 16, bytesDownloaded: 10, bytesTotal: row.size });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'The download failed.' });
        expect(state.files.size).toBe(0);
    });

    it('treats a download the system reports successful as finished', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        put(row.file!, ARCHIVE.length, 0);
        state.plugin.set(row.download!, { status: 8, bytesDownloaded: row.size, bytesTotal: row.size });
        await loaded.store.reconcileOfflinePacks();
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
    });
});

describe('while one pack is being checked', () => {
    it('lets another pack start, and keeps the other packs moving', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        let release!: () => void;
        state.hold = new Promise<void>((resolve) => { release = resolve; });
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('verifying'));

        await loaded.store.installOfflinePack(BASEMAP, OTHER, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledTimes(2);
        const otherId = 'pack-t-linz-vector-south';
        const other = await rowOf(loaded, otherId);
        state.plugin.set(other.download!, { status: 2, bytesDownloaded: other.size * 0.4, bytesTotal: other.size });
        await loaded.store.reconcileOfflinePacks();
        expect(loaded.store.packDownloads.get(otherId)!.progress).toBeCloseTo(0.4);
        expect(loaded.store.packDownloads.get(ID)?.state).toBe('verifying');

        release();
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
    });

    it('does not bring a pack back when it is cancelled while its file is being checked', async () => {
        const sha = await import('../../utils/sha256.ts');
        let report!: (bytes: number) => void;
        vi.mocked(sha.sha256Stream).mockImplementationOnce((async (_url: string, onProgress?: (bytes: number) => void) => {
            report = (bytes) => onProgress?.(bytes);
            await state.hold;
            return { hex: state.hash, bytes: ARCHIVE.length };
        }) as never);
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        let release!: () => void;
        state.hold = new Promise<void>((resolve) => { release = resolve; });
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('verifying'));

        await loaded.store.removeOfflinePack(ID);
        expect(loaded.store.packDownloads.has(ID)).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 300));
        report(1000);
        await new Promise((resolve) => setTimeout(resolve, 50));
        // While the check still runs, the cancelled pack must not reappear
        expect(loaded.store.packDownloads.has(ID)).toBe(false);
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(loaded.store.packDownloads.has(ID)).toBe(false);
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(loaded.registry.packsOf(48)).toEqual([]);
    });

    it('shows its progress a few times a second, not once for every chunk of the file', async () => {
        const sha = await import('../../utils/sha256.ts');
        vi.mocked(sha.sha256Stream).mockImplementationOnce((async (_url: string, onProgress?: (bytes: number) => void) => {
            for (let i = 1; i <= 5000; i++) onProgress?.(i);
            return { hex: state.hash, bytes: ARCHIVE.length };
        }) as never);
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        const set = vi.spyOn(loaded.store.packDownloads, 'set');
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        expect(set.mock.calls.length).toBeLessThan(20);
    });
});

describe('settling what the app finds when it starts', () => {
    it('removes files that no pack refers to, but not new ones or those in use', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        put(row.file!, 100, 0);
        put('pack-48-gone.old.pmtiles', 100, 20 * 60_000);
        put('pack-48-gone.new.pmtiles', 100, 1000);
        await loaded.store.reconcileOfflinePacks();
        expect([...state.files.keys()].sort()).toEqual([pathOf(row.file!), pathOf('pack-48-gone.new.pmtiles')].sort());
    });

    it('drops a finished pack whose file was deleted from outside the app', async () => {
        const loaded = await load();
        await loaded.db.offline_pack.put({
            id: ID, basemap: 48, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
            size: 100, sha256: null, source_date: null, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
            layers: [], state: 'complete', started: 1, installed: 1,
        });
        await loaded.registry.reloadPackRegistry();
        expect(loaded.registry.packsOf(48)).toHaveLength(1);
        await loaded.store.reconcileOfflinePacks();
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(loaded.registry.packsOf(48)).toEqual([]);
    });

    it('keeps a finished pack recorded before attempts had files of their own, which is in <id>.pmtiles', async () => {
        const loaded = await load();
        put(`${ID}.pmtiles`, 100);
        await loaded.db.offline_pack.put({
            id: ID, basemap: 48, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
            size: 100, sha256: null, source_date: null, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
            layers: [], state: 'complete', started: 1, installed: 1,
        });
        await loaded.store.reconcileOfflinePacks();
        expect((await rowOf(loaded)).state).toBe('complete');
        expect(state.files.has(pathOf(`${ID}.pmtiles`))).toBe(true);
    });
});

describe('packs shared between basemaps', () => {
    const SECOND = { id: 50, name: 'LINZ Topolite' };
    async function downloaded(opts: { basemaps?: Array<number> } = {}) {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true, ...opts });
        const row = await rowOf(loaded);
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await listed(loaded);
        downloader.download.mockClear();
        return { ...loaded, first: await rowOf(loaded) };
    }
    it('records the type of the basemap the pack was downloaded for', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack({ ...BASEMAP, type: 'raster-dem' }, PACK, { wifiOnly: true });
        expect(await rowOf(loaded)).toMatchObject({ basemap: 48, basemap_type: 'raster-dem' });
    });
    it('names the pack by its tileset and records every basemap it serves', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true, basemaps: [50, 48] });
        expect(await rowOf(loaded)).toMatchObject({ id: 'pack-t-linz-vector-north', basemap: 48, basemaps: [48, 50] });
    });
    it('does not download the file again for another basemap that lists the same tileset', async () => {
        const loaded = await downloaded({ basemaps: [48, 50] });
        await loaded.store.installOfflinePack(SECOND, PACK, { wifiOnly: true, basemaps: [48, 50] });
        expect(downloader.download).not.toHaveBeenCalled();
        expect(loaded.registry.packsOf(50).map((pack) => pack.id)).toEqual([ID]);
        expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
    });
    it('serves a basemap an admin attached to the tileset afterwards, when the catalog says so', async () => {
        const loaded = await downloaded();
        expect(loaded.registry.packsOf(50)).toEqual([]);
        await loaded.store.syncPackBasemaps([
            { id: 48, packs: [{ tileset: 'linz-vector-north' }] },
            { id: 50, packs: [{ tileset: 'linz-vector-north' }, { tileset: 'linz-vector-south' }] },
        ]);
        expect((await rowOf(loaded)).basemaps).toEqual([48, 50]);
        expect(loaded.registry.packsOf(50).map((pack) => pack.id)).toEqual([ID]);
    });
    it('keeps what a pack serves when the catalog no longer lists its tileset', async () => {
        const loaded = await downloaded({ basemaps: [48, 50] });
        await loaded.store.syncPackBasemaps([{ id: 48, packs: [{ tileset: 'linz-vector-south' }] }]);
        expect((await rowOf(loaded)).basemaps).toEqual([48, 50]);
    });
    it('stops serving a basemap that no longer lists the tileset', async () => {
        const loaded = await downloaded({ basemaps: [48, 50] });
        await loaded.store.syncPackBasemaps([
            { id: 48, packs: [{ tileset: 'linz-vector-north' }] },
            { id: 50, packs: [{ tileset: 'linz-vector-south' }] },
        ]);
        expect((await rowOf(loaded)).basemaps).toEqual([48]);
        expect(loaded.registry.packsOf(50)).toEqual([]);
    });
    it('moves a pack to a basemap that still lists the tileset when the one it was downloaded through no longer does', async () => {
        const loaded = await downloaded({ basemaps: [48, 50] });
        await loaded.store.syncPackBasemaps([
            { id: 48, name: 'LINZ Topographic', packs: [{ tileset: 'linz-vector-south' }] },
            { id: 50, name: 'LINZ Topolite', packs: [{ tileset: 'linz-vector-north' }] },
        ]);
        expect(await rowOf(loaded)).toMatchObject({ basemaps: [50], basemap: 50, basemap_name: 'LINZ Topolite' });
        // A retry or update asks the server through the basemap that lists it
        const row = await rowOf(loaded);
        await loaded.db.offline_pack.update(ID, { state: 'pending' });
        emit('downloadFailed', { id: row.download, error: 'x' });
        await vi.waitFor(async () => expect(await loaded.db.offline_pack.get(ID)).toBeUndefined());
    });
    it('compares an update with the newest of the packs saved before sharing, not the first it finds', async () => {
        const loaded = await load();
        for (const [id, basemap, date] of [['pack-48-linz-vector-north', 48, '2026-11-01'], ['pack-50-linz-vector-north', 50, '2026-12-01']] as const) {
            put(`${id}.pmtiles`, ARCHIVE.length);
            await loaded.db.offline_pack.put({
                id, basemap, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
                size: ARCHIVE.length, sha256: null, source_date: date, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
                layers: [], state: 'complete', started: 1, installed: 1,
            });
        }
        // The catalog has the December data: the newest copy on the device is that, so there is nothing newer to download
        await loaded.store.installOfflinePack(BASEMAP, { ...PACK as object, source_date: '2026-12-01' } as never, { wifiOnly: true });
        expect(downloader.download).not.toHaveBeenCalled();
    });
    it('keeps a copy with newer source data than the pack that was just verified, and still finishes', async () => {
        const loaded = await load();
        const newer = 'pack-50-linz-vector-north';
        put(`${newer}.pmtiles`, ARCHIVE.length);
        await loaded.db.offline_pack.put({
            id: newer, basemap: 50, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
            size: ARCHIVE.length, sha256: null, source_date: '2027-01-01', tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
            layers: [], state: 'complete', started: 1, installed: 1,
        });
        // A pack that is not on the device yet, as a catalog with older data than the copy above would offer it
        await loaded.store.installOfflinePack(BASEMAP, { ...PACK as object, source_date: '2027-02-01' } as never, { wifiOnly: true });
        const row = await rowOf(loaded);
        await loaded.db.offline_pack.update(ID, { source_date: '2026-11-01' });
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        expect(await loaded.db.offline_pack.get(newer)).toBeDefined();
        expect(state.files.has(pathOf(`${newer}.pmtiles`))).toBe(true);
    });
    it('replaces a pack saved under the id it had before sharing, which keeps working until then', async () => {
        const loaded = await load();
        const oldId = 'pack-48-linz-vector-north';
        put(`${oldId}.pmtiles`, ARCHIVE.length);
        await loaded.db.offline_pack.put({
            id: oldId, basemap: 48, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
            size: ARCHIVE.length, sha256: null, source_date: '2026-11-01', tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
            layers: [], state: 'complete', started: 1, installed: 1,
        });
        await loaded.registry.reloadPackRegistry();
        expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([oldId]);
        // The same source data: nothing to download, and no second copy
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        expect(downloader.download).not.toHaveBeenCalled();
        // Newer source data: the new file arrives under the new id, and the old row goes once it is verified
        await loaded.store.installOfflinePack(BASEMAP, { ...PACK as object, source_date: '2026-12-01' } as never, { wifiOnly: true });
        const update = await rowOf(loaded, ID);
        put(update.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: update.download });
        await vi.waitFor(() => expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]));
        expect((await rowOf(loaded, ID)).state).toBe('complete');
        expect(await loaded.db.offline_pack.get(oldId)).toBeUndefined();
    });
});
describe('removeOfflinePack', () => {
    it('stops the download, deletes the file and the record', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        put(row.file!, 40, 0);
        await loaded.store.removeOfflinePack(ID);
        expect(downloader.stop).toHaveBeenCalledWith({ id: row.download });
        expect(state.files.size).toBe(0);
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(loaded.store.packDownloads.has(ID)).toBe(false);
    });
});

describe('updating a pack', () => {
    const NEWER = { ...PACK as object, source_date: '2026-12-01' } as never;
    const UPDATE_ID = 'pack-u-linz-vector-north';

    async function installed() {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await listed(loaded);
        downloader.download.mockClear();
        return { ...loaded, first: await rowOf(loaded) };
    }

    it('does not download a pack again when the source data is not newer', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        expect(downloader.download).not.toHaveBeenCalled();
    });

    it('downloads newer source data next to the pack in use', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        const update = await rowOf(loaded, UPDATE_ID);
        expect(update.file).not.toBe(loaded.first.file);
        expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ id: update.download, destination: pathOf(update.file!) }));
        expect((await rowOf(loaded)).state).toBe('complete');
        expect(update.state).toBe('pending');
    });

    it('removes the old pack and its file once the update is verified', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        const update = await rowOf(loaded, UPDATE_ID);
        put(update.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: update.download });
        await vi.waitFor(() => expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([UPDATE_ID]));
        expect((await rowOf(loaded, UPDATE_ID)).state).toBe('complete');
        expect(await loaded.db.offline_pack.get(ID)).toBeUndefined();
        expect(state.files.has(pathOf(loaded.first.file!))).toBe(false);
        expect(state.files.has(pathOf(update.file!))).toBe(true);
    });

    it('keeps the pack in use when the update fails its check, even after the one fresh try', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        await loaded.db.offline_pack.update(UPDATE_ID, { attempts: 1 });
        const update = await rowOf(loaded, UPDATE_ID);
        put(update.file!, ARCHIVE.length - 9);
        emit('downloadCompleted', { id: update.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(UPDATE_ID)?.state).toBe('failed'));
        expect((await rowOf(loaded)).state).toBe('complete');
        expect(state.files.has(pathOf(loaded.first.file!))).toBe(true);
        expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
    });

    it('keeps the pack in use when the update is cancelled while its file is being checked', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        const update = await rowOf(loaded, UPDATE_ID);
        let release!: () => void;
        state.hold = new Promise<void>((resolve) => { release = resolve; });
        put(update.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: update.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(UPDATE_ID)?.state).toBe('verifying'));
        await loaded.store.removeOfflinePack(UPDATE_ID);
        release();
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect((await rowOf(loaded)).state).toBe('complete');
        expect(state.files.has(pathOf(loaded.first.file!))).toBe(true);
        expect(await loaded.db.offline_pack.get(UPDATE_ID)).toBeUndefined();
        expect(loaded.registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
    });

    it('keeps the pack in use when the update is cancelled', async () => {
        const loaded = await installed();
        await loaded.store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        await loaded.store.removeOfflinePack(UPDATE_ID);
        expect((await rowOf(loaded)).state).toBe('complete');
        expect(await loaded.db.offline_pack.get(UPDATE_ID)).toBeUndefined();
    });
});

describe('wiping the device', () => {
    it('stops downloads and deletes every pack and every file in the packs folder', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const done = await rowOf(loaded);
        put(done.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: done.download });
        await vi.waitFor(async () => expect((await rowOf(loaded)).state).toBe('complete'));
        await loaded.store.installOfflinePack(BASEMAP, OTHER, { wifiOnly: true });
        const pending = (await loaded.db.offline_pack.toArray()).find((row) => row.state === 'pending')!;
        put(pending.file!, 10);
        // Left behind by an earlier try, and too new for the orphan clean-up to take
        put('pack-t-gone.abc.pmtiles', 10, 0);
        downloader.stop.mockClear();

        await loaded.store.clearOfflinePacks();

        expect(downloader.stop).toHaveBeenCalledWith({ id: pending.download });
        expect(state.files.size).toBe(0);
        expect(await loaded.db.offline_pack.count()).toBe(0);
        expect(loaded.store.packDownloads.size).toBe(0);
        expect(loaded.registry.packsOf(48)).toEqual([]);
    });

    it('does not bring back a pack that was being checked', async () => {
        const loaded = await load();
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const row = await rowOf(loaded);
        let release!: () => void;
        state.hold = new Promise<void>((resolve) => { release = resolve; });
        put(row.file!, ARCHIVE.length);
        emit('downloadCompleted', { id: row.download });
        await vi.waitFor(() => expect(loaded.store.packDownloads.get(ID)?.state).toBe('verifying'));

        await loaded.store.clearOfflinePacks();
        release();
        await new Promise((resolve) => setTimeout(resolve, 80));

        expect(await loaded.db.offline_pack.count()).toBe(0);
        expect(state.files.size).toBe(0);
    });
});

describe('initOfflinePacks', () => {
    it('does nothing where packs are not supported', async () => {
        state.platform = 'web';
        vi.resetModules();
        const store = await import('./offline-packs.ts');
        store.initOfflinePacks()();
        expect(downloader.addListener).not.toHaveBeenCalled();
    });
});
