import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const network = vi.hoisted(() => ({
    status: { connectionType: 'CELLULAR', ultraConstrained: null } as { connectionType: string, ultraConstrained: boolean | null },
    listener: undefined as undefined | ((status: { connectionType: string, ultraConstrained: boolean | null }) => void),
    removed: false,
}));
vi.mock('@capawesome/capacitor-network', () => ({
    Network: {
        getStatus: vi.fn(async () => network.status),
        addListener: vi.fn(async (_name: string, listener: (status: { connectionType: string, ultraConstrained: boolean | null }) => void) => {
            network.listener = listener;
            return { remove: async () => { network.removed = true; } };
        }),
    },
}));

import { initHeldUploads, onUnmeteredLink, releaseHeldUploads } from './held-uploads.ts';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';

const row = (id: string, over: Partial<DBUpload> = {}): DBUpload => ({
    id, kind: 'mission-file', name: `${id}.pdf`, size: 100, sha256: id.padEnd(64, '0'), mime: 'application/pdf',
    state: 'held', held: 'wifi', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

let stop: (() => void) | undefined;

beforeEach(async () => {
    network.status = { connectionType: 'CELLULAR', ultraConstrained: null };
    network.listener = undefined;
    network.removed = false;
    await db.upload.clear();
});
afterEach(() => stop?.());

describe('held uploads', () => {
    it('lets go of the uploads that wait for Wi-Fi, and only those', async () => {
        await db.upload.bulkPut([row('a'), row('b'), row('c', { state: 'waiting', held: undefined })]);
        expect(await releaseHeldUploads()).toBe(2);
        expect((await db.upload.get('a'))?.state).toBe('waiting');
        expect((await db.upload.get('a'))?.held).toBeUndefined();
        expect((await db.upload.get('c'))?.state).toBe('waiting');
    });

    it('knows Wi-Fi and a cable from mobile data and a satellite', async () => {
        for (const [type, ultra, expected] of [['WIFI', null, true], ['ETHERNET', null, true], ['CELLULAR', null, false], ['WIFI', true, false], ['NONE', null, false]] as const) {
            network.status = { connectionType: type, ultraConstrained: ultra };
            expect(await onUnmeteredLink(), `${type} ${ultra}`).toBe(expected);
        }
    });

    it('keeps holding on mobile data and lets go when the device gets onto Wi-Fi', async () => {
        await db.upload.put(row('a'));
        const push = vi.fn();
        stop = initHeldUploads(push);
        await vi.waitFor(() => expect(network.listener).toBeDefined());

        network.listener!({ connectionType: 'CELLULAR', ultraConstrained: null });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((await db.upload.get('a'))?.state).toBe('held');
        expect(push).not.toHaveBeenCalled();

        network.listener!({ connectionType: 'WIFI', ultraConstrained: null });
        await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
        expect((await db.upload.get('a'))?.state).toBe('waiting');
    });

    it('lets go at once when the device is already on Wi-Fi', async () => {
        network.status = { connectionType: 'WIFI', ultraConstrained: null };
        await db.upload.put(row('a'));
        const push = vi.fn();
        stop = initHeldUploads(push);
        await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    });

    it('does not start the queue when nothing was held', async () => {
        const push = vi.fn();
        stop = initHeldUploads(push);
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        network.listener!({ connectionType: 'WIFI', ultraConstrained: null });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(push).not.toHaveBeenCalled();
    });

    it('stops listening when stopped', async () => {
        stop = initHeldUploads(vi.fn());
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        stop();
        await vi.waitFor(() => expect(network.removed).toBe(true));
    });
});
