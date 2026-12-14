import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
    worker: {
        db: {
            addAll: vi.fn(),
            remove: vi.fn(),
        },
        profile: { creator: vi.fn(), loadChannels: vi.fn() },
    },
    refresh: vi.fn(),
    workerStarted: true,
    mission: undefined as { guid: string } | undefined,
    draw: { start: vi.fn(), stop: vi.fn(), placePointAt: vi.fn(), mode: 'static' },
}));

const feature = vi.hoisted(() => ({
    toArray: vi.fn(),
    filter: vi.fn(),
}));
const subscription = vi.hoisted(() => ({ toArray: vi.fn() }));
const icon = vi.hoisted(() => ({ where: vi.fn(), get: vi.fn() }));
const floatStore = vi.hoisted(() => ({ addAttachment: vi.fn() }));
const stdMock = vi.hoisted(() => ({ std: vi.fn(), token: vi.fn() }));

vi.mock('../stores/map.ts', () => ({ useMapStore: () => store }));
vi.mock('../stores/float.ts', () => ({ useFloatStore: () => floatStore }));
const groups = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../base/group.ts', () => ({ default: { list: groups.list } }));
vi.mock('../database.ts', () => ({ db: { feature, subscription, icon } }));
vi.mock('../std.ts', () => ({
    std: stdMock.std,
    getRuntimeToken: stdMock.token,
    stdurl: (path: string) => new URL(path, 'https://cloudtak.test'),
}));
vi.mock('maplibre-gl', () => ({}));
vi.mock('../utils/time-settings.ts', () => ({ formatWithSettings: (input: unknown, format: string) => `${format}:${String(input)}` }));
// A live query needs IndexedDB. Running the query once is enough to see what it holds
vi.mock('dexie', () => ({ liveQuery: (query: () => Promise<unknown>) => query() }));

import { PluginAPI } from '../../plugin.ts';
import { missionTabs } from '../stores/modules/mission-tabs.ts';
import type { InputFeature } from '../../plugin.ts';

function polygon(id: string): InputFeature {
    return {
        id,
        type: 'Feature',
        path: '/',
        properties: { id, type: 'u-d-f', callsign: id },
        geometry: { type: 'Polygon', coordinates: [[[175, -40], [175.1, -40], [175.1, -40.1], [175, -40]]] },
    } as unknown as InputFeature;
}

