import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
    platform: 'android',
    files: new Map<string, number>(),
    listeners: new Map<string, (event: Record<string, unknown>) => void>(),
    hash: 'abc123',
}));
const downloader = vi.hoisted(() => ({
    download: vi.fn(async () => ({})),
    stop: vi.fn(async () => undefined),
    checkStatus: vi.fn(async () => { throw new Error('Task not found'); }),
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
            const size = state.files.get(path);
            if (size === undefined) throw new Error('File does not exist');
            return { uri: `file:///data/${path}`, size };
        }),
        deleteFile: vi.fn(async ({ path }: { path: string }) => { state.files.delete(path); }),
        getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///data/${path}` })),
    }
}));
vi.mock('../../utils/sha256.ts', () => ({
    sha256Ranged: vi.fn(async (_url: string, _size: number, onProgress?: (bytes: number) => void) => {
        onProgress?.(50);
        return { hex: state.hash, bytes: 100 };
    }),
    sha256Stream: vi.fn(async (_url: string, onProgress?: (bytes: number) => void) => {
        onProgress?.(50);
        return { hex: state.hash, bytes: 100 };
    }),
}));
vi.mock('../../std.ts', () => ({
    stdurl: (path: string) => new URL(path, 'https://api.example.com'),
    getRuntimeToken: async () => 'secret-token',
}));

const PACK = {
    tileset: 'linz-vector-north',
    label: 'North Island',
    group: 'Islands',
    size: 100,
    sha256: 'abc123',
    source_date: '2026-11-01',
    tile_type: 'mvt',
    bounds: [172.5, -41.8, 178.9, -34.2],
    minzoom: 0,
    maxzoom: 15,
    layers: ['water'],
} as never;
const BASEMAP = { id: 48, name: 'LINZ Topographic' };
const ID = 'pack-48-linz-vector-north';
const PATH = `OfflinePacks/${ID}.pmtiles`;

async function load() {
    vi.resetModules();
    const store = await import('./offline-packs.ts');
    const registry = await import('./basemap-packs.ts');
    const { db } = await import('../../database.ts');
    return { store, registry, db };
}

beforeEach(async () => {
    await Dexie.delete('CloudTAK');
    vi.useRealTimers();
    state.platform = 'android';
    state.files.clear();
    state.listeners.clear();
    state.hash = 'abc123';
    vi.clearAllMocks();
});

describe('installOfflinePack', () => {
    it('refuses where packs are not supported', async () => {
        state.platform = 'web';
        const { store } = await load();
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('not available');
        expect(downloader.download).not.toHaveBeenCalled();
    });

    it('hands the download to the system with the token in the URL and Wi-Fi only', async () => {
        const { store, db } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        const call = (downloader.download.mock.calls[0] as unknown as [Record<string, unknown>])[0];
        expect(call).toMatchObject({ id: ID, destination: PATH, network: 'wifi-only' });
        expect(call).not.toHaveProperty('headers');
        const url = new URL(String(call.url));
        expect(url.pathname).toBe('/api/basemap/48/offline/pack/linz-vector-north/download');
        expect(url.searchParams.get('token')).toBe('secret-token');
        expect((await db.offline_pack.get(ID))?.state).toBe('pending');
        expect(store.packDownloads.get(ID)).toMatchObject({ state: 'downloading' });
        await store.removeOfflinePack(ID);
    });

    it('starts a pack taken from reactive component state, which the database cannot store as it is', async () => {
        const { reactive } = await import('vue');
        const { store, db } = await load();
        // The screen hands over what it reads from its reactive list: Vue proxies, nested arrays included
        const fromScreen = reactive({ ...(PACK as object), bounds: [172.5, -41.8, 178.9, -34.2], layers: ['water', 'road'] }) as never;
        await store.installOfflinePack(BASEMAP, fromScreen, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledTimes(1);
        const stored = await db.offline_pack.get(ID);
        expect(stored?.bounds).toEqual([172.5, -41.8, 178.9, -34.2]);
        expect(stored?.layers).toEqual(['water', 'road']);
        await store.removeOfflinePack(ID);
    });

    it('allows cellular when the user chose so', async () => {
        const { store } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: false });
        expect((downloader.download.mock.calls[0] as unknown as [Record<string, unknown>])[0].network).toBe('cellular');
        await store.removeOfflinePack(ID);
    });

    it('does not start a second download of the same pack', async () => {
        const { store } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledTimes(1);
        await store.removeOfflinePack(ID);
    });

    it('forgets the pack when the system refuses the download', async () => {
        downloader.download.mockRejectedValueOnce(new Error('No space'));
        const { store, db } = await load();
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('No space');
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'No space' });
    });
});

