/**
 * TAK.NZ: relay a drone controller's video (Android and iOS apps).
 *
 * The native plugin pulls the controller's RTSP stream on the local network and sends it, with its
 * KLV telemetry, to a video lease as encrypted SRT. It also reports the drone's position from that
 * telemetry, which the server turns into a marker for the lease's channel. This store creates the
 * lease, or takes an existing one, optionally puts its read link on the position report, and cleans
 * up again. See app/src-cap/video-relay.
 */
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { Preferences } from '@capacitor/preferences';
import { Capacitor } from '@capacitor/core';
import { VideoRelay } from '@cloudtak/video-relay';
import type { RelayStatus } from '@cloudtak/video-relay';
import { server, stdurl, getRuntimeToken } from '../std.ts';
import { populateProtocolUrl, shareUrl } from '../components/util/video/protocol.ts';
import { useLivestreamStore } from '../plugins/videos/livestream.ts';
import { useSharingStore } from './sharing.ts';
import { useMapStore } from './map.ts';
import { useAppStore } from './app.ts';
import GroupManager from '../base/group.ts';
import type { VideoLease, VideoLeaseList } from '../types.ts';

/** Preferences: the running relay, so that it can be picked up or cleaned up after a restart */
export const SESSION_KEY = 'videoRelaySession';
/** Preferences: the controller address last used */
export const SOURCE_KEY = 'videoRelaySource';
/** Preferences: the channel last shared with */
export const CHANNEL_KEY = 'videoRelayChannel';

/** How long an expired lease is renewed for */
export const RENEW_SECONDS = 12 * 60 * 60;

export type RelayLease = VideoLeaseList['items'][number];

export interface RelayOptions {
    source: string;
    /**
     * Relay into this lease instead of a new one. Its name, sharing and expiry are its own, so
     * `name`, `duration`, `channel`, `publish` and `keep` then have no effect
     */
    leaseId?: number;
    name: string;
    /** Seconds until the lease expires */
    duration: number;
    /** Channel the lease is shared with */
    channel?: string;
    /** List the stream in the TAK Server video list, which needs a channel */
    publish: boolean;
    /** Put a drone marker on the map of the channel, from the telemetry. Needs a channel */
    droneMarker: boolean;
    /** Keep the lease when the relay stops */
    keep: boolean;
    /** Put the read link on the position report */
    showOnPosition: boolean;
}

export interface RelaySession {
    leaseId: number;
    name: string;
    source: string;
    keep: boolean;
    droneMarker: boolean;
    /** Set when the link was put on the position report */
    shareUrl?: string;
    started: number;
}

/** A final report of an earlier relay may arrive just after a start, and is ignored */
const START_GRACE_MS = 5000;
const WATCH_INTERVAL_MS = 2000;
/** Missed reports in a row, with the app in front, before the relay is taken to be gone */
const WATCH_MISSES = 3;

