import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../std.ts', () => ({ stdurl: (url: string) => new URL(url, 'https://tak.example.com') }));
vi.mock('../database.ts', () => ({ db: {}, ChatStatusRank: {}, ChatStatus: {} }));
// A reconnect after a short gap runs the light sync, which refreshes the channels and the chatrooms. Without stubs for both, the
// real group sync starts, reads the `server` the std mock above does not have, and fails after the test that started it is over
vi.mock('../base/chatroom.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/group.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
const notify = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../base/notification.ts', () => ({ default: class { static create = notify; }, NotificationType: { Mission: 'Mission' } }));
vi.mock('../base/cot.ts', () => ({ OriginMode: {} }));

class FakeWebSocket {
    static readonly OPEN = 1;
    static instances: FakeWebSocket[] = [];
    readyState = 1;
    closed = false;
    listeners = new Map<string, Array<(event?: unknown) => unknown>>();
    sent: string[] = [];
    constructor(public url: URL) { FakeWebSocket.instances.push(this); }
    addEventListener(type: string, fn: (event?: unknown) => unknown) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
    close() { this.closed = true; this.listeners.get('close')?.forEach((fn) => fn()); }
    send(data: string) { this.sent.push(data); }
    emit(type: string, event?: unknown) { return Promise.all((this.listeners.get(type) ?? []).map((fn) => fn(event))); }
}

const { default: AtlasConnection } = await import('./atlas-connection.ts');

function makeConnection(sharingPaused: boolean, lowData = false) {
    const atlas = {
        sharingPaused,
        lowData,
        sessionLabel: '',
        broadcastStandby: false,
        token: 'token',
        postMessage: vi.fn(),
        profile: { sendStandbyFix: vi.fn() },
        sync: { started: false, fullSync: vi.fn(async () => undefined) },
        db: { subChange: vi.fn(async () => undefined) },
    };
    return { atlas, conn: new AtlasConnection(atlas as never) };
}

describe('AtlasConnection pause / resume', () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('never opens a socket while sharing is paused', () => {
        const { conn } = makeConnection(true);
        conn.connect('alice');
        expect(FakeWebSocket.instances).toHaveLength(0);
    });

    it('opens a socket when not paused', () => {
        const { conn } = makeConnection(false);
        conn.connect('alice');
        expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('pause closes the socket and does not reconnect', () => {
        vi.useFakeTimers();
        try {
            const { atlas, conn } = makeConnection(false);
            conn.connect('alice');
            atlas.sharingPaused = true;
            conn.pauseSharing();
            expect(FakeWebSocket.instances[0].closed).toBe(true);
            vi.advanceTimersByTime(120_000);
            expect(FakeWebSocket.instances).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a paused connect remembers the connection, so resume reconnects it', () => {
        const { atlas, conn } = makeConnection(true);
        conn.connect('alice');
        atlas.sharingPaused = false;
        conn.resumeSharing();
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url.searchParams.get('connection')).toBe('alice');
    });

    it('resume before anything ever connected does nothing', () => {
        const { conn } = makeConnection(false);
        conn.resumeSharing();
        expect(FakeWebSocket.instances).toHaveLength(0);
    });
});

describe('AtlasConnection reconnect sync', () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
        vi.spyOn(console, 'debug').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    // The socket opens, drops, and reopens: the second open is the reconnect
    function reconnect(sync: { started: boolean; lastSync: number | null; lastErrors: string[]; fullSync: ReturnType<typeof vi.fn> }) {
        const { atlas, conn } = makeConnection(false);
        (atlas as { sync: unknown }).sync = sync;
        conn.connect('alice');
        FakeWebSocket.instances[0].emit('open');
        FakeWebSocket.instances[0].emit('close');
        conn.connect('alice');
        FakeWebSocket.instances[1].emit('open');
        conn.destroy();
    }

    it('does not start a full sync when the last successful one is recent', () => {
        const sync = { started: true, lastSync: Date.now() - 2 * 60 * 1000, lastErrors: [], fullSync: vi.fn(async () => undefined) };
        reconnect(sync);
        expect(sync.fullSync).not.toHaveBeenCalled();
    });

    it('starts a full sync when the last successful one is old', () => {
        const sync = { started: true, lastSync: Date.now() - 30 * 60 * 1000, lastErrors: [], fullSync: vi.fn(async () => undefined) };
        reconnect(sync);
        expect(sync.fullSync).toHaveBeenCalledTimes(1);
    });

    it('starts a full sync when the last one finished with errors', () => {
        const sync = { started: true, lastSync: Date.now() - 60 * 1000, lastErrors: ['feature: timed out'], fullSync: vi.fn(async () => undefined) };
        reconnect(sync);
        expect(sync.fullSync).toHaveBeenCalledTimes(1);
    });

    it('leaves the first connect alone: the app start sync owns it', () => {
        const { atlas, conn } = makeConnection(false);
        const sync = { started: true, lastSync: null, lastErrors: [], fullSync: vi.fn(async () => undefined) };
        (atlas as { sync: unknown }).sync = sync;
        conn.connect('alice');
        FakeWebSocket.instances[0].emit('open');
        conn.destroy();
        expect(sync.fullSync).not.toHaveBeenCalled();
    });
});

describe('AtlasConnection broadcaster role', () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('tells the server what this session is called', () => {
        const { atlas, conn } = makeConnection(false);
        atlas.sessionLabel = 'Pixel 8 (app)';
        conn.connect('alice');
        expect(FakeWebSocket.instances[0].url.searchParams.get('label')).toBe('Pixel 8 (app)');
    });

    it('sends no label when it has none', () => {
        const { conn } = makeConnection(false);
        conn.connect('alice');
        expect(FakeWebSocket.instances[0].url.searchParams.has('label')).toBe(false);
    });

    it('holds a Take over made while the socket is closed and sends it once open', async () => {
        const { conn } = makeConnection(false);
        conn.connect('alice');
        const ws = FakeWebSocket.instances[0];
        ws.readyState = 0;
        conn.claimBroadcast();
        expect(ws.sent).toEqual([]);
        ws.readyState = 1;
        await ws.emit('open');
        expect(ws.sent.map((raw) => JSON.parse(raw).type)).toEqual(['broadcast:claim']);
        // Only once
        await ws.emit('open');
        expect(ws.sent).toHaveLength(1);
    });

    it('sends a Take over straight away when the socket is open, with a fix so it takes effect at once', () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        conn.claimBroadcast();
        expect(FakeWebSocket.instances[0].sent.map((raw) => JSON.parse(raw).type)).toEqual(['broadcast:claim']);
        expect(atlas.profile.sendStandbyFix).toHaveBeenCalledTimes(1);
    });

    it('turns the status broadcast field into standby and tells the main thread', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        const ws = FakeWebSocket.instances[0];
        const status = (broadcast: object) => ws.emit('message', {
            data: JSON.stringify({ type: 'status', data: { version: conn.version, time: 't', broadcast } }),
        });
        await status({ active: false, by: 'Chrome on Windows' });
        expect(atlas.broadcastStandby).toBe(true);
        expect(atlas.postMessage).toHaveBeenCalledWith({
            type: 'broadcast:state',
            body: { active: false, by: 'Chrome on Windows' },
        });
        await status({ active: true });
        expect(atlas.broadcastStandby).toBe(false);
    });

    it('leaves the role alone when the server says nothing about it', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        await FakeWebSocket.instances[0].emit('message', {
            data: JSON.stringify({ type: 'status', data: { version: conn.version, time: 't' } }),
        });
        expect(atlas.broadcastStandby).toBe(false);
        expect(atlas.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'broadcast:state' }));
    });
});
describe('AtlasConnection mission changes', () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        notify.mockClear();
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });
    afterEach(() => vi.unstubAllGlobals());
    /** A change that adds one file to a Mission, as the TAK Server announces it */
    function change(tool: string | undefined) {
        return {
            type: 'task',
            data: {
                id: 'change-1',
                type: 'Feature',
                properties: {
                    type: 't-x-m-c',
                    mission: {
                        name: 'Mission one',
                        guid: 'guid-1',
                        tool,
                        missionChanges: [{ type: 'ADD_CONTENT', contentResource: { name: 'file.xml' } }],
                    },
                },
            },
        };
    }
    it('tells the user a file was added to a Data Sync, and hands the change on', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        await FakeWebSocket.instances[0].emit('message', { data: JSON.stringify(change('public')) });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith('Mission', 'Mission one File Added', 'File file.xml', '/menu/missions/guid-1/content', true);
        expect(atlas.db.subChange).toHaveBeenCalledTimes(1);
    });
    it('says nothing of a task of an ExCheck checklist, which is no Data Sync content', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        await FakeWebSocket.instances[0].emit('message', { data: JSON.stringify(change('ExCheck')) });
        expect(notify).not.toHaveBeenCalled();
        expect(atlas.db.subChange).not.toHaveBeenCalled();
    });
    it('hands a change of an ExCheck checklist to the plugin that shows it', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        await FakeWebSocket.instances[0].emit('message', { data: JSON.stringify(change('ExCheck')) });
        expect(atlas.postMessage).toHaveBeenCalledWith({
            type: 'mission:change:tool',
            body: { guid: 'guid-1', name: 'Mission one', tool: 'ExCheck' },
        });
    });
    it('does not hand on a change of a Data Sync', async () => {
        const { atlas, conn } = makeConnection(false);
        conn.connect('alice');
        await FakeWebSocket.instances[0].emit('message', { data: JSON.stringify(change('public')) });
        expect(atlas.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'mission:change:tool' }));
    });
});

