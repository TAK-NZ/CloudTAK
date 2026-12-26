/**
 * The map's markers in a video's picture: follows the feed's telemetry and asks
 * the database which points the camera sees
 */
import { ref, shallowRef, computed, onUnmounted } from 'vue';
import { camera, drag, correctFootprint, pictureWidth, NO_CORRECTION, type Correction, type PicturePoint } from './camera.ts';
import type { Footprint, LngLat, Telemetry } from './klv.ts';
import Grounding, { type GroundStatus, type ProfileSample } from './ground.ts';
import { server } from '../../../std.ts';
import { SEARCH_REACH, type SightedPoint, type ViewedPoint } from './marker-layout.ts';
import { findOnMap, type FindMarkers } from './find-on-map.ts';
import { telemetryAt, type Sample } from './telemetry-history.ts';

/** A feed quiet for this long no longer says what the camera sees */
const TELEMETRY_STALE_MS = 10000;
/** Markers move even while the camera does not */
const REFRESH_MS = 500;
/** Never hold telemetry back longer than this to match the delay of the video */
const MAX_DELAY_MS = 2000;
/** While a video frame has placed the markers this recently, the frames set their pace */
const FRAME_DRIVEN_MS = 500;
/** Enough packets to reach back past the delay of the video */
const HISTORY = 100;

/** Terrain elevations along a line, from the server's terrain basemap */
async function terrainProfile(from: LngLat, to: LngLat, samples: number): Promise<ProfileSample[] | null> {
    const { data, error } = await server.POST('/api/search/terrain/profile', { body: { from, to, samples } });
    if (error) throw new Error(error.message);
    return data.profile;
}

