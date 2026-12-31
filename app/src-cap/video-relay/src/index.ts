import { registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export type RelayLink = 'waiting' | 'connecting' | 'connected' | 'reconnecting';

/** `replaced`: somebody else is publishing to the lease, and the relay has stopped sending */
export type RelayError = '' | 'unreachable' | 'refused' | 'format' | 'lost' | 'replaced';

/** What the relay reports once a second. */
export interface RelayStatus {
    running: boolean;
    /** The user stopped the relay from its notification */
    stoppedByUser?: boolean;
    /** The relay could not be started at all */
    startError?: string;
    source?: RelayLink;
    sourceError?: RelayError;
    server?: RelayLink;
    serverError?: RelayError;
    detail?: string;
    bitsPerSecond?: number;
    bytesSent?: number;
    telemetry?: 'unknown' | 'none' | 'klv' | 'klv-sync';
    telemetryPerSecond?: number;
    /** The drone marker: not asked for, no position yet, being sent, or refused */
    marker?: 'off' | 'waiting' | 'sending' | 'failed';
    markerError?: string;
    /** iOS: false without location permission, so that the relay only runs while the app is open */
    background?: boolean;
}

export interface VideoRelayPlugin {
    /** False on processors the relay is not built for */
    isSupported(): Promise<{ supported: boolean }>;
    /**
     * Pull from `source` (RTSP) and send to `destination` (SRT). Asks for the permissions it needs.
     * With `marker`, the drone's position from the telemetry is posted to `marker.url` natively
     */
    start(opts: { source: string; destination: string; marker?: { url: string; token: string } }): Promise<void>;
    /** Replace the token the drone marker is posted with, after the session was renewed */
    setToken(opts: { token: string }): Promise<void>;
    stop(): Promise<void>;
    /** The last report, or `{ running: false }` when the relay is not running */
    status(): Promise<RelayStatus>;
    addListener(eventName: 'status', handler: (status: RelayStatus) => void): Promise<PluginListenerHandle>;
}

export const VideoRelay = registerPlugin<VideoRelayPlugin>('VideoRelay');