describe('AtlasConnection: low-data mode (TAK-NZ/CloudTAK#354)', () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });
    afterEach(() => vi.unstubAllGlobals());
    it('connects with lowdata=true only in low-data mode', () => {
        const off = makeConnection(false, false);
        off.conn.connect('alice');
        expect(FakeWebSocket.instances[0].url.searchParams.has('lowdata')).toBe(false);
        const on = makeConnection(false, true);
        on.conn.connect('alice');
        expect(FakeWebSocket.instances[1].url.searchParams.get('lowdata')).toBe('true');
    });
    it('tells the server when low-data mode changes, if the socket is open', () => {
        const { conn } = makeConnection(false);
        conn.sendLowData(true);
        conn.connect('alice');
        const ws = FakeWebSocket.instances[0];
        conn.sendLowData(true);
        conn.sendLowData(false);
        expect(ws.sent.map((m) => JSON.parse(m))).toEqual([{ type: 'low-data', on: true }, { type: 'low-data', on: false }]);
        ws.readyState = 3;
        conn.sendLowData(true);
        expect(ws.sent).toHaveLength(2);
    });
    it('asks the server to send everything again after a channel change, in low-data mode only', () => {
        const normal = makeConnection(false, false);
        normal.conn.connect('alice');
        normal.conn.resetStream();
        expect(FakeWebSocket.instances[0].sent).toHaveLength(0);
        const low = makeConnection(false, true);
        low.conn.connect('alice');
        low.conn.resetStream();
        expect(FakeWebSocket.instances[1].sent.map((m) => JSON.parse(m))).toEqual([{ type: 'stream:reset' }]);
    });
});
