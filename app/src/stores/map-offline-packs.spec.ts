import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const network = vi.hoisted(() => ({ listener: undefined as undefined | ((status: Record<string, unknown>) => void) }));
vi.mock('@capawesome/capacitor-network', () => ({
    Network: {
        getStatus: vi.fn(async () => ({ connectionType: 'WIFI' })),
        addListener: vi.fn(async (_name: string, fn: (status: Record<string, unknown>) => void) => {
            network.listener = fn;
            return { remove: () => undefined };
        }),
    },
}));

import { useMapStore } from './map.ts';
import { setOfflineOnlyMode } from './modules/offline-only.ts';

describe('map store: watching the offline packs', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        setOfflineOnlyMode('mobile');
        network.listener = undefined;
    });

    it('does not fail when the link or the setting changes before the map exists', async () => {
        const store = useMapStore();
        const stop = store.watchOfflinePacks();
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        const errors: Array<unknown> = [];
        const onError = (event: ErrorEvent) => errors.push(event.error);
        const onRejection = (event: PromiseRejectionEvent) => errors.push(event.reason);
        window.addEventListener('error', onError);
        window.addEventListener('unhandledrejection', onRejection);
        expect(() => {
            window.dispatchEvent(new Event('offline'));
            window.dispatchEvent(new Event('online'));
            // The link turns metered, so Offline maps only turns on by itself and asks the basemap again
            network.listener!({ connectionType: 'CELLULAR' });
            setOfflineOnlyMode('always');
        }).not.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 20));
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onRejection);
        expect(errors).toEqual([]);
        stop();
    });

    it('asks the basemap sources again, with the map there, when Offline maps only turns on, and only for a basemap that has packs', async () => {
        const store = useMapStore();
        const setUrl = vi.fn();
        (store as unknown as { _map: unknown })._map = { getSource: vi.fn(() => ({ setUrl })) };
        const { default: OverlayManager } = await import('../base/overlay.ts');
        OverlayManager.loaded.splice(0, OverlayManager.loaded.length,
            { id: 1, url: '/api/basemap/48/tiles' } as never,
            { id: 2, url: '/api/basemap/7/tiles' } as never,
        );
        const { db } = await import('../database.ts');
        await db.offline_pack.put({
            id: 'pack-48-a', basemap: 48, basemap_name: 'LINZ', tileset: 'a', label: 'A', group: 'Islands', size: 100, sha256: null,
            source_date: null, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 5, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const packs = await import('./modules/basemap-packs.ts');
        await packs.reloadPackRegistry();
        setOfflineOnlyMode('off');
        const stop = store.watchOfflinePacks();
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        setUrl.mockClear();
        setOfflineOnlyMode('always');
        await vi.waitFor(() => expect(setUrl).toHaveBeenCalledTimes(1));
        expect(setUrl).toHaveBeenCalledWith('cloudtak-tilejson://1');
        stop();
        OverlayManager.loaded.splice(0, OverlayManager.loaded.length);
        await db.offline_pack.clear();
    });
});
