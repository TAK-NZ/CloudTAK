/*
* "Offline maps only" (TAK-NZ/CloudTAK#318): a per-device setting that stops the basemap using the network for a
* basemap that has packs on the device. Off, the packs are used first and the network for the rest. On mobile data, it
* turns on by itself while the device is on a metered link (mobile data, satellite, a hotspot that says it is metered).
* Always, it is on whatever the link.
*
* It covers the basemap tiles and the basemap's own TileJSON, and nothing else: terrain, other overlays and the TAK
* traffic still use data.
*/
import { computed, ref, watch } from 'vue';
import { Network } from '@capawesome/capacitor-network';
import type { PluginListenerHandle } from '@capacitor/core';

export type OfflineOnlyMode = 'off' | 'mobile' | 'always';

export const OFFLINE_ONLY_KEY = 'cloudtak-offline-maps-only';

export const OFFLINE_ONLY_MODES: ReadonlyArray<OfflineOnlyMode> = ['off', 'mobile', 'always'];

export function parseOfflineOnlyMode(raw: string | null | undefined): OfflineOnlyMode {
    return OFFLINE_ONLY_MODES.find((mode) => mode === raw) ?? 'off';
}

/** What the network plugin says about the link, as far as this setting needs it */
export type LinkInfo = { connectionType?: string; expensive?: boolean | null; ultraConstrained?: boolean | null };

/** Mobile data, satellite, or a link the system calls metered. A link nobody can tell is not taken for metered */
export function isMeteredLink(link: LinkInfo): boolean {
    return link.connectionType === 'CELLULAR'
        || link.connectionType === 'SATELLITE'
        || link.ultraConstrained === true
        || link.expensive === true;
}

export function isOfflineOnlyActive(mode: OfflineOnlyMode, metered: boolean): boolean {
    return mode === 'always' || (mode === 'mobile' && metered);
}

function read(): OfflineOnlyMode {
    try {
        return parseOfflineOnlyMode(globalThis.localStorage?.getItem(OFFLINE_ONLY_KEY));
    } catch {
        return 'off';
    }
}

const mode = ref<OfflineOnlyMode>(read());
const metered = ref(false);

/** What the person chose on this device */
export const offlineOnlyMode = computed(() => mode.value);

/** Whether the basemap stays off the network right now */
export const offlineOnlyActive = computed(() => isOfflineOnlyActive(mode.value, metered.value));

/** Whether the device is on a metered link right now */
export const onMeteredLink = computed(() => metered.value);

export function setOfflineOnlyMode(next: OfflineOnlyMode): void {
    mode.value = next;
    try {
        globalThis.localStorage?.setItem(OFFLINE_ONLY_KEY, next);
    } catch (err) {
        // The choice then lasts until the app is closed
        console.warn('Could not save the Offline maps only setting', err);
    }
}

/**
 * Follow the link, so that the setting turns itself on and off over mobile data. `onChange` is called whenever the
 * basemap should be asked for its tiles again: when the setting turns on or off for any reason. Returns what stops it.
 */
export function watchOfflineOnly(onChange: () => void): () => void {
    let stopped = false;
    const apply = (link: LinkInfo) => {
        if (!stopped) metered.value = isMeteredLink(link);
    };
    Network.getStatus().then(apply).catch((err: unknown) => console.warn('Could not read the network status', err));
    const listener: Promise<PluginListenerHandle> = Network.addListener('networkStatusChange', apply);
    const stop = watch(offlineOnlyActive, onChange);
    return () => {
        stopped = true;
        stop();
        void listener.then((handle) => handle.remove());
    };
}
