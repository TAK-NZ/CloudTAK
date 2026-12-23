/*
* Low-data mode (TAK-NZ/CloudTAK#354).
*
* One place that decides whether this device should use less data, and what that changes for the position
* reports. Everything else asks here instead of reading the network plugin.
*
* The setting is per device, not part of the profile, because it describes this device's link. "auto" follows
* what the operating system says about the network: Android's metered network with Data Saver, or a satellite
* or bandwidth-constrained network; iOS Low Data Mode. A metered connection alone (`isExpensive`) does not
* count, or every phone on mobile data would be in low-data mode.
*/

export type LowDataSetting = 'auto' | 'always' | 'never';

export const LOW_DATA_SETTINGS: readonly LowDataSetting[] = ['auto', 'always', 'never'];

export const DEFAULT_LOW_DATA_SETTING: LowDataSetting = 'auto';

/** The signals of `@capawesome/capacitor-network`; null means the platform does not report them */
export interface LinkSignals {
    constrained: boolean | null;
    ultraConstrained: boolean | null;
}

/** The position interval when the user has not chosen one (`tak_loc_freq`) */
export const DEFAULT_POSITION_INTERVAL_MS = 5_000;

/** Sent with the native location POSTs: how often the device reports, in milliseconds */
export const LOCATION_INTERVAL_HEADER = 'X-Location-Interval';

/** In low-data mode a position is reported at most this often, whatever the user chose */
export const LOW_DATA_MIN_POSITION_INTERVAL_MS = 30_000;

/** A position stays valid for at least this long */
export const MIN_SELF_STALE_MS = 60_000;

/** A position stays valid for this many intervals, so one lost report does not stale the user out */
export const SELF_STALE_INTERVALS = 3;

export function parseLowDataSetting(raw: string | null | undefined): LowDataSetting {
    return LOW_DATA_SETTINGS.find((s) => s === raw) ?? DEFAULT_LOW_DATA_SETTING;
}

/**
 * Why low-data mode is on. `ultra` is the platform's ultra-constrained signal: a satellite network, or on Android
 * a network the system reports as bandwidth-constrained, so it is shown as "satellite or constrained". `constrained`
 * is Data Saver or Low Data Mode. `setting` is the user's own choice with no signal from the network.
 */
export type LowDataReason = 'ultra' | 'constrained' | 'setting';

export function lowDataReason(setting: LowDataSetting, signals: LinkSignals): LowDataReason | null {
    if (setting === 'never') return null;
    if (signals.ultraConstrained === true) return 'ultra';
    if (signals.constrained === true) return 'constrained';
    return setting === 'always' ? 'setting' : null;
}

export function isLowData(setting: LowDataSetting, signals: LinkSignals): boolean {
    return lowDataReason(setting, signals) !== null;
}

/** What to tell the user when they ask why low-data mode is on */
export function lowDataReasonText(reason: LowDataReason): string {
    return {
        ultra: 'satellite or bandwidth-constrained network',
        constrained: 'Data Saver or Low Data Mode',
        setting: 'set in Settings',
    }[reason];
}

/** How often to report the position: the user's choice, but never faster than the floor in low-data mode */
export function positionIntervalMs(userMs: number | null | undefined, lowData: boolean): number {
    const chosen = typeof userMs === 'number' && Number.isFinite(userMs) && userMs > 0
        ? userMs
        : DEFAULT_POSITION_INTERVAL_MS;
    return lowData ? Math.max(chosen, LOW_DATA_MIN_POSITION_INTERVAL_MS) : chosen;
}

/** How long a position report stays valid on other people's maps */
export function selfStaleMs(intervalMs: number): number {
    return Math.max(MIN_SELF_STALE_MS, intervalMs * SELF_STALE_INTERVALS);
}

/**
 * Whether a transfer nobody asked for right now waits. In low-data mode the icon sets and the sprite refresh are held
 * back until the user taps "Update now" or the link is no longer constrained. A transfer the user started is never held.
 * Offline map downloads are always started by the user, so they do not come through here; the pack screen asks first.
 */
export function shouldDeferTransfer(lowData: boolean, userInitiated: boolean): boolean {
    return lowData && !userInitiated;
}
