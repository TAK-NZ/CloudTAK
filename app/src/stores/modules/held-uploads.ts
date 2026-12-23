/*
* Uploads that wait for Wi-Fi (TAK-NZ/CloudTAK#355).
*
* A large file chosen on a constrained link can be left for Wi-Fi. The row is `held`; this lets it go when the device is on
* Wi-Fi or a cable. The queue itself runs in the worker, which cannot see the network type.
*/
import { Network } from '@capawesome/capacitor-network';
import type { PluginListenerHandle } from '@capacitor/core';
import { db } from '../../database.ts';
import { canStartNow, describeLink } from '../../plugins/basemaps/offline-screen.ts';

/** Let go of every upload that waits for Wi-Fi. Returns how many there were */
export async function releaseHeldUploads(): Promise<number> {
    return await db.upload.where('state').equals('held').filter((row) => row.held === 'wifi').modify({ state: 'waiting', held: undefined });
}

/** Whether the device is on Wi-Fi or a cable right now */
export async function onUnmeteredLink(): Promise<boolean> {
    try {
        const status = await Network.getStatus();
        return canStartNow(describeLink(status.connectionType, status.ultraConstrained), true);
    } catch {
        return false;
    }
}

/**
 * Let held uploads go when the device gets onto Wi-Fi or a cable, and now if it already is. `push` starts the queue.
 * Returns the function that stops.
 */
export function initHeldUploads(push: () => void): () => void {
    const release = async (): Promise<void> => {
        if (await releaseHeldUploads()) push();
    };
    let handle: Promise<PluginListenerHandle> | undefined;
    void onUnmeteredLink().then((on) => on ? release() : undefined).catch((err) => console.warn('Failed to release the uploads waiting for Wi-Fi', err));
    try {
        handle = Network.addListener('networkStatusChange', (status) => {
            if (canStartNow(describeLink(status.connectionType, status.ultraConstrained), true)) void release();
        });
    } catch (err) {
        console.warn('Could not watch the network for uploads waiting for Wi-Fi', err);
    }
    return () => { void handle?.then((h) => h.remove()); };
}
