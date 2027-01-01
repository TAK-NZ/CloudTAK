import { beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.hoisted(() => vi.fn());
const mapStore = vi.hoisted(() => ({
    map: {},
    history: { open: vi.fn() },
    worker: { db: { breadcrumb: { remove: vi.fn() } } }
}));
const zoomToTrail = vi.hoisted(() => vi.fn());

vi.mock('../router.ts', () => ({ default: { push } }));
vi.mock('../stores/map.ts', () => ({ useMapStore: () => mapStore }));
vi.mock('../base/trail.ts', () => ({ zoomToTrail }));

import { trailActions, withPluginActions } from './radial-fork.ts';
import { radialItems, radialPlaceItems } from '../stores/modules/radial.ts';
import type { FeatureAction, FeatureSubject } from '../stores/modules/feature-actions.ts';
import type COT from '../base/cot.ts';

const action = (key: string): FeatureAction => ({ key, label: key, icon: {}, onClick: () => undefined });
const keys = (actions: FeatureAction[]) => actions.map((a) => a.key);

const cot: FeatureSubject = { kind: 'cot', cot: { id: 'a', properties: { callsign: 'A' } } as unknown as COT, editable: true };
const point: FeatureSubject = { kind: 'point', coordinates: [174, -41] };

beforeEach(() => {
    vi.clearAllMocks();
    radialItems.items.value = [];
    radialPlaceItems.items.value = [];
});

describe('withPluginActions', () => {
    it('puts the items of plugins for a marker in front of Details and calls them with the marker', async () => {
        const onClick = vi.fn();
        radialItems.add({ key: 'wasp', label: 'WASP', icon: '<path />', onClick });
        radialItems.add({ key: 'other', label: 'Other', icon: '<path />', match: () => false, onClick });

        const actions = withPluginActions([action('edit'), action('view')], cot);
        expect(keys(actions)).toEqual(['edit', 'plugin:wasp', 'view']);

        await actions[1].onClick?.();
        expect(onClick).toHaveBeenCalledWith({ id: 'a', properties: { callsign: 'A' } });
    });

    it('puts the place items of plugins after New and calls them with the place', async () => {
        const onClick = vi.fn();
        radialPlaceItems.add({ key: 'new-wasp', label: 'New WASP', icon: '<path />', onClick });

        const actions = withPluginActions([action('new'), action('paste'), action('info')], point);
        expect(keys(actions)).toEqual(['new', 'plugin:new-wasp', 'paste', 'info']);

        await actions[1].onClick?.();
        expect(onClick).toHaveBeenCalledWith({ lngLat: [174, -41] });
    });

    it('logs an item which throws', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        radialItems.add({ key: 'bad', label: 'Bad', icon: '<path />', onClick: () => { throw new Error('no'); } });

        await withPluginActions([], cot)[0].onClick?.();

        expect(error).toHaveBeenCalledWith('Radial item \'bad\' failed', expect.any(Error));
        error.mockRestore();
    });

    it('leaves an overlay feature alone', () => {
        radialItems.add({ key: 'wasp', label: 'WASP', icon: '<path />', onClick: vi.fn() });
        expect(keys(withPluginActions([action('view')], { kind: 'feature', feature: {} as never }))).toEqual(['view']);
    });
});

describe('trailActions', () => {
    it('opens, frames, lists and clears the trail of a CoT', async () => {
        const actions = trailActions({ properties: { id: 'a b' } });
        expect(keys(actions)).toEqual(['view', 'zoom', 'history', 'clear']);

        for (const item of actions) await item.onClick?.();

        expect(push).toHaveBeenCalledWith('/cot/a%20b');
        expect(push).toHaveBeenCalledWith({ path: '/menu/history', query: { uid: 'a b' } });
        expect(zoomToTrail).toHaveBeenCalledWith(mapStore.map, 'a b');
        expect(mapStore.worker.db.breadcrumb.remove).toHaveBeenCalledWith('a b');
    });

    it('offers the point which was clicked', async () => {
        const actions = trailActions({ properties: { id: 'a', historyId: 7 } });
        expect(keys(actions)).toEqual(['view', 'point', 'zoom', 'history', 'clear']);

        await actions[1].onClick?.();
        expect(mapStore.history.open).toHaveBeenCalledWith('7');
    });
});
