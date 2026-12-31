import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { RelayStatus } from '@cloudtak/video-relay';

const prefs = new Map<string, string>();
const calls: string[] = [];

let listener: ((status: RelayStatus) => void) | undefined;
let report: RelayStatus = { running: false };
let platform = 'android';
let livestreaming = false;
let paused = false;

const plugin = {
    isSupported: vi.fn(async () => ({ supported: true })),
    start: vi.fn(async (opts: { source: string; destination: string }) => { calls.push(`relay.start ${opts.destination}`); }),
    stop: vi.fn(async () => { calls.push('relay.stop'); }),
    status: vi.fn(async () => report),
    setToken: vi.fn(async (opts: { token: string }) => { calls.push(`relay.token ${opts.token}`); }),
    addListener: vi.fn(async (_event: string, handler: (status: RelayStatus) => void) => { listener = handler; }),
};

const lease = {
    id: 7,
    name: 'Alpha Drone',
    stream_user: 'write7',
    stream_pass: 'w-secret',
    read_user: 'read7',
    read_pass: 'r-secret',
};

const protocols = {
    srt: { name: 'SRT', url: 'srt://media.example.com:8890?streamid={{mode}}:abc:{{username}}:{{password}}&passphrase=p' },
    rtsps: { name: 'RTSPS', url: 'rtsps://{{username}}:{{password}}@media.example.com:8555/abc' },
};

const server = {
    POST: vi.fn(async (): Promise<{ data?: typeof lease; error?: { message: string } }> => ({ data: lease })),
    GET: vi.fn(async (path: string): Promise<{ data?: unknown; error?: { message: string } }> => {
        return path.endsWith('metadata') ? { data: { protocols } } : { data: lease };
    }),
    DELETE: vi.fn(async () => { calls.push('lease.delete'); return {}; }),
};

const setVideo = vi.fn(async (video: { url: string } | null) => { calls.push(`video ${video ? video.url : 'none'}`); });

vi.mock('@capacitor/preferences', () => ({
    Preferences: {
        get: vi.fn(async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null })),
        set: vi.fn(async ({ key, value }: { key: string; value: string }) => { prefs.set(key, value); }),
        remove: vi.fn(async ({ key }: { key: string }) => { prefs.delete(key); }),
    },
}));
vi.mock('@capacitor/core', () => ({
    Capacitor: { getPlatform: () => platform, isPluginAvailable: () => true },
    registerPlugin: () => ({}),
}));
vi.mock('@cloudtak/video-relay', () => ({ VideoRelay: plugin }));
vi.mock('../std.ts', () => ({
    server,
    stdurl: (path: string) => new URL(path, 'https://map.example.com'),
    getRuntimeToken: async () => 'session-token',
}));
vi.mock('./livestream.ts', () => ({ useLivestreamStore: () => ({ active: livestreaming }) }));
vi.mock('./sharing.ts', () => ({ useSharingStore: () => ({ paused }) }));
vi.mock('./map.ts', () => ({ useMapStore: () => ({ worker: { profile: { setVideo } } }) }));

const { useVideoRelayStore, SESSION_KEY, SOURCE_KEY, CHANNEL_KEY } = await import('./video-relay.ts');

const options = {
    source: ' rtsp://192.168.1.10:8554/x10 ',
    name: 'Alpha Drone',
    duration: 3600,
    publish: true,
    keep: false,
    droneMarker: true,
    showOnPosition: true,
};

const share = 'rtsps://read7:r-secret@media.example.com:8555/abc';
const destination = 'srt://media.example.com:8890?streamid=publish:abc:write7:w-secret&passphrase=p';

