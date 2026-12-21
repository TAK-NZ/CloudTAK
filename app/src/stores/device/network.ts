import { ConnectionType, Network } from '@capawesome/capacitor-network';
import type { PluginListenerHandle } from '@capacitor/core';
import type { GetStatusResult } from '@capawesome/capacitor-network';
import { WorkerMessageType } from '../../utils/events.ts';
import type { WorkerMessage, NetworkChangeBody } from '../../utils/events.ts';
import { lowDataReason, parseLowDataSetting, DEFAULT_LOW_DATA_SETTING } from '../../utils/low-data.ts';
import type { LowDataSetting, LowDataReason } from '../../utils/low-data.ts';

/** Where this device keeps its low-data setting (TAK-NZ/CloudTAK#354) */
export const LOW_DATA_STORAGE_KEY = 'cloudtak-low-data';

function readLowDataSetting(): LowDataSetting {
    try {
        return parseLowDataSetting(globalThis.localStorage?.getItem(LOW_DATA_STORAGE_KEY));
    } catch {
        return DEFAULT_LOW_DATA_SETTING;
    }
}

/**
 * Network status exposed by `@capawesome/capacitor-network` 0.1.3.
 *
 * A connection, including validated public internet access, does not guarantee
 * that the configured TAK server is reachable.
 */
export class NetworkStatus {
    private online: boolean = navigator.onLine;
    private connectionType: ConnectionType = ConnectionType.Unknown;
    private constrained: boolean | null = null;
    private expensive: boolean | null = null;
    private ultraConstrained: boolean | null = null;
    private reachable: boolean | null = null;
    private listener: PluginListenerHandle | null = null;
    private lowDataChoice: LowDataSetting = readLowDataSetting();
    private lowReason: LowDataReason | null = lowDataReason(this.lowDataChoice, { constrained: null, ultraConstrained: null });
    private lowDataListeners = new Set<(on: boolean) => void>();
    private channel: BroadcastChannel | null = null;

    // General connection state

    get isOnline(): boolean {
        return this.online;
    }

    get type(): ConnectionType {
        return this.connectionType;
    }

    // Android and iOS connection conditions, with Web fallbacks

    /**
     * Android: metered network with background data restricted by Data Saver.
     * iOS: Low Data Mode. Web: `navigator.connection.saveData`, if available.
     */
    get isConstrained(): boolean | null {
        return this.constrained;
    }

    /**
     * Android: metered network. iOS: `NWPath.isExpensive`. Unsupported on Web.
     */
    get isExpensive(): boolean | null {
        return this.expensive;
    }

    /**
     * Conservative minimize-data signal, not proof of a satellite connection.
     * Android: satellite on 15+, or bandwidth-constrained when API 36 or
     * U Extensions 16 is available.
     * iOS: `NWPath.isUltraConstrained` on 26+. Unsupported on Web.
     */
    get isUltraConstrained(): boolean | null {
        return this.ultraConstrained;
    }

    // Low-data mode (TAK-NZ/CloudTAK#354)
    /** What the user chose for this device: follow the network, always on, or never */
    get lowDataSetting(): LowDataSetting {
        return this.lowDataChoice;
    }
    /** True when this device should use less data, from the setting and the network signals */
    get isLowData(): boolean {
        return this.lowReason !== null;
    }
    /** Why low-data mode is on, or null when it is off */
    get lowDataReason(): LowDataReason | null {
        return this.lowReason;
    }
    setLowDataSetting(setting: LowDataSetting): void {
        this.lowDataChoice = setting;
        try {
            globalThis.localStorage?.setItem(LOW_DATA_STORAGE_KEY, setting);
        } catch (err) {
            // The choice then lasts until the app is closed
            console.warn('Could not save the low-data setting', err);
        }
        if (this.refreshLowData()) this.broadcast();
    }
    /** Called with the new value each time low-data mode turns on or off */
    onLowDataChange(listener: (on: boolean) => void): () => void {
        this.lowDataListeners.add(listener);
        return () => {
            this.lowDataListeners.delete(listener);
        };
    }

    // Android-only connection conditions

    /**
     * Android-validated public internet access. Unsupported on iOS and Web.
     * This does not indicate whether the configured TAK server is reachable.
     */
    get isInternetReachable(): boolean | null {
        return this.reachable;
    }

    async init(): Promise<void> {
        if (!this.channel && typeof BroadcastChannel !== 'undefined') {
            this.channel = new BroadcastChannel('cloudtak');
        }

        const status = await Network.getStatus();
        this.update(status);
        this.broadcast();

        this.listener = await Network.addListener('networkStatusChange', (status) => {
            this.update(status);
        });
    }

    async destroy(): Promise<void> {
        if (this.listener) {
            await this.listener.remove();
            this.listener = null;
        }

        if (this.channel) {
            this.channel.close();
            this.channel = null;
        }
    }

    private broadcast(): void {
        if (!this.channel) return;

        this.channel.postMessage({
            type: WorkerMessageType.Network_Change,
            body: { online: this.online, lowData: this.lowReason !== null, lowDataReason: this.lowReason } satisfies NetworkChangeBody
        } satisfies WorkerMessage);
    }

    private update(status: GetStatusResult): void {
        const wasOnline = this.online;

        this.online = status.connected;
        this.connectionType = status.connectionType;
        this.constrained = status.constrained;
        this.expensive = status.expensive;
        this.ultraConstrained = status.ultraConstrained;
        this.reachable = status.internetReachable;

        const lowDataChanged = this.refreshLowData();
        if (this.online !== wasOnline || lowDataChanged) this.broadcast();
    }

    /** Recompute low-data mode. Returns true when it, or the reason for it, changed */
    private refreshLowData(): boolean {
        const before = this.lowReason;
        this.lowReason = lowDataReason(this.lowDataChoice, {
            constrained: this.constrained,
            ultraConstrained: this.ultraConstrained
        });
        if (this.lowReason === before) return false;
        // Listeners hear about the mode, not the reason
        if ((before === null) !== (this.lowReason === null)) {
            for (const listener of this.lowDataListeners) {
                try {
                    listener(this.lowReason !== null);
                } catch (err) {
                    console.error('Low-data listener failed', err);
                }
            }
        }
        return true;
    }
}
