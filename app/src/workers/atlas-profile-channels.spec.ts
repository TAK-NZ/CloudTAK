import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: () => undefined, stdurl: (url: string) => url }));
const updateAll = vi.hoisted(() => vi.fn(async () => []));
vi.mock('../base/group.ts', () => ({ default: { updateAll, list: vi.fn(async () => []) } }));
import AtlasProfile from './atlas-profile.ts';
describe('AtlasProfile: channel changes in low-data mode (TAK-NZ/CloudTAK#354)', () => {
    it('asks the stream to start again once the server has the new channels', async () => {
        const order: string[] = [];
        updateAll.mockImplementationOnce(async () => { order.push('saved'); return []; });
        const atlas = {
            postMessage: vi.fn(),
            conn: { resetStream: vi.fn(() => { order.push('reset'); }) },
            db: { get: vi.fn(async () => undefined) },
        };
        const profile = new AtlasProfile(atlas as never);
        vi.spyOn(profile, 'postChannelStatus').mockImplementation(async () => undefined);
        await profile.updateChannels([]);
        expect(order).toEqual(['saved', 'reset']);
    });
});