export function useVideoMarkers(video: () => HTMLVideoElement | undefined, find: FindMarkers = findOnMap) {

    /** The feed says enough to place markers */
    const available = ref(false);
    const shown = ref(false);
    const aligning = ref(false);
    /** While aligning without a marker in view: which of the two taps is awaited */
    const picking = ref<'video' | 'map' | undefined>();
    /** Where in the picture the viewer tapped */
    const picked = shallowRef<PicturePoint | undefined>();
    /** Why the tap on the map could not be used */
    const pickProblem = ref<string | undefined>();
    /** When the viewer's alignment was made, undefined while there is none */
    const alignedAt = ref<number | undefined>();
    const now = ref(Date.now());

    /** The newest telemetry which matches the picture on screen */
    const live = shallowRef<Telemetry | undefined>();
    /** The telemetry of the frame held still while aligning */
    const held = shallowRef<Telemetry | undefined>();
    const sighted = shallowRef<SightedPoint[]>([]);
    const aspectRatio = ref<number | undefined>();

    const correction = shallowRef<Correction>(NO_CORRECTION);
    /** What the correction was when aligning started */
    const before = shallowRef<Correction>(NO_CORRECTION);

    /** How checking the frame centre against the terrain went */
    const ground = ref<GroundStatus>('ok');
    /** The markers went because the telemetry did */
    const lost = ref(false);
    /** There is no map to say where the markers are */
    const unanswered = ref(false);

    /** The telemetry behind `live`, before the terrain had its say */
    let sent: Telemetry | undefined;
    const grounding = new Grounding(terrainProfile, () => {
        ground.value = grounding.status;
        if (!sent) return;
        live.value = grounding.apply(sent);
        void refresh();
    });

    let stale: ReturnType<typeof setTimeout> | undefined;
    let refresher: ReturnType<typeof setInterval> | undefined;
    let pending = new Set<ReturnType<typeof setTimeout>>();
    let delay = 0;
    let asking = false;
    /** The video whose frames are being followed */
    let followed: HTMLVideoElement | undefined;
    /** When a video frame last placed the markers */
    let framed = -Infinity;
    let history: Sample[] = [];

    function aspect(): number | undefined {
        const element = video();
        return element?.videoWidth ? element.videoWidth / element.videoHeight : undefined;
    }

    function place(by: Correction): ViewedPoint[] {
        const telemetry = held.value ?? live.value;
        const project = telemetry && camera(telemetry, aspectRatio.value, by);
        // A line of sight which meets no ground says nothing about where anything on it is
        if (!project || ground.value === 'level') return [];
        return sighted.value.flatMap(({ id, callsign, icon, color, point }) => {
            const at = project(point);
            return at ? [{ id, callsign, icon, color, ...at }] : [];
        });
    }

    const points = computed(() => place(correction.value));
    /** Where the markers were before this alignment, to show how far they have moved */
    const ghosts = computed(() => aligning.value ? place(before.value) : []);

    /**
     * Follow the video frame by frame, where the browser tells: to place the markers
     * as each is shown, and to learn how long one takes from arriving to being shown
     */
    function followFrames(): void {
        const element = video();
        // The player replaces its video element when it recovers from an error
        if (!shown.value || !element?.requestVideoFrameCallback || element === followed) return;
        followed = element;

        const next = () => element.requestVideoFrameCallback((_now, frame) => {
            if (followed !== element) return;
            if (!shown.value) {
                followed = undefined;
                return;
            }
            if (frame.receiveTime !== undefined) {
                const latest = Math.min(Math.max(frame.expectedDisplayTime - frame.receiveTime, 0), MAX_DELAY_MS);
                delay = delay ? delay * 0.9 + latest * 0.1 : latest;
                placeAt(frame.receiveTime);
            }
            next();
        });
        next();
    }

    /** Place the markers by the telemetry which came with the frame now on screen */
    function placeAt(time: number): void {
        const telemetry = telemetryAt(history, time);
        if (!telemetry) return;

        framed = performance.now();
        for (const timer of pending) clearTimeout(timer);
        pending.clear();

        // Nothing has moved, as between the packets of a slow feed
        if (telemetry === sent) return;
        sent = telemetry;
        live.value = grounding.apply(telemetry);
        ground.value = grounding.status;
    }

    async function refresh(): Promise<void> {
        now.value = Date.now();
        const telemetry = held.value ?? live.value;
        if (!shown.value || !telemetry || asking) return;
        asking = true;
        try {
            aspectRatio.value = aspect() ?? aspectRatio.value;
            const found = await find(telemetry, aspectRatio.value, correction.value);
            if (!shown.value) return;
            unanswered.value = !found;
            sighted.value = found ?? [];
        } catch (err) {
            console.warn('Failed to find the markers in view', err);
        } finally {
            asking = false;
        }
    }

    function apply(next: Telemetry): void {
        sent = next;
        // Only a viewer who is using the positions is worth asking the terrain for
        live.value = shown.value ? grounding.apply(next) : next;
        ground.value = shown.value ? grounding.status : 'ok';
        lost.value = false;
        available.value = true;
        void refresh();
    }

    function onTelemetry(next: Telemetry): void {
        if (!camera(next, aspect())) return;

        clearTimeout(stale);
        stale = setTimeout(clear, TELEMETRY_STALE_MS);
        if (shown.value) {
            followFrames();
            history.push({ at: performance.now(), telemetry: next });
            if (history.length > HISTORY) history.shift();

            if (performance.now() - framed < FRAME_DRIVEN_MS) {
                lost.value = false;
                available.value = true;
                void refresh();
                return;
            }
        }

        // Without frames to go by: the video plays a little behind the telemetry that came with it
        if (!live.value || !delay) {
            apply(next);
            return;
        }
        const timer = setTimeout(() => {
            pending.delete(timer);
            apply(next);
        }, delay);
        pending.add(timer);
    }

    function setShown(value: boolean): void {
        if (!value) cancel();
        shown.value = value;
        lost.value = false;
        unanswered.value = false;
        clearInterval(refresher);
        sighted.value = [];
        if (!value) {
            history = [];
            framed = -Infinity;
            return;
        }
        refresher = setInterval(() => void refresh(), REFRESH_MS);
        followFrames();
        if (sent && live.value) apply(sent);
        void refresh();
    }

    function align(): void {
        if (aligning.value || !shown.value || !live.value) return;
        held.value = live.value;
        before.value = correction.value;
        aligning.value = true;
    }

    /** Move every marker by the way the pointer went, `from` and `to` in half pictures from the middle */
    function move(from: PicturePoint, to: PicturePoint): void {
        if (!held.value) return;
        correction.value = drag(held.value, aspectRatio.value, correction.value, from, to);
    }

    /** Line up a spot tapped in the picture with the same spot tapped on the map */
    function pick(): void {
        if (!held.value) return;
        picking.value = 'video';
        picked.value = undefined;
        pickProblem.value = undefined;
    }

    function pickVideo(at: PicturePoint): void {
        if (picking.value !== 'video') return;
        picked.value = at;
        picking.value = 'map';
    }

    function pickMap(point: LngLat): void {
        if (picking.value !== 'map' || !held.value || !picked.value) return;
        const at = camera(held.value, aspectRatio.value, correction.value)?.(point);
        if (!at || Math.max(Math.abs(at.x), Math.abs(at.y)) > SEARCH_REACH) {
            pickProblem.value = 'Too far from the picture. Tap the same spot.';
            return;
        }
        move(at, picked.value);
        endPick();
        void refresh();
    }

    function endPick(): void {
        picking.value = undefined;
        picked.value = undefined;
        pickProblem.value = undefined;
    }

    /** Where the camera of the frame held still was looking, and how much ground its picture spans */
    function lookingAt(): { centre: LngLat; width: number } | undefined {
        const width = held.value && pictureWidth(held.value);
        return width ? { centre: held.value!.centre!, width } : undefined;
    }

    function endAlign(): void {
        endPick();
        aligning.value = false;
        held.value = undefined;
        void refresh();
    }

    function done(): void {
        if (!aligning.value) return;
        const { right, down } = correction.value;
        if (!right && !down) {
            alignedAt.value = undefined;
        } else if (correction.value !== before.value) {
            alignedAt.value = Date.now();
            now.value = alignedAt.value;
        }
        endAlign();
    }

    function cancel(): void {
        if (!aligning.value) return;
        correction.value = before.value;
        endAlign();
    }

    /** Back to where the telemetry puts things. While aligning this can still be cancelled */
    function reset(): void {
        correction.value = NO_CORRECTION;
        if (!aligning.value) alignedAt.value = undefined;
        void refresh();
    }

    /** The telemetry for drawing the video on the map, its centre on the terrain if it is being shown there */
    function grounded(telemetry: Telemetry, onMap: boolean): Telemetry {
        return shown.value || onMap ? grounding.apply(telemetry) : telemetry;
    }

    /** A footprint moved by the viewer's alignment, so the video on the map moves with the markers */
    function corrected(footprint: Footprint, telemetry: Telemetry): Footprint {
        return correctFootprint(footprint, telemetry, correction.value, aspect());
    }

    /** The telemetry is gone. The viewer's choice to see markers, and their alignment, stay */
    function clear(): void {
        clearTimeout(stale);
        for (const timer of pending) clearTimeout(timer);
        pending = new Set();
        history = [];
        framed = -Infinity;
        lost.value = shown.value && available.value;
        sent = undefined;
        live.value = undefined;
        available.value = false;
    }

    onUnmounted(() => {
        setShown(false);
        clear();
    });

    return {
        available, shown, points, ghosts, aligning, alignedAt, now, picking, picked, pickProblem, ground, lost, unanswered, grounded,
        onTelemetry, setShown, clear, align, move, done, cancel, reset, corrected,
        pick, pickVideo, pickMap, endPick, lookingAt
    };
}
