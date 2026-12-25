import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({
    syncOverlays: vi.fn(async () => undefined),
    contactSync: vi.fn(async () => undefined),
    configSync: vi.fn(async () => undefined),
}));
vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: vi.fn(), stdurl: (url: string) => url, setRequestLowData: vi.fn() }));
vi.mock('../base/overlay-sync.ts', () => ({ syncOverlays: m.syncOverlays, applyOverlay: vi.fn(), removeOverlay: vi.fn() }));
vi.mock('../base/icon.ts', () => ({ default: { hydrate: vi.fn(async () => ({ added: [], updated: [], removed: [], failed: [], deferred: [] })) } }));
vi.mock('../base/feature-outbox.ts', () => ({ default: { push: vi.fn(async () => undefined) } }));
vi.mock('../base/upload-outbox.ts', () => ({ default: { load: vi.fn(async () => undefined), resume: vi.fn(async () => true) } }));
vi.mock('../base/contact.ts', () => ({ default: { sync: m.contactSync } }));
vi.mock('../base/group.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/chatroom.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/mission-template.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/profile.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/server.ts', () => ({ default: { sync: vi.fn(async () => undefined) } }));
vi.mock('../base/config.ts', () => ({ default: { sync: m.configSync } }));
vi.mock('../base/subscription.ts', () => ({ default: { list: vi.fn(async () => []) } }));
vi.mock('./mission-refresh.ts', () => ({ refreshSubscribedMission: vi.fn(async () => undefined) }));
import AtlasSync from './atlas-sync.ts';
import { RETRY_BASE_MS } from '../utils/sync-retry.ts';
const timeout = () => new Error('The request timed out - check your connection and try again');
function make() {
    const atlas = {
        lowData: false,
        postMessage: vi.fn(),
        db: { loadArchive: vi.fn(async () => undefined) },
    };
    return { sync: new AtlasSync(atlas as never), atlas };
}
beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const fn of Object.values(m)) fn.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});
describe('AtlasSync: a part that lost a request to the link is tried again quietly (TAK-NZ/CloudTAK#352)', () => {
    it('runs only the failed part again after the pause, and says nothing more', async () => {
        m.syncOverlays.mockRejectedValueOnce(timeout());
        const { sync } = make();
        await sync.fullSync();
        expect(m.syncOverlays).toHaveBeenCalledTimes(1);
        expect(m.contactSync).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
        expect(m.syncOverlays).toHaveBeenCalledTimes(2);
        expect(m.contactSync).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(10 * RETRY_BASE_MS);
        expect(m.syncOverlays).toHaveBeenCalledTimes(2);
        sync.destroy();
    });
    it('does not try a failure that is not network trouble again', async () => {
        m.syncOverlays.mockRejectedValueOnce(new Error('Validation Error'));
        const { sync } = make();
        await sync.fullSync();
        await vi.advanceTimersByTimeAsync(10 * RETRY_BASE_MS);
        expect(m.syncOverlays).toHaveBeenCalledTimes(1);
        sync.destroy();
    });
    it('drops a waiting retry when a new sync starts, which does the part itself', async () => {
        m.syncOverlays.mockRejectedValueOnce(timeout());
        const { sync } = make();
        await sync.fullSync();
        await vi.advanceTimersByTimeAsync(RETRY_BASE_MS / 2);
        await sync.fullSync();
        expect(m.syncOverlays).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(10 * RETRY_BASE_MS);
        expect(m.syncOverlays).toHaveBeenCalledTimes(2);
        sync.destroy();
    });
    it('drops a waiting retry when the sync is destroyed', async () => {
        m.syncOverlays.mockRejectedValueOnce(timeout());
        const { sync } = make();
        await sync.fullSync();
        sync.destroy();
        await vi.advanceTimersByTimeAsync(10 * RETRY_BASE_MS);
        expect(m.syncOverlays).toHaveBeenCalledTimes(1);
    });
});
