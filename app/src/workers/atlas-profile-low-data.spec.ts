import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: () => undefined, stdurl: (url: string) => url }));

import AtlasProfile from './atlas-profile.ts';

type Fake = { atlas: { lowData: boolean; sharingPaused: boolean; broadcastStandby: boolean; conn: { sendCOT: ReturnType<typeof vi.fn> }; db: { get: ReturnType<typeof vi.fn> } }; profile: AtlasProfile };

function setup(freqMs?: number): Fake {
    const atlas = {
        lowData: false,
        sharingPaused: false,
        broadcastStandby: false,
        conn: { sendCOT: vi.fn() },
        db: { get: vi.fn(async () => undefined) },
    };
    const profile = new AtlasProfile(atlas as never);
    (profile as unknown as { server: unknown }).server = { version: '14.16.0' };
    (profile as unknown as { username: string }).username = 'me@example.com';
    if (freqMs !== undefined) (profile as unknown as { profile_loc_freq: unknown }).profile_loc_freq = { value: freqMs };
    return { atlas, profile };
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('AtlasProfile: report interval in low-data mode (TAK-NZ/CloudTAK#354)', () => {
    it('keeps the 5 s default and the user choice when low-data mode is off', () => {
        expect(setup().profile.reportIntervalMs()).toBe(5000);
        expect(setup(2000).profile.reportIntervalMs()).toBe(2000);
    });

    it('does not report faster than every 30 s in low-data mode, and keeps a slower choice', () => {
        const fast = setup(2000);
        fast.atlas.lowData = true;
        expect(fast.profile.reportIntervalMs()).toBe(30_000);

        const unset = setup();
        unset.atlas.lowData = true;
        expect(unset.profile.reportIntervalMs()).toBe(30_000);

        const slow = setup(120_000);
        slow.atlas.lowData = true;
        expect(slow.profile.reportIntervalMs()).toBe(120_000);
    });

    it('keeps the position valid for a minute at the default and for three intervals at 30 s', () => {
        vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
        const normal = setup();
        expect(normal.profile.selfFeature().properties.stale).toBe('2030-01-01T00:01:00.000Z');

        const low = setup();
        low.atlas.lowData = true;
        expect(low.profile.selfFeature().properties.stale).toBe('2030-01-01T00:01:30.000Z');
    });

    it('sends on the new interval after low-data mode is switched on', async () => {
        const { atlas, profile } = setup();
        const cot = vi.spyOn(profile, 'CoT').mockResolvedValue(undefined as never);
        atlas.db.get.mockResolvedValue({ as_feature: () => ({ properties: {} }) });

        profile.setupTimer();
        await vi.advanceTimersByTimeAsync(5000);
        expect(atlas.conn.sendCOT).toHaveBeenCalledTimes(1);

        atlas.lowData = true;
        profile.setupTimer();
        await vi.advanceTimersByTimeAsync(29_000);
        expect(atlas.conn.sendCOT).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(atlas.conn.sendCOT).toHaveBeenCalledTimes(2);
        expect(cot).toHaveBeenCalledTimes(2);
        profile.pauseTimer();
    });
});