describe('finishing a download', () => {
    async function started() {
        const loaded = await load();
        const stop = loaded.store.initOfflinePacks();
        await vi.waitFor(() => expect(state.listeners.has('downloadCompleted')).toBe(true));
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        return { ...loaded, stop };
    }

    it('makes the pack usable once the size and checksum match', async () => {
        const { store, registry, db, stop } = await started();
        state.files.set(PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: ID });
        await vi.waitFor(async () => expect((await db.offline_pack.get(ID))?.state).toBe('complete'));
        expect((await db.offline_pack.get(ID))?.installed).toBeGreaterThan(0);
        expect(store.packDownloads.has(ID)).toBe(false);
        expect(registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
        stop();
    });

    it('throws the file away when it is not the size the server gave', async () => {
        const { store, registry, db, stop } = await started();
        state.files.set(PATH, 60);
        state.listeners.get('downloadCompleted')?.({ id: ID });
        await vi.waitFor(() => expect(store.packDownloads.get(ID)?.state).toBe('failed'));
        expect(store.packDownloads.get(ID)?.message).toContain('60 bytes instead of 100');
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(state.files.has(PATH)).toBe(false);
        expect(registry.packsOf(48)).toEqual([]);
        stop();
    });

    it('throws the file away when the checksum differs', async () => {
        const { store, db, stop } = await started();
        state.hash = 'deadbeef';
        state.files.set(PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: ID });
        await vi.waitFor(() => expect(store.packDownloads.get(ID)?.state).toBe('failed'));
        expect(store.packDownloads.get(ID)?.message).toContain('checksum');
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        stop();
    });

    it('reports a failed download and removes what it left', async () => {
        const { store, db, stop } = await started();
        state.files.set(PATH, 10);
        state.listeners.get('downloadFailed')?.({ id: ID, error: 'HTTP 403' });
        await vi.waitFor(() => expect(store.packDownloads.get(ID)?.message).toBe('HTTP 403'));
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(state.files.has(PATH)).toBe(false);
        stop();
    });

    it('checks the file in ranges on iOS and puts it in Documents', async () => {
        state.platform = 'ios';
        const { store, db, stop } = await started();
        const call = (downloader.download.mock.calls[0] as unknown as [Record<string, unknown>])[0];
        expect(call).toMatchObject({ id: ID, destination: PATH, network: 'wifi-only' });
        state.files.set(PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: ID });
        await vi.waitFor(async () => expect((await db.offline_pack.get(ID))?.state).toBe('complete'));
        const sha = await import('../../utils/sha256.ts');
        expect(sha.sha256Ranged).toHaveBeenCalled();
        expect(sha.sha256Stream).not.toHaveBeenCalled();
        expect(store.packDownloads.has(ID)).toBe(false);
        stop();
    });

    it('ignores downloader events of other files', async () => {
        const { db, stop } = await started();
        state.files.set(PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: '1db1f443-23e2-44b1-b879-fab2db95ce66' });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((await db.offline_pack.get(ID))?.state).toBe('pending');
        stop();
    });
});

describe('reconcileOfflinePacks', () => {
    it('finishes a download that completed while the app was closed', async () => {
        const { store, db } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        store.packDownloads.clear();
        state.files.set(PATH, 100);
        await store.reconcileOfflinePacks();
        expect((await db.offline_pack.get(ID))?.state).toBe('complete');
    });

    it('shows an iOS download the system has paused as waiting', async () => {
        state.platform = 'ios';
        const { store } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        store.packDownloads.clear();
        downloader.checkStatus.mockResolvedValueOnce({ state: 'PAUSED', progress: 0.3 } as never);
        await store.reconcileOfflinePacks();
        expect(store.packDownloads.get(ID)).toEqual({ state: 'downloading', progress: 0.3, waiting: true });
        await store.removeOfflinePack(ID);
    });

    it('shows a download that is still running, and one waiting for Wi-Fi', async () => {
        const { store } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        store.packDownloads.clear();
        downloader.checkStatus.mockResolvedValueOnce({ status: 2, bytesDownloaded: 25, bytesTotal: 100 } as never);
        await store.reconcileOfflinePacks();
        expect(store.packDownloads.get(ID)).toEqual({ state: 'downloading', progress: 0.25, waiting: false });
        downloader.checkStatus.mockResolvedValueOnce({ status: 4, bytesDownloaded: 25, bytesTotal: 100 } as never);
        await store.reconcileOfflinePacks();
        expect(store.packDownloads.get(ID)).toMatchObject({ waiting: true });
        await store.removeOfflinePack(ID);
    });

    it('gives up on a download the system no longer knows and that left no complete file', async () => {
        const { store, db } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        store.packDownloads.clear();
        await store.reconcileOfflinePacks();
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(store.packDownloads.get(ID)?.state).toBe('failed');
    });

    it('drops a finished pack whose file was deleted from outside the app', async () => {
        const { store, registry, db } = await load();
        await db.offline_pack.put({
            id: ID, basemap: 48, basemap_name: 'LINZ', tileset: 'linz-vector-north', label: 'North', group: 'Islands',
            size: 100, sha256: null, source_date: null, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5,
            layers: [], state: 'complete', started: 1, installed: 1,
        });
        await registry.reloadPackRegistry();
        expect(registry.packsOf(48)).toHaveLength(1);
        await store.reconcileOfflinePacks();
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(registry.packsOf(48)).toEqual([]);
    });
});

