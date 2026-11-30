import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { layersOrder } = vi.hoisted(() => ({ layersOrder: { ids: [] as string[] } }));

vi.mock('../std.ts', () => ({ server: {} }));
vi.mock('../stores/map.ts', () => ({
    useMapStore: () => ({
        reconcileOverlays: vi.fn(async () => {}),
        map: {
            getLayersOrder: () => layersOrder.ids,
            getLayer: (id: string) => layersOrder.ids.includes(id) ? { id } : undefined,
            moveLayer: (id: string, before?: string) => place(id, before),
        },
    }),
}));
vi.mock('../base/overlay-class.ts', () => ({ default: class {} }));
vi.mock('../base/overlay-sync.ts', () => ({ syncOverlays: vi.fn(), OVERLAY_LIST_CACHE_KEY: 'overlay' }));

import OverlayManager from '../base/overlay.ts';
import type Overlay from '../base/overlay-class.ts';

// Move a layer within the simulated map order the way MapLibre would
function place(layer: string, before?: string): void {
    const order = layersOrder.ids.filter((id) => id !== layer);
    const idx = before === undefined ? -1 : order.indexOf(before);
    if (idx === -1) order.push(layer);
    else order.splice(idx, 0, layer);
    layersOrder.ids = order;
}

type Stub = Overlay & { moveBefore: ReturnType<typeof vi.fn>; moveToBottom: ReturnType<typeof vi.fn> };

function stub(
    id: number,
    mode: string,
    pos: number,
    layers: Array<{ id: string; metadata?: Record<string, unknown> }>,
    opts: { visible?: boolean } = {},
): Stub {
    const onMap = () => layers.map((l) => l.id).filter((l) => layersOrder.ids.includes(l));
    return {
        id, mode, pos, mode_id: String(id),
        visible: opts.visible ?? true,
        _internal: mode === 'internal',
        styles: layers,
        layerIds: onMap,
        anchorLayerId: () => onMap()[0],
        moveBefore: vi.fn((other?: Overlay) => {
            for (const l of onMap()) place(l, other?.anchorLayerId());
        }),
        moveToBottom: vi.fn(() => {
            const own = new Set(layers.map((l) => l.id));
            const first = layersOrder.ids.find((l) => l !== 'background' && !own.has(l));
            for (const l of onMap()) place(l, first);
        }),
    } as unknown as Stub;
}

const PLACE = { 'cloudtak:place': 'ocean' };
const SLOT_ABOVE = { 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'above' };

describe('overlay slots', () => {
    let basemap: Stub;
    let seascape: Stub;
    let other: Stub;
    let features: Stub;

    beforeEach(() => {
        OverlayManager.clearLoaded();
        basemap = stub(10, 'basemap', -1, [{ id: 'land' }, { id: 'water', metadata: SLOT_ABOVE }, { id: 'roads' }, { id: 'labels' }]);
        seascape = stub(20, 'overlay', 5, [{ id: 'depth', metadata: PLACE }, { id: 'soundings' }]);
        other = stub(30, 'overlay', 6, [{ id: 'extra' }]);
        features = stub(-1, 'internal', 3, [{ id: 'features' }]);
        OverlayManager.appendLoaded(features, other, seascape, basemap);
    });

    it('stacks a slotted overlay straight above the basemap and pins it', () => {
        expect(OverlayManager.stack().map((o) => o.id)).toEqual([10, 20, 30, -1]);
        expect(OverlayManager.isPinned(seascape)).toBe(true);
        expect(OverlayManager.isPinned(other)).toBe(false);
    });

    it('draws the overlay inside the basemap, just above the tagged layer', () => {
        // A fresh load adds the overlay's layers on top
        layersOrder.ids = ['background', 'land', 'water', 'roads', 'labels', 'depth', 'soundings', 'extra', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra', 'features']);
    });

    it('leaves the map alone once the overlay is in place', () => {
        layersOrder.ids = ['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra', 'features']);
        for (const overlay of [basemap, seascape, other]) {
            expect(overlay.moveBefore).not.toHaveBeenCalled();
            expect(overlay.moveToBottom).not.toHaveBeenCalled();
        }
    });

    it('puts the overlay back after the basemap is moved to the bottom', () => {
        // A basemap that ended up above another overlay is moved below the first foreign layer, which
        // is one of the slotted layers - that carries the rest of the basemap under them
        layersOrder.ids = ['background', 'extra', 'land', 'depth', 'soundings', 'water', 'roads', 'labels', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra', 'features']);
    });

    it('does not let the slotted layers break the packing of the other overlays', () => {
        const extra2 = stub(31, 'overlay', 7, [{ id: 'extra2' }]);
        OverlayManager.appendLoaded(extra2);
        layersOrder.ids = ['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra2', 'extra', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'land', 'water', 'depth', 'soundings', 'roads', 'labels', 'extra', 'extra2', 'features']);
    });

    it('keeps two overlays in the same slot together, in stack order', () => {
        const bathy = stub(21, 'overlay', 4, [{ id: 'bathy', metadata: PLACE }]);
        OverlayManager.appendLoaded(bathy);
        layersOrder.ids = ['background', 'land', 'water', 'roads', 'labels', 'depth', 'soundings', 'bathy', 'extra', 'features'];
        OverlayManager.applyOrder();
        // bathy has the lower pos, so it is drawn first
        expect(layersOrder.ids).toEqual(['background', 'land', 'water', 'bathy', 'depth', 'soundings', 'roads', 'labels', 'extra', 'features']);
    });

    it('puts a below slot directly under the tagged layer', () => {
        OverlayManager.clearLoaded();
        const linz = stub(10, 'basemap', -1, [
            { id: 'sand', metadata: { 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'below' } },
            { id: 'land' },
            { id: 'labels' },
        ]);
        OverlayManager.appendLoaded(linz, seascape, features);
        layersOrder.ids = ['background', 'sand', 'land', 'labels', 'depth', 'soundings', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'depth', 'soundings', 'sand', 'land', 'labels', 'features']);
    });

    it('falls back to the normal place above the basemap when it has no matching slot', () => {
        OverlayManager.clearLoaded();
        const plain = stub(10, 'basemap', -1, [{ id: 'land' }, { id: 'roads' }]);
        OverlayManager.appendLoaded(plain, seascape, other, features);
        expect(OverlayManager.slotAnchorFor(seascape)).toBeNull();
        layersOrder.ids = ['background', 'land', 'roads', 'extra', 'depth', 'soundings', 'features'];
        OverlayManager.applyOrder();
        expect(layersOrder.ids).toEqual(['background', 'land', 'roads', 'depth', 'soundings', 'extra', 'features']);
    });

    it('ignores the slot of a basemap that is not visible', () => {
        basemap.visible = false;
        expect(OverlayManager.slotAnchorFor(seascape)).toBeNull();
    });

    it('does not slot an ordinary overlay', () => {
        expect(OverlayManager.slotAnchorFor(other)).toBeNull();
    });

    it('reports where a slotted overlay is drawn', () => {
        layersOrder.ids = ['background', 'land', 'water', 'roads', 'labels', 'depth', 'soundings'];
        expect(OverlayManager.slotAnchorFor(seascape)).toEqual({ layerId: 'water', position: 'above' });
    });
});
