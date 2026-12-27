import { beforeEach, describe, expect, it, vi } from 'vitest';

const awake = vi.hoisted(() => ({ on: false }));

vi.mock('@capacitor-community/keep-awake', () => ({
    KeepAwake: {
        isSupported: vi.fn(async () => ({ isSupported: true })),
        isKeptAwake: vi.fn(async () => ({ isKeptAwake: awake.on })),
        keepAwake: vi.fn(async () => { awake.on = true; }),
        allowSleep: vi.fn(async () => { awake.on = false; }),
    }
}));
vi.mock('../../utils/capacitor.ts', () => ({ isNativePlatform: () => true }));

import { WakeLockPermission } from './wake-lock.ts';

function wakeLock(): WakeLockPermission {
    return new WakeLockPermission({
        getWakeLockSentinel: () => null,
        setWakeLockSentinel: vi.fn(),
        setPermissionStatus: vi.fn(),
    } as never);
}

describe('holding the screen on', () => {
    beforeEach(() => {
        awake.on = false;
    });

    it('lets it sleep once nothing needs it, when the preference does not', async () => {
        const lock = wakeLock();
        await lock.applyPreference('Default');

        const release = lock.hold();
        await release();

        expect(awake.on).toBe(false);
    });

    it('waits for every holder, and ignores a second release', async () => {
        const lock = wakeLock();
        const video = lock.hold();
        const stream = lock.hold();

        await video();
        await video();
        expect(awake.on).toBe(true);

        await stream();
        expect(awake.on).toBe(false);
    });

    it('outlasts a preference which lets the screen sleep', async () => {
        const lock = wakeLock();
        const release = lock.hold();

        await lock.applyPreference('Default');
        expect(awake.on).toBe(true);

        await release();
        expect(awake.on).toBe(false);
    });

    it('leaves the screen on for a preference which wants it', async () => {
        const lock = wakeLock();
        await lock.applyPreference('Always On');

        await lock.hold()();

        expect(awake.on).toBe(true);
    });
});
