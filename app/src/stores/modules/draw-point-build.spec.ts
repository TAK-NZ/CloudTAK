import { describe, it, expect, vi } from 'vitest';

vi.mock('../../router.ts', () => ({ default: { push: vi.fn() } }));
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: vi.fn(async () => ({ value: null })) } }));
vi.mock('../../std.ts', () => ({ std: vi.fn(), stdurl: vi.fn(), server: {} }));
vi.mock('../../base/icon.ts', () => ({ default: { leaf: vi.fn(), parse: vi.fn() } }));
vi.mock('../../base/overlay.ts', () => ({ default: {} }));
vi.mock('../../base/filter.ts', () => ({ default: {}, EDIT_HIDE_PREFIX: 'edit-hide-' }));

import router from '../../router.ts';
import DrawTool from './draw.ts';

type Applier = (this: unknown, feat: unknown) => Promise<boolean>;
const apply = DrawTool.prototype['applyPointBuild' as keyof DrawTool] as unknown as Applier;
/** The draw tool as far as the method needs it: the plugin's callback and the profile that says who is placing */
const self = (point: { build?: unknown } = {}) => ({
    point,
    mapStore: { worker: { profile: { creator: async () => ({ uid: 'ANDROID-me', callsign: 'TEAM-A.User', type: 'a-f-G-E-V-C', time: 'now' }) } } },
});
const point = () => ({ type: 'Feature', id: 'a', properties: { callsign: 'New Feature' }, geometry: { type: 'Point', coordinates: [174.7, -41.3, 12] } });

describe('DrawTool.applyPointBuild', () => {
    it('leaves the marker alone when no plugin is building it', async () => {
        const feat = point();
        expect(await apply.call(self(), feat)).toBe(true);
        expect(feat.properties).toEqual({ callsign: 'New Feature' });
    });

    it('hands over where it was dropped and merges what comes back', async () => {
        // The properties are the marker's own, which the result is merged into, so read them when called
        let seen: { position: unknown; callsign: unknown; creator: unknown } | undefined;
        const build = vi.fn((placed: { position: unknown; properties: Record<string, unknown>; creator: unknown }) => {
            seen = { position: placed.position, callsign: placed.properties.callsign, creator: placed.creator };
            return { properties: { callsign: 'NDS.X.001', extensions: { wasp: {} } }, mission: 'guid-1' };
        });
        const feat = point() as ReturnType<typeof point> & { origin?: unknown };
        expect(await apply.call(self({ build }), feat)).toBe(true);
        expect(seen).toEqual({ position: [174.7, -41.3], callsign: 'New Feature', creator: { uid: 'ANDROID-me', callsign: 'TEAM-A.User', type: 'a-f-G-E-V-C' } });
        expect(feat.properties).toMatchObject({ callsign: 'NDS.X.001', extensions: { wasp: {} } });
        expect(feat.origin).toEqual({ mode: 'Mission', mode_id: 'guid-1' });
    });

    it('drops the point when the plugin throws', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const build = vi.fn(() => { throw new Error('no data sync'); });
        expect(await apply.call(self({ build }), point())).toBe(false);
        warn.mockRestore();
    });
});

type Placer = (this: unknown, position: [number, number], opts?: { icon?: string, build?: unknown }) => Promise<void>;
const placeAt = DrawTool.prototype['placePointAt' as keyof DrawTool] as unknown as Placer;
/** The draw tool as far as placing at a position needs it */
const placing = (apply: (feat: { properties: Record<string, unknown> }) => Promise<boolean>) => {
    const add = vi.fn(async () => undefined);
    const refresh = vi.fn(async () => undefined);
    return {
        add,
        refresh,
        self: {
            point: { type: 'u-d-p', icon: 'stale', build: 'stale' as unknown },
            mapStore: { defaultPointType: 'u-d-p', worker: { db: { add } }, refresh },
            applyPointIcon: vi.fn(),
            applyPointBuild: vi.fn(async function (this: { point: { build: unknown } }, feat: { properties: Record<string, unknown> }) { return apply(feat); }),
        },
    };
};
describe('DrawTool.placePointAt', () => {
    it('saves a point at the place, after the plugin has completed it', async () => {
        const { self, add, refresh } = placing(async (feat) => { feat.properties.callsign = 'NDS.X.001'; return true; });
        await placeAt.call(self, [174.7, -41.3], { icon: 's:i', build: () => undefined });
        expect(add).toHaveBeenCalledTimes(1);
        const [saved, opts] = add.mock.calls[0] as unknown as [{ geometry: unknown; properties: Record<string, unknown> }, unknown];
        expect(saved.geometry).toEqual({ type: 'Point', coordinates: [174.7, -41.3] });
        expect(saved.properties).toMatchObject({ callsign: 'NDS.X.001', center: [174.7, -41.3], archived: true });
        expect(opts).toEqual({ authored: true, skipMissionLookup: true });
        expect(refresh).toHaveBeenCalled();
        expect(router.push).toHaveBeenCalledWith(`/cot/${saved.properties.id}`);
        // Nothing of the plugin is left for the next point
        expect(self.point.build).toBeUndefined();
        expect(self.point.icon).toBe('');
    });
    it('saves nothing when the plugin refuses', async () => {
        const { self, add } = placing(async () => false);
        await placeAt.call(self, [1, 2], { build: () => undefined });
        expect(add).not.toHaveBeenCalled();
        expect(self.point.build).toBeUndefined();
    });
});