export const useVideoRelayStore = defineStore('video-relay', () => {
    const supported = ref(false);
    const starting = ref(false);
    const session = ref<RelaySession | undefined>();
    const lease = shallowRef<VideoLease | undefined>();
    const status = ref<RelayStatus>({ running: false });
    const error = ref<string | undefined>();

    const active = computed(() => !!session.value);

    let listening = false;
    let stopping: Promise<void> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    let misses = 0;

    /** Whether this app can relay at all: the Android or iOS app, built with the plugin */
    async function detect(): Promise<boolean> {
        // An updated web bundle can run inside a native app that predates the plugin
        if (!['android', 'ios'].includes(Capacitor.getPlatform()) || !Capacitor.isPluginAvailable('VideoRelay')) return false;
        try {
            supported.value = (await VideoRelay.isSupported()).supported;
        } catch (err) {
            console.warn('Failed to query the video relay', err);
        }
        return supported.value;
    }

    async function listen(): Promise<void> {
        if (listening) return;
        listening = true;
        await VideoRelay.addListener('status', onStatus);
    }

    function onStatus(next: RelayStatus): void {
        status.value = next;
        misses = 0;
        if (!session.value || stopping) return;

        if (next.serverError === 'replaced') {
            // the lease is in use: leave it to whoever has it now
            session.value = { ...session.value, keep: true };
            void stop('Somebody else is now sending to this lease, so this relay stopped');
            return;
        }
        if (next.running) return;

        if (next.stoppedByUser) {
            void stop();
        } else if (next.startError) {
            void stop(`The relay could not start: ${next.startError}`);
        } else if (Date.now() - session.value.started > START_GRACE_MS) {
            void stop('Android stopped the relay');
        }
    }

    /** Notice a relay that went away without a word, such as one whose process crashed */
    function startWatch(): void {
        stopWatch();
        misses = 0;
        watch = setInterval(async () => {
            const current = session.value;
            // reports are held back while the app is not in front
            if (!current || document.visibilityState !== 'visible' || Date.now() - current.started < START_GRACE_MS) {
                misses = 0;
                return;
            }
            const report = await VideoRelay.status();
            if (report.running) {
                misses = 0;
            } else if (++misses >= WATCH_MISSES && session.value === current) {
                await stop('The relay stopped unexpectedly');
            }
        }, WATCH_INTERVAL_MS);
    }

    function stopWatch(): void {
        if (watch) clearInterval(watch);
        watch = undefined;
    }

    /**
     * The leases this user can relay into: hosted ones they own, or which are shared with a channel
     * they can send to
     */
    async function publishableLeases(filter: string): Promise<RelayLease[]> {
        const res = await server.GET('/api/video/lease', {
            params: {
                query: { filter, expired: 'all', ephemeral: 'false', order: 'desc', sort: 'created', limit: 100, page: 0 }
            }
        });
        if (res.error) throw new Error(res.error.message);

        const username = await useAppStore().getUsername();
        const writable = new Set((await GroupManager.list({ direction: 'IN' })).map((group) => group.name));

        return res.data.items.filter((item) => {
            // a lease which pulls from somewhere else takes no video
            if (item.proxy !== null) return false;
            return item.username === username || (item.share && !!item.channel && writable.has(item.channel));
        });
    }

    /** An existing lease, renewed if it has expired, and fit to be published to */
    async function existingLease(id: number): Promise<VideoLease> {
        const found = await server.GET('/api/video/lease/{:lease}', {
            params: { path: { ':lease': id } }
        });
        if (found.error) throw new Error(found.error.message);
        let item = found.data;

        if (item.proxy !== null) throw new Error('This lease pulls from an external source, so it takes no video');
        // the server leaves the write login out for those who may only watch
        if (item.read_user && !item.stream_user) throw new Error('You cannot send video to this lease');

        if (item.expiration && +new Date(item.expiration) <= Date.now()) {
            const renewed = await server.PATCH('/api/video/lease/{:lease}', {
                params: { path: { ':lease': id } },
                body: { duration: RENEW_SECONDS }
            });
            if (renewed.error) throw new Error(renewed.error.message);
            item = renewed.data;
        }

        return item;
    }

    async function newLease(opts: RelayOptions): Promise<VideoLease> {
        const created = await server.POST('/api/video/lease', {
            body: {
                name: opts.name.trim() || 'Drone',
                ephemeral: false,
                duration: opts.duration,
                permanent: false,
                recording: false,
                publish: !!opts.channel && opts.publish,
                share: !!opts.channel,
                channel: opts.channel || null,
                secure: true,
                source_type: 'uas-rotor',
            }
        });
        if (created.error) throw new Error(created.error.message);
        return created.data;
    }

    async function lastSource(): Promise<string> {
        return (await Preferences.get({ key: SOURCE_KEY })).value || '';
    }

    async function lastChannel(): Promise<string> {
        return (await Preferences.get({ key: CHANNEL_KEY })).value || '';
    }

    /** The session token was renewed: the relay posts the drone marker with its own copy */
    async function updateToken(token: string): Promise<void> {
        if (!session.value?.droneMarker) return;
        await VideoRelay.setToken({ token });
    }

    async function deleteLease(id: number): Promise<void> {
        const res = await server.DELETE('/api/video/lease/{:lease}', {
            params: { path: { ':lease': id } }
        });
        if (res.error) console.warn('Failed to delete the relay lease', res.error.message);
    }

    /** Take the link off the position report and remove a lease that was not to be kept */
    async function cleanup(ended: RelaySession): Promise<void> {
        if (ended.shareUrl) {
            try {
                await useMapStore().worker.profile.setVideo(null);
            } catch (err) {
                console.warn('Failed to withdraw the relay from the position report', err);
            }
        }
        if (!ended.keep) {
            try {
                await deleteLease(ended.leaseId);
            } catch (err) {
                console.warn('Failed to delete the relay lease', err);
            }
        }
    }

    async function start(opts: RelayOptions): Promise<void> {
        if (active.value || starting.value) return;
        const source = opts.source.trim();
        if (opts.showOnPosition && useLivestreamStore().active) {
            throw new Error('Stop Go Live or turn off "Show on my position": your position carries one video at a time');
        }
        if (useSharingStore().paused) throw new Error('Resume sharing before you relay video');
        if (!/^rtsps?:\/\/\S+$/i.test(source)) throw new Error('Enter the controller address, which starts with rtsp://');

        starting.value = true;
        error.value = undefined;
        /** A lease made here, which has to go again if the relay does not start */
        let createdId: number | undefined;
        try {
            await listen();
            await Preferences.set({ key: SOURCE_KEY, value: source });

            const existing = opts.leaseId !== undefined;
            let target: VideoLease;
            if (opts.leaseId !== undefined) {
                target = await existingLease(opts.leaseId);
            } else {
                if (opts.channel) await Preferences.set({ key: CHANNEL_KEY, value: opts.channel });
                target = await newLease(opts);
                createdId = target.id;
            }

            const metadata = await server.GET('/api/video/lease/{:lease}/metadata', {
                params: { path: { ':lease': target.id } }
            });
            if (metadata.error) throw new Error(metadata.error.message);
            const { protocols } = metadata.data;
            if (!protocols.srt) throw new Error('The media server does not have SRT enabled');

            const destination = populateProtocolUrl(protocols.srt.url, {
                mode: 'publish',
                username: target.stream_user,
                password: target.stream_pass,
            });
            const link = opts.showOnPosition
                ? shareUrl(protocols, { username: target.read_user, password: target.read_pass })
                : undefined;

            const token = await getRuntimeToken();
            // the drone is shown to the channel of the lease
            const marker = opts.droneMarker && target.channel && token
                ? { url: stdurl(`/api/video/lease/${target.id}/drone`).toString(), token }
                : undefined;

            const next: RelaySession = {
                leaseId: target.id,
                name: target.name,
                source,
                // a lease which was there before is never removed
                keep: existing || opts.keep,
                droneMarker: !!marker,
                shareUrl: link,
                started: Date.now(),
            };
            // saved before the relay runs, so that a crash from here on still gets cleaned up
            await Preferences.set({ key: SESSION_KEY, value: JSON.stringify(next) });

            status.value = { running: true };
            await VideoRelay.start({ source, destination, ...(marker && { marker }) });

            lease.value = target;
            session.value = next;
            startWatch();
            if (link) await useMapStore().worker.profile.setVideo({ url: link });
        } catch (err) {
            if (session.value) {
                await stop();
            } else {
                await Preferences.remove({ key: SESSION_KEY });
                if (createdId !== undefined) await deleteLease(createdId);
                status.value = { running: false };
            }
            throw err;
        } finally {
            starting.value = false;
        }
    }

    async function stop(reason?: string): Promise<void> {
        if (stopping) return stopping;
        const ended = session.value;
        if (!ended) return;

        error.value = reason;
        stopping = (async () => {
            stopWatch();
            try {
                await VideoRelay.stop();
            } catch (err) {
                console.warn('Failed to stop the video relay', err);
            }
            await cleanup(ended);
            await Preferences.remove({ key: SESSION_KEY });
            session.value = undefined;
            lease.value = undefined;
            status.value = { running: false };
        })();
        try {
            await stopping;
        } finally {
            stopping = undefined;
        }
    }

    /**
     * Stop sending without calling the server, for a session that can no longer do so. What was
     * saved stays, and restore() cleans it up after the next sign in
     */
    async function halt(): Promise<void> {
        stopWatch();
        session.value = undefined;
        lease.value = undefined;
        status.value = { running: false };
        if (supported.value) await VideoRelay.stop();
    }

    /** After the app or its web view restarted: pick up a relay that still runs, or clean up after it */
    async function restore(): Promise<void> {
        if (session.value || !await detect()) return;
        const { value } = await Preferences.get({ key: SESSION_KEY });
        if (!value) return;

        let saved: RelaySession;
        try {
            saved = JSON.parse(value) as RelaySession;
        } catch {
            await Preferences.remove({ key: SESSION_KEY });
            return;
        }

        await listen();
        let report = await VideoRelay.status();
        if (!report.running) {
            // a running relay reports once a second
            await new Promise((resolve) => setTimeout(resolve, 2500));
            report = await VideoRelay.status();
        }

        session.value = saved;
        if (!report.running) {
            await stop();
            return;
        }

        status.value = report;
        startWatch();
        // the session may have been renewed while the app was away
        const token = await getRuntimeToken();
        if (token) await updateToken(token);
        const res = await server.GET('/api/video/lease/{:lease}', {
            params: { path: { ':lease': saved.leaseId } }
        });
        if (!res.error) lease.value = res.data;
        if (saved.shareUrl) await useMapStore().worker.profile.setVideo({ url: saved.shareUrl });
    }

    return {
        supported,
        starting,
        session,
        lease,
        status,
        error,
        active,
        detect,
        lastSource,
        lastChannel,
        publishableLeases,
        updateToken,
        start,
        stop,
        halt,
        restore,
    };
});
