/**
 * A sensor works out its frame centre from a ground height it assumes. Where the
 * terrain under the line of sight is far from that height, the centre is moved
 * along the line of sight to where it meets the terrain.
 *
 * Only the camera's position, the frame centre and the slant range (or frame
 * centre elevation) are used. The line between them is the line of sight whatever
 * height the sensor assumed, so no gimbal angle tags are needed
 */
import { sight, step, toCentre, type Sight } from './camera.ts';
import type { LngLat, Telemetry } from './klv.ts';

/** Heights further apart than this move the frame centre, and they have to come back closer to stop it */
const DISAGREE_M = 60;
const AGREE_M = 40;
/** A line of sight flatter than this meets the ground nowhere which can be trusted */
const MIN_DEPRESSION = 0.5 * Math.PI / 180;
const MAX_RANGE_M = 30000;
const SAMPLE_M = 25;
const MAX_SAMPLES = 1200;
const EARTH_RADIUS = 6371000;
/** How often the terrain is asked for while the camera moves, and while it stays put */
const LOOKUP_MS = 3000;
const RECHECK_MS = 30000;
/** The camera and what it looks at have to move this far to count as moved */
const MOVED_M = 100;

export type ProfileSample = { distance: number; elevation: number | null };

export type Profile = (from: LngLat, to: LngLat, samples: number) => Promise<ProfileSample[] | null>;

/**
 * - `ok`: the terrain was checked, or the answer is still to come
 * - `unchecked`: there is no terrain to check against, so positions may be far out
 * - `level`: the line of sight does not meet the ground, so nothing can be placed
 */
export type GroundStatus = 'ok' | 'unchecked' | 'level';

/** The line to ask the terrain for: from under the camera, out along the line of sight */
export function profileLine(line: Sight): { to: LngLat; samples: number } | undefined {
    const depression = Math.atan2(line.drop, line.distance);
    if (line.altitude === undefined || depression < MIN_DEPRESSION) return;

    // Far enough for ground below sea level
    const range = Math.min(MAX_RANGE_M, (line.altitude + 100) / Math.tan(depression));
    const [east, north] = toCentre(line);
    const scale = range / line.distance;

    return {
        to: step(line.sensor, east * scale, north * scale),
        samples: Math.max(2, Math.min(MAX_SAMPLES, Math.ceil(range / SAMPLE_M)))
    };
}

/** The terrain height where the line of sight first meets it, undefined if it never does */
export function meetGround(line: Sight, profile: ProfileSample[]): number | undefined {
    if (line.altitude === undefined) return;
    const fall = line.drop / line.distance;
    let above: { clear: number; elevation: number } | undefined;

    for (const { distance, elevation } of profile) {
        if (elevation === null) continue;
        // The earth curves away, which keeps the line higher above it
        const clear = line.altitude - distance * fall + distance ** 2 / (2 * EARTH_RADIUS) - elevation;
        if (clear <= 0) {
            if (!above) return elevation;
            const share = above.clear / (above.clear - clear);
            return above.elevation + (elevation - above.elevation) * share;
        }
        above = { clear, elevation };
    }

    return;
}

export default class Grounding {
    status: GroundStatus = 'ok';

    private readonly profile: Profile;
    /** Called when an answer from the terrain may change where things are */
    private readonly changed: () => void;
    /** Terrain height where the camera was last found to be looking */
    private height?: number;
    private moved = false;
    private asked?: { at: number; line: Sight };
    private asking = false;

    constructor(profile: Profile, changed: () => void = () => undefined) {
        this.profile = profile;
        this.changed = changed;
    }

    /**
     * The telemetry to place things with: as sent, or with the frame centre moved
     * onto the terrain where the sensor assumed a very different ground height
     */
    apply(telemetry: Telemetry, now = Date.now()): Telemetry {
        const line = sight(telemetry);
        if (!line) return telemetry;
        if (line.altitude === undefined) {
            // Without a height above sea level there is nothing to hold the terrain against
            this.status = 'unchecked';
            return telemetry;
        }

        if (this.due(line, now)) void this.lookUp(line, now);

        const height = this.height;
        if (height === undefined || height >= line.altitude) {
            this.moved = false;
            return telemetry;
        }

        const implied = line.altitude - line.drop;
        this.moved = Math.abs(implied - height) > (this.moved ? AGREE_M : DISAGREE_M);
        if (!this.moved) return telemetry;

        const scale = (line.altitude - height) / line.drop;
        const [east, north] = toCentre(line);

        return {
            ...telemetry,
            centre: step(line.sensor, east * scale, north * scale),
            centreElevation: height,
            slantRange: Math.hypot(line.distance, line.drop) * scale,
            // Worked out by the sensor from the wrong height, so worked out again from the new centre
            corners: undefined
        };
    }

    private due(line: Sight, now: number): boolean {
        if (this.asking) return false;
        if (!this.asked) return true;

        const since = now - this.asked.at;
        if (since < LOOKUP_MS) return false;

        const far = (a: LngLat, b: LngLat) => Math.hypot(...toCentre({ ...line, sensor: a, centre: b })) > MOVED_M;
        return since >= RECHECK_MS || far(this.asked.line.sensor, line.sensor) || far(this.asked.line.centre, line.centre);
    }

    private async lookUp(line: Sight, now: number): Promise<void> {
        this.asked = { at: now, line };

        const wanted = profileLine(line);
        if (!wanted) {
            this.settle('level');
            return;
        }

        this.asking = true;
        try {
            const profile = await this.profile(line.sensor, wanted.to, wanted.samples);
            if (!profile) {
                this.settle('unchecked');
                return;
            }
            const height = meetGround(line, profile);
            // Where the terrain has holes the line may have met ground which is not known
            const missed = profile.some((sample) => sample.elevation === null) ? 'unchecked' : 'level';
            this.settle(height === undefined ? missed : 'ok', height);
        } catch (err) {
            console.warn('Failed to check the terrain under a video', err);
            this.settle('unchecked');
        } finally {
            this.asking = false;
        }
    }

    private settle(status: GroundStatus, height?: number): void {
        this.status = status;
        this.height = height;
        this.changed();
    }
}