describe('PluginAPI feature write side', () => {
    let api: PluginAPI;

    beforeEach(() => {
        vi.clearAllMocks();
        store.worker.db.addAll.mockResolvedValue(undefined);
        store.worker.db.remove.mockResolvedValue(undefined);
        store.refresh.mockResolvedValue(undefined);
        api = new PluginAPI({} as never, {} as never, {} as never);
    });

    describe('add', () => {
        it('adds deep copies as authored features, then refreshes', async () => {
            const input = [polygon('a'), polygon('b')];
            await api.feature.add(input);

            expect(store.worker.db.addAll).toHaveBeenCalledTimes(1);
            const [added, opts] = store.worker.db.addAll.mock.calls[0];
            expect(opts).toEqual({ authored: true });
            expect(added).toEqual(input);
            expect(added[0]).not.toBe(input[0]);
            expect(store.refresh).toHaveBeenCalledTimes(1);
            expect(store.refresh.mock.invocationCallOrder[0]).toBeGreaterThan(store.worker.db.addAll.mock.invocationCallOrder[0]);
        });

        it('does not share state with the input', async () => {
            const input = [polygon('a')];
            await api.feature.add(input);
            const [added] = store.worker.db.addAll.mock.calls[0];

            input[0].properties.callsign = 'changed';
            (input[0].geometry as { coordinates: number[][][] }).coordinates[0][0][0] = 0;

            expect(added[0].properties.callsign).toBe('a');
            expect(added[0].geometry.coordinates[0][0][0]).toBe(175);
        });

        it('sets no origin without a mission', async () => {
            await api.feature.add([polygon('a')]);
            const [added] = store.worker.db.addAll.mock.calls[0];
            expect(added[0].origin).toBeUndefined();
        });

        it('files every copy in the Data Sync when a mission is given', async () => {
            const input = [polygon('a'), polygon('b')];
            await api.feature.add(input, { mission: 'guid-1' });

            const [added] = store.worker.db.addAll.mock.calls[0];
            for (const f of added) {
                expect(f.origin).toEqual({ mode: 'Mission', mode_id: 'guid-1' });
            }
            expect(input[0].origin).toBeUndefined();
        });

        it('rejects when the store rejects and does not refresh', async () => {
            store.worker.db.addAll.mockRejectedValue(new Error('not loaded'));
            await expect(api.feature.add([polygon('a')], { mission: 'guid-1' })).rejects.toThrow('not loaded');
            expect(store.refresh).not.toHaveBeenCalled();
        });
    });

    describe('remove', () => {
        it('removes every id and resolves', async () => {
            await expect(api.feature.remove(['a', 'b', 'c'])).resolves.toBeUndefined();
            expect(store.worker.db.remove.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
        });

        it('looks in the Data Syncs too when asked, as the radial menu does', async () => {
            await api.feature.remove(['a'], { mission: true });
            expect(store.worker.db.remove).toHaveBeenCalledWith('a', { mission: true });
            store.worker.db.remove.mockClear();
            await api.feature.remove(['b']);
            expect(store.worker.db.remove).toHaveBeenCalledWith('b');
        });

        it('tries every id and rejects with the first failure', async () => {
            store.worker.db.remove.mockImplementation(async (id: string) => {
                if (id === 'b') throw new Error('first');
                if (id === 'c') throw new Error('second');
            });

            await expect(api.feature.remove(['a', 'b', 'c', 'd'])).rejects.toThrow('first');
            expect(store.worker.db.remove).toHaveBeenCalledTimes(4);
        });
    });

    describe('list and stream', () => {
        it('list reads the local database, with and without a filter', async () => {
            feature.toArray.mockResolvedValue([{ id: 'a' }]);
            const filtered = { toArray: vi.fn().mockResolvedValue([{ id: 'b' }]) };
            feature.filter.mockReturnValue(filtered);

            expect(await api.feature.list()).toEqual([{ id: 'a' }]);
            const fn = () => true;
            expect(await api.feature.list({ filter: fn })).toEqual([{ id: 'b' }]);
            expect(feature.filter).toHaveBeenCalledWith(fn);
        });

        it('stream is an observable', () => {
            expect(typeof api.feature.stream().subscribe).toBe('function');
        });
    });
});

describe('PluginAPI missionTabs', () => {
    it('adds a tab to the page of a Data Sync and removes it again', () => {
        const api = new PluginAPI({} as never, {} as never, {} as never);
        const mission = { guid: 'g1', name: 'Op Kauri', tool: 'public' };
        api.missionTabs.add({ key: 'checklists', label: 'Checklists', component: { render: () => null } });
        expect(missionTabs.forMission(mission).map((t) => t.label)).toEqual(['Checklists']);
        api.missionTabs.remove('checklists');
        expect(missionTabs.forMission(mission)).toEqual([]);
    });
});

describe('PluginAPI missions', () => {
    let api: PluginAPI;
    beforeEach(() => {
        vi.clearAllMocks();
        store.mission = undefined;
        api = new PluginAPI({} as never, {} as never, {} as never);
    });

    it('streams only the subscribed Data Syncs, by name, saying which can be written', async () => {
        subscription.toArray.mockResolvedValue([
            { guid: 'b', name: 'Zulu', subscribed: true, role: { permissions: ['MISSION_WRITE'] } },
            { guid: 'c', name: 'Not mine', subscribed: false, role: { permissions: ['MISSION_WRITE'] } },
            { guid: 'a', name: 'Alpha', subscribed: true, role: { permissions: [] } },
            { guid: 'd', name: 'No role yet', subscribed: true },
        ]);
        const list = await new Promise((resolve) => {
            const sub = api.missions.subscribed().subscribe((rows) => { resolve(rows); sub.unsubscribe(); });
        });
        expect(list).toEqual([
            { guid: 'a', name: 'Alpha', writable: false },
            { guid: 'd', name: 'No role yet', writable: false },
            { guid: 'b', name: 'Zulu', writable: true },
        ]);
    });

    describe('changes', () => {
        class FakeChannel {
            static all: FakeChannel[] = [];
            onmessage: ((event: { data: unknown }) => void) | null = null;
            closed = false;
            constructor() { FakeChannel.all.push(this); }
            close() { this.closed = true; }
        }
        beforeEach(() => {
            FakeChannel.all = [];
            vi.stubGlobal('BroadcastChannel', FakeChannel);
        });
        afterEach(() => vi.unstubAllGlobals());
        const announce = (body: unknown, type = 'mission:change:tool') => FakeChannel.all[0].onmessage?.({ data: { type, body } });
        it('streams the announcements of the tool asked for and nothing else', () => {
            const seen: unknown[] = [];
            api.missions.changes('ExCheck').subscribe((change) => seen.push(change));
            announce({ guid: 'g1', name: 'checklist-1', tool: 'ExCheck' });
            announce({ guid: 'g2', name: 'other', tool: 'public' });
            announce({ guid: 'g3', name: '', tool: 'ExCheck' });
            announce({ guid: 'g4', name: 'checklist-4', tool: 'ExCheck' }, 'mission:change:property');
            announce(undefined);
            expect(seen).toEqual([{ guid: 'g1', name: 'checklist-1', tool: 'ExCheck' }]);
        });
        it('closes the channel when the plugin stops listening', () => {
            const sub = api.missions.changes('ExCheck').subscribe();
            expect(FakeChannel.all[0].closed).toBe(false);
            sub.unsubscribe();
            expect(FakeChannel.all[0].closed).toBe(true);
        });
    });
    it('reports the active Data Sync, or none', () => {
        expect(api.missions.active()).toBeUndefined();
        store.mission = { guid: 'g-1' };
        expect(api.missions.active()).toBe('g-1');
    });
});

describe('PluginAPI draw', () => {
    let api: PluginAPI;
    beforeEach(() => {
        vi.clearAllMocks();
        store.draw.mode = 'static';
        api = new PluginAPI({} as never, {} as never, {} as never);
    });

    it('starts the point tool with the icon and the callback', async () => {
        const build = vi.fn();
        await api.draw.placePoint({ icon: 'set:path', build });
        expect(store.draw.start).toHaveBeenCalledWith('point', { icon: 'set:path', build });
    });

    it('drops the point at a place without starting the tool', async () => {
        const build = vi.fn();
        await api.draw.placePoint({ icon: 'set:path', build, at: [174.7, -41.3] });
        expect(store.draw.placePointAt).toHaveBeenCalledWith([174.7, -41.3], { icon: 'set:path', build });
        expect(store.draw.start).not.toHaveBeenCalled();
    });

    it('stops only a point tool that is running', async () => {
        await api.draw.cancel();
        expect(store.draw.stop).not.toHaveBeenCalled();
        store.draw.mode = 'point';
        await api.draw.cancel();
        expect(store.draw.stop).toHaveBeenCalledTimes(1);
    });
});

describe('PluginAPI icons', () => {
    let api: PluginAPI;
    beforeEach(() => {
        vi.clearAllMocks();
        api = new PluginAPI({} as never, {} as never, {} as never);
    });

    it('lists the icons of an iconset by name and path, without their images', async () => {
        const equals = vi.fn(() => ({ toArray: async () => [{ name: 's:a/b', path: 'a/b', iconset: 's', data: new Blob(['x']) }] }));
        icon.where.mockReturnValue({ equals });
        expect(await api.icons.list('s')).toEqual([{ name: 's:a/b', path: 'a/b' }]);
        expect(icon.where).toHaveBeenCalledWith('iconset');
        expect(equals).toHaveBeenCalledWith('s');
    });

    it('makes an address for an image once, and none for an icon that is not there', async () => {
        const create = vi.fn(() => 'blob:one');
        vi.stubGlobal('URL', { ...URL, createObjectURL: create });
        icon.get.mockResolvedValueOnce({ name: 's:a', data: new Blob(['x']) }).mockResolvedValueOnce(undefined);
        expect(await api.icons.url('s:a')).toBe('blob:one');
        expect(await api.icons.url('s:a')).toBe('blob:one');
        expect(create).toHaveBeenCalledTimes(1);
        expect(icon.get).toHaveBeenCalledTimes(1);
        expect(await api.icons.url('s:missing')).toBeUndefined();
        vi.unstubAllGlobals();
    });
});
describe('PluginAPI attachments', () => {
    let api: PluginAPI;
    beforeEach(() => {
        vi.clearAllMocks();
        api = new PluginAPI({} as never, {} as never, {} as never);
    });
    it('stores a file as a form, in a Data Sync when asked, and returns its listing', async () => {
        stdMock.std
            .mockResolvedValueOnce({ hash: 'h1' })
            .mockResolvedValueOnce({ items: [{ hash: 'h1', ext: '.jpg', name: 'photo.jpg' }] });
        const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
        const out = await api.attachments.upload(file, { mission: 'm1' });
        expect(out).toEqual({ hash: 'h1', ext: '.jpg', name: 'photo.jpg' });
        const [url, opts] = stdMock.std.mock.calls[0];
        expect(String(url)).toBe('https://cloudtak.test/api/attachment?mission=m1');
        expect(opts.method).toBe('PUT');
        expect(opts.body).toBeInstanceOf(FormData);
        expect(String(stdMock.std.mock.calls[1][0])).toBe('https://cloudtak.test/api/attachment?hash=h1');
    });
    it('lists nothing for no hashes without asking the server', async () => {
        expect(await api.attachments.list([])).toEqual([]);
        expect(stdMock.std).not.toHaveBeenCalled();
    });
    it('gives an address that carries the token, and opens a file in a pane', async () => {
        stdMock.token.mockResolvedValue('tok');
        expect(await api.attachments.url('a/b')).toBe('https://cloudtak.test/api/attachment/a%2Fb?token=tok');
        const file = { hash: 'h', ext: '.png', name: 'a.png' };
        api.attachments.view(file as never);
        expect(floatStore.addAttachment).toHaveBeenCalledWith(file);
    });
});
describe('PluginAPI radial place items', () => {
    it('adds an item to the menu of a place and takes it away by key', async () => {
        const { radialPlaceItems } = await import('../stores/modules/radial.ts');
        const api = new PluginAPI({} as never, {} as never, {} as never);
        const onClick = vi.fn();
        api.radial.addPlace({ key: 'p', label: 'P', icon: '<path />', onClick });
        expect(radialPlaceItems.find('p')?.label).toBe('P');
        api.radial.removePlace('p');
        expect(radialPlaceItems.find('p')).toBeUndefined();
    });
});
describe('PluginAPI packages', () => {
    it('has the server make the package, then saves it under its name', async () => {
        stdMock.std.mockReset();
        stdMock.std.mockResolvedValueOnce({ Hash: 'abc' }).mockResolvedValueOnce(undefined);
        const api = new PluginAPI({} as never, {} as never, {} as never);
        const features = [{ id: 'a', properties: { callsign: 'A', extensions: { wasp: {} } }, geometry: { type: 'Point', coordinates: [1, 2] } }];
        expect(await api.packages.download({ name: 'WASP-1', features })).toBe(1);
        const [make, makeOpts] = stdMock.std.mock.calls[0];
        expect(String(make)).toBe('https://cloudtak.test/api/marti/package');
        expect(makeOpts.method).toBe('PUT');
        expect(makeOpts.body).toMatchObject({ name: 'WASP-1', public: false, features: [{ id: 'a', type: 'Feature', properties: { callsign: 'A' } }] });
        const [get, getOpts] = stdMock.std.mock.calls[1];
        expect(String(get)).toBe('https://cloudtak.test/api/marti/api/files/abc?name=WASP-1.zip');
        expect(getOpts).toEqual({ download: 'WASP-1.zip' });
    });
    it('lists the channels the user can publish to, active and writable only', async () => {
        store.worker.profile.loadChannels.mockResolvedValue([
            { name: 'Ops', active: true, direction: ['IN', 'OUT'] },
            { name: 'ReadOnly', active: true, direction: ['OUT'] },
            { name: 'Off', active: false, direction: ['IN'] },
        ]);
        const api = new PluginAPI({} as never, {} as never, {} as never);
        expect(await api.packages.channels()).toEqual(['Ops']);
    });
    it('lists the channels from the server on a page with no worker, such as the Event Board', async () => {
        store.workerStarted = false;
        try {
            groups.list.mockResolvedValue([
                { name: 'Ops', active: true, direction: ['IN'] },
                { name: 'ReadOnly', active: true, direction: ['OUT'] },
            ]);
            const api = new PluginAPI({} as never, {} as never, {} as never);
            expect(await api.packages.channels()).toEqual(['Ops']);
            expect(store.worker.profile.loadChannels).not.toHaveBeenCalled();
        } finally {
            store.workerStarted = true;
        }
    });
    it('publishes a public package to the channels and returns where it is', async () => {
        stdMock.std.mockReset();
        stdMock.std.mockResolvedValueOnce({ UID: 'u1', Hash: 'h1' });
        const api = new PluginAPI({} as never, {} as never, {} as never);
        const features = [{ id: 'a', properties: { callsign: 'A' }, geometry: { type: 'Point', coordinates: [1, 2] } }];
        expect(await api.packages.publish({ name: 'WASP-1', channels: ['Ops'], features })).toEqual({ uid: 'u1', hash: 'h1' });
        const [url, opts] = stdMock.std.mock.calls[0];
        expect(String(url)).toBe('https://cloudtak.test/api/marti/package');
        expect(opts.method).toBe('PUT');
        expect(opts.body).toMatchObject({ name: 'WASP-1', public: true, groups: ['Ops'], destinations: [], features: [{ id: 'a', type: 'Feature' }] });
    });
    it('does not publish without a channel or without markers', async () => {
        stdMock.std.mockReset();
        const api = new PluginAPI({} as never, {} as never, {} as never);
        const features = [{ id: 'a', properties: {}, geometry: null }];
        await expect(api.packages.publish({ name: 'x', channels: [], features })).rejects.toThrow('channel');
        await expect(api.packages.publish({ name: 'x', channels: ['Ops'], features: [] })).rejects.toThrow('nothing');
        expect(stdMock.std).not.toHaveBeenCalled();
    });
    it('does not ask the server for an empty package', async () => {
        stdMock.std.mockReset();
        const api = new PluginAPI({} as never, {} as never, {} as never);
        await expect(api.packages.download({ name: 'x', features: [] })).rejects.toThrow('nothing');
        expect(stdMock.std).not.toHaveBeenCalled();
    });
});
describe('PluginAPI profile creator', () => {
    it('says who the user is on the network, with the three values as text', async () => {
        store.worker.profile.creator.mockResolvedValue({ uid: 'ANDROID-me', callsign: 'TEAM-A.User', type: 'a-f-G-E-V-C', time: 'now' });
        const api = new PluginAPI({} as never, {} as never, {} as never);
        expect(await api.profile.creator()).toEqual({ uid: 'ANDROID-me', callsign: 'TEAM-A.User', type: 'a-f-G-E-V-C' });
    });
});
describe('PluginAPI time', () => {
    it('formats a moment with the settings of the user, in full unless the plugin says otherwise', () => {
        const api = new PluginAPI({} as never, {} as never, {} as never);
        expect(api.time.format('2026-12-13T08:24:28.510Z')).toBe('full:2026-12-13T08:24:28.510Z');
        expect(api.time.format(1765614268510, 'short')).toBe('short:1765614268510');
    });
});