describe('video relay store', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        vi.clearAllMocks();
        prefs.clear();
        calls.length = 0;
        listener = undefined;
        report = { running: false };
        platform = 'android';
        livestreaming = false;
        paused = false;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('creates a secured lease, relays to its SRT address and shares the read link', async () => {
        const relay = useVideoRelayStore();
        await relay.start(options);

        expect(server.POST).toHaveBeenCalledWith('/api/video/lease', {
            body: expect.objectContaining({ secure: true, publish: false, share: false, channel: null, duration: 3600 }),
        });
        expect(calls).toEqual([`relay.start ${destination}`, `video ${share}`]);
        expect(plugin.start).toHaveBeenCalledWith({ source: 'rtsp://192.168.1.10:8554/x10', destination });
        expect(relay.active).toBe(true);
        expect(prefs.get(SOURCE_KEY)).toBe('rtsp://192.168.1.10:8554/x10');
        expect(JSON.parse(prefs.get(SESSION_KEY) ?? '{}')).toMatchObject({ leaseId: 7, keep: false, shareUrl: share });
    });

    it('shares with a channel and publishes only when one is chosen', async () => {
        await useVideoRelayStore().start({ ...options, channel: 'SAR' });

        expect(server.POST).toHaveBeenCalledWith('/api/video/lease', {
            body: expect.objectContaining({ publish: true, share: true, channel: 'SAR' }),
        });
    });

    it('asks for the drone marker on the new lease, when it has a channel', async () => {
        const relay = useVideoRelayStore();
        await relay.start({ ...options, channel: 'SAR', showOnPosition: false });

        expect(plugin.start).toHaveBeenCalledWith({
            source: 'rtsp://192.168.1.10:8554/x10',
            destination,
            marker: { url: 'https://map.example.com/api/video/lease/7/drone', token: 'session-token' },
        });
        expect(prefs.get(CHANNEL_KEY)).toBe('SAR');
        expect(setVideo).not.toHaveBeenCalled();

        await relay.updateToken('renewed');
        expect(plugin.setToken).toHaveBeenCalledWith({ token: 'renewed' });
    });

    it.each([
        ['without a channel', {}],
        ['when switched off', { channel: 'SAR', droneMarker: false }],
    ])('sends no drone marker %s', async (_name, change) => {
        const relay = useVideoRelayStore();
        await relay.start({ ...options, ...change });

        expect(plugin.start).toHaveBeenCalledWith({ source: 'rtsp://192.168.1.10:8554/x10', destination });
        await relay.updateToken('renewed');
        expect(plugin.setToken).not.toHaveBeenCalled();
    });

    it('runs beside Go Live when it does not use the position', async () => {
        livestreaming = true;
        await useVideoRelayStore().start({ ...options, showOnPosition: false });
        expect(plugin.start).toHaveBeenCalled();
    });

    it('stop ends the relay, withdraws the link and removes the lease', async () => {
        const relay = useVideoRelayStore();
        await relay.start(options);
        calls.length = 0;

        await relay.stop();

        expect(calls).toEqual(['relay.stop', 'video none', 'lease.delete']);
        expect(relay.active).toBe(false);
        expect(prefs.has(SESSION_KEY)).toBe(false);
    });

    it('keeps the lease when asked to, and leaves the position alone when not shared', async () => {
        const relay = useVideoRelayStore();
        await relay.start({ ...options, keep: true, showOnPosition: false });
        calls.length = 0;

        await relay.stop();

        expect(calls).toEqual(['relay.stop']);
        expect(setVideo).not.toHaveBeenCalled();
    });

    it.each([
        ['while Go Live runs', () => { livestreaming = true; }, /Go Live/],
        ['while sharing is paused', () => { paused = true; }, /Resume sharing/],
    ])('does not start %s', async (_name, arrange, message) => {
        arrange();
        await expect(useVideoRelayStore().start(options)).rejects.toThrow(message);
        expect(server.POST).not.toHaveBeenCalled();
    });

    it('does not start without an RTSP address', async () => {
        await expect(useVideoRelayStore().start({ ...options, source: 'https://example.com' })).rejects.toThrow(/rtsp/);
        expect(server.POST).not.toHaveBeenCalled();
    });

    it('removes the lease again when the relay cannot start', async () => {
        plugin.start.mockRejectedValueOnce(new Error('Local network access is off'));
        const relay = useVideoRelayStore();

        await expect(relay.start(options)).rejects.toThrow('Local network');

        expect(calls).toEqual(['lease.delete']);
        expect(relay.active).toBe(false);
        expect(prefs.has(SESSION_KEY)).toBe(false);
    });

    it('removes the lease again when the media server has no SRT', async () => {
        server.GET.mockResolvedValueOnce({ data: { protocols: {} } });

        await expect(useVideoRelayStore().start(options)).rejects.toThrow(/SRT/);

        expect(calls).toEqual(['lease.delete']);
        expect(plugin.start).not.toHaveBeenCalled();
    });

    it('cleans up when stopped from the notification', async () => {
        const relay = useVideoRelayStore();
        await relay.start(options);
        calls.length = 0;

        listener?.({ running: false, stoppedByUser: true });
        await vi.runOnlyPendingTimersAsync();

        expect(calls).toContain('lease.delete');
        expect(relay.active).toBe(false);
        expect(relay.error).toBeUndefined();
    });

    it('ignores the last report of an earlier relay just after a start', async () => {
        const relay = useVideoRelayStore();
        await relay.start(options);

        listener?.({ running: false });
        await vi.advanceTimersByTimeAsync(0);

        expect(relay.active).toBe(true);
    });

    it('notices a relay that stopped reporting', async () => {
        const relay = useVideoRelayStore();
        report = { running: true };
        await relay.start(options);

        await vi.advanceTimersByTimeAsync(20_000);
        expect(relay.active).toBe(true);

        report = { running: false };
        await vi.advanceTimersByTimeAsync(10_000);

        expect(relay.active).toBe(false);
        expect(relay.error).toBe('The relay stopped unexpectedly');
        expect(calls).toContain('lease.delete');
    });

    it('halt stops sending without calling the server, and restore cleans up later', async () => {
        const relay = useVideoRelayStore();
        await relay.detect();
        await relay.start(options);
        calls.length = 0;

        await relay.halt();
        expect(calls).toEqual(['relay.stop']);
        expect(prefs.has(SESSION_KEY)).toBe(true);

        const restoring = relay.restore();
        await vi.advanceTimersByTimeAsync(3000);
        await restoring;

        expect(calls).toContain('lease.delete');
        expect(prefs.has(SESSION_KEY)).toBe(false);
    });

    it('picks up a relay that still runs after the web view restarted', async () => {
        prefs.set(SESSION_KEY, JSON.stringify({ leaseId: 7, name: 'Alpha Drone', source: 'rtsp://c/x', keep: false, shareUrl: share, started: 0 }));
        report = { running: true, source: 'connected', server: 'connected' };
        const relay = useVideoRelayStore();

        await relay.restore();

        expect(relay.active).toBe(true);
        expect(relay.lease).toEqual(lease);
        expect(calls).toEqual([`video ${share}`]);
    });

    it.each(['android', 'ios'])('is offered in the %s app', async (name) => {
        platform = name;
        expect(await useVideoRelayStore().detect()).toBe(true);
    });

    it('is not offered on other platforms', async () => {
        platform = 'web';
        expect(await useVideoRelayStore().detect()).toBe(false);
    });
});