describe('removeOfflinePack', () => {
    it('stops the download, deletes the file and the record', async () => {
        const { store, db } = await load();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        state.files.set(PATH, 40);
        await store.removeOfflinePack(ID);
        expect(downloader.stop).toHaveBeenCalledWith({ id: ID });
        expect(state.files.has(PATH)).toBe(false);
        expect(await db.offline_pack.get(ID)).toBeUndefined();
        expect(store.packDownloads.has(ID)).toBe(false);
    });
});

describe('updating a pack', () => {
    const NEWER = { ...PACK as object, source_date: '2026-12-01', sha256: 'abc123' } as never;
    const UPDATE_ID = `${ID}.update`;
    const UPDATE_PATH = `OfflinePacks/${UPDATE_ID}.pmtiles`;

    async function installed() {
        const loaded = await load();
        const stop = loaded.store.initOfflinePacks();
        await vi.waitFor(() => expect(state.listeners.has('downloadCompleted')).toBe(true));
        await loaded.store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        state.files.set(PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: ID });
        await vi.waitFor(async () => expect((await loaded.db.offline_pack.get(ID))?.state).toBe('complete'));
        downloader.download.mockClear();
        return { ...loaded, stop };
    }

    it('does not download a pack again when the source data is not newer', async () => {
        const { store, stop } = await installed();
        await store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true });
        expect(downloader.download).not.toHaveBeenCalled();
        stop();
    });

    it('downloads newer source data next to the pack in use', async () => {
        const { store, db, stop } = await installed();
        await store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ id: UPDATE_ID, destination: UPDATE_PATH }));
        expect((await db.offline_pack.get(ID))?.state).toBe('complete');
        expect((await db.offline_pack.get(UPDATE_ID))?.state).toBe('pending');
        stop();
    });

    it('removes the old pack once the update is verified, and the next update goes back to the first place', async () => {
        const { store, registry, db, stop } = await installed();
        await store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        state.files.set(UPDATE_PATH, 100);
        state.listeners.get('downloadCompleted')?.({ id: UPDATE_ID });
        await vi.waitFor(async () => expect((await db.offline_pack.get(UPDATE_ID))?.state).toBe('complete'));
        await vi.waitFor(async () => expect(await db.offline_pack.get(ID)).toBeUndefined());
        expect(state.files.has(PATH)).toBe(false);
        expect(state.files.has(UPDATE_PATH)).toBe(true);
        expect(registry.packsOf(48).map((pack) => pack.id)).toEqual([UPDATE_ID]);
        downloader.download.mockClear();
        await store.installOfflinePack(BASEMAP, { ...NEWER as object, source_date: '2027-01-01' } as never, { wifiOnly: true });
        expect(downloader.download).toHaveBeenCalledWith(expect.objectContaining({ id: ID }));
        stop();
    });

    it('keeps the pack in use when the update fails its check', async () => {
        const { store, registry, db, stop } = await installed();
        await store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        state.files.set(UPDATE_PATH, 60);
        state.listeners.get('downloadCompleted')?.({ id: UPDATE_ID });
        await vi.waitFor(() => expect(store.packDownloads.get(UPDATE_ID)?.state).toBe('failed'));
        expect((await db.offline_pack.get(ID))?.state).toBe('complete');
        expect(state.files.has(PATH)).toBe(true);
        expect(registry.packsOf(48).map((pack) => pack.id)).toEqual([ID]);
        stop();
    });

    it('keeps the pack in use when the update is cancelled', async () => {
        const { store, db, stop } = await installed();
        await store.installOfflinePack(BASEMAP, NEWER, { wifiOnly: true });
        await store.removeOfflinePack(UPDATE_ID);
        expect((await db.offline_pack.get(ID))?.state).toBe('complete');
        expect(await db.offline_pack.get(UPDATE_ID)).toBeUndefined();
        stop();
    });
});

describe('initOfflinePacks', () => {
    it('does nothing where packs are not supported', async () => {
        state.platform = 'web';
        const { store } = await load();
        store.initOfflinePacks()();
        expect(downloader.addListener).not.toHaveBeenCalled();
    });
});

describe('a pack that cannot be recorded', () => {
    it('shows the reason on the pack instead of failing silently', async () => {
        const { store, db } = await load();
        const put = vi.spyOn(db.offline_pack, 'put').mockRejectedValueOnce(new Error('Quota exceeded'));
        await expect(store.installOfflinePack(BASEMAP, PACK, { wifiOnly: true })).rejects.toThrow('Quota exceeded');
        expect(store.packDownloads.get(ID)).toMatchObject({ state: 'failed', message: 'Could not start the download: Quota exceeded' });
        expect(downloader.download).not.toHaveBeenCalled();
        put.mockRestore();
    });
});
