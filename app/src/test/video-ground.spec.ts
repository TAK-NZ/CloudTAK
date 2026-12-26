import { describe, expect, it, vi } from 'vitest';
import Grounding, { meetGround, profileLine, type Profile } from '../components/util/video/ground.ts';
import { camera, sight } from '../components/util/video/camera.ts';
import type { LngLat, Telemetry } from '../components/util/video/klv.ts';

/** Packets of the public sample https://samples.ffmpeg.org/MPEG2/mpegts-klv/ "Day Flight.mpg" */

/** Looking at a lake where the terrain is near 587 m, still assuming the 700 m of where it looked before */
const LAKE: Telemetry = {
    sensor: [-110.10849413001374, 54.652355678683314],
    altitude: 1532.272831311513,
    centre: [-110.0949042989383, 54.67122828805411],
    centreElevation: -20.009155413138046,
    hfov: 26.669718471046007,
    vfov: 15.002059967956054,
    slantRange: 2423.952101362858,
};

/** Looking at a helipad near 700 m, its slant range implying 739 m although the positions are right */
const HELIPAD: Telemetry = {
    sensor: [-110.1685597701783, 54.681323284600545],
    altitude: 1532.272831311513,
    centre: [-110.0466381153309, 54.749123451648806],
    hfov: 0.3653009842069123,
    vfov: 0.20599679560540168,
    slantRange: 10928.624544974562,
};

/** Level ground at `height` metres all along the line */
function flat(height: number): Profile {
    return vi.fn(async (_from: LngLat, _to: LngLat, samples: number) => {
        return Array.from({ length: samples }, (_, i) => ({ distance: i * 25, elevation: height }));
    });
}

async function settled(grounding: Grounding, telemetry: Telemetry, now = 100000): Promise<Telemetry> {
    grounding.apply(telemetry, now);
    await new Promise((resolve) => setTimeout(resolve));
    return grounding.apply(telemetry, now);
}

function metres(a: LngLat, b: LngLat): number {
    return Math.hypot((a[0] - b[0]) * 64400, (a[1] - b[1]) * 111300);
}

describe('Grounding', () => {
    it('moves the frame centre along the line of sight to the terrain', async () => {
        const changed = vi.fn();
        const grounding = new Grounding(flat(587), changed);

        const moved = await settled(grounding, LAKE);

        expect(changed).toHaveBeenCalled();
        expect(grounding.status).toBe('ok');
        // About 300 m further from the camera, and the on-screen range seven seconds later was 2728 m
        expect(metres(moved.centre!, LAKE.centre!)).toBeGreaterThan(280);
        expect(metres(moved.centre!, LAKE.centre!)).toBeLessThan(330);
        expect(moved.slantRange).toBeCloseTo(2754, -1);
        expect(moved.centreElevation).toBe(587);
    });

    it('keeps the frame centre on the same line of sight', async () => {
        const moved = await settled(new Grounding(flat(587)), LAKE);
        const before = sight(LAKE)!;
        const after = sight(moved)!;

        expect(after.drop / after.distance).toBeCloseTo(before.drop / before.distance, 4);
        expect(camera(LAKE)!(moved.centre!)!.x).toBeCloseTo(0, 3);
    });

    it('leaves telemetry which the terrain roughly agrees with as it is', async () => {
        const grounding = new Grounding(flat(700));

        expect(await settled(grounding, HELIPAD)).toBe(HELIPAD);
    });

    it('starts moving above 60 m of disagreement and stops below 40 m', async () => {
        const implied = LAKE.altitude! - sight(LAKE)!.drop;
        let height = implied - 50;
        const grounding = new Grounding(async (from, to, samples) => flat(height)(from, to, samples));
        const at = async (terrain: number, now: number) => {
            height = terrain;
            return (await settled(grounding, LAKE, now)) !== LAKE;
        };

        expect(await at(implied - 50, 100000)).toBe(false);
        expect(await at(implied - 70, 200000)).toBe(true);
        expect(await at(implied - 50, 300000)).toBe(true);
        expect(await at(implied - 30, 400000)).toBe(false);
    });

    it('asks again only after a while, sooner once the camera has moved', async () => {
        const profile = flat(587);
        const grounding = new Grounding(profile);

        await settled(grounding, LAKE, 100000);
        await settled(grounding, LAKE, 110000);
        expect(profile).toHaveBeenCalledTimes(1);

        await settled(grounding, { ...LAKE, centre: [-110.08, 54.67] }, 114000);
        expect(profile).toHaveBeenCalledTimes(2);

        await settled(grounding, { ...LAKE, centre: [-110.08, 54.67] }, 150000);
        expect(profile).toHaveBeenCalledTimes(3);
    });

    it('says the positions are unchecked without terrain, or when asking for it fails', async () => {
        const none = new Grounding(async () => null);
        const failing = new Grounding(async () => { throw new Error('offline'); });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        expect(await settled(none, LAKE)).toBe(LAKE);
        expect(none.status).toBe('unchecked');
        expect(await settled(failing, LAKE)).toBe(LAKE);
        expect(failing.status).toBe('unchecked');
    });

    it('cannot check a feed which sends no altitude', () => {
        const grounding = new Grounding(flat(587));
        const telemetry = { ...LAKE, altitude: undefined };

        expect(grounding.apply(telemetry)).toBe(telemetry);
        expect(grounding.status).toBe('unchecked');
    });

    it('says when the line of sight meets no ground', async () => {
        const grounding = new Grounding(flat(-5000));

        await settled(grounding, LAKE);

        expect(grounding.status).toBe('level');
    });

    it('does not ask about a camera which is all but level', async () => {
        const profile = flat(587);
        const grounding = new Grounding(profile);

        // 16 km away and 30 m below
        await settled(grounding, { ...LAKE, centre: [-110.108, 54.8], slantRange: undefined, centreElevation: 1500 });

        expect(grounding.status).toBe('level');
        expect(profile).not.toHaveBeenCalled();
    });
});

describe('profileLine', () => {
    it('reaches from under the camera to where the line of sight is below sea level', () => {
        const line = sight(LAKE)!;
        const wanted = profileLine(line)!;

        expect(metres(wanted.to, LAKE.sensor!)).toBeGreaterThan(1532 / Math.tan(20.07 * Math.PI / 180));
        expect(wanted.samples).toBeLessThanOrEqual(1200);
    });
});

describe('meetGround', () => {
    it('finds the ground between two samples, on a slope', () => {
        const line = { sensor: [174, -41] as LngLat, centre: [174, -40.99] as LngLat, altitude: 1000, distance: 1000, drop: 500 };

        // The line is at 600 m after 800 m and at 500 m after 1000 m
        const height = meetGround(line, [{ distance: 800, elevation: 500 }, { distance: 1000, elevation: 600 }]);

        expect(height).toBeCloseTo(550, 0);
    });

    it('takes the near side of a hill rather than the ground beyond it', () => {
        const line = { sensor: [174, -41] as LngLat, centre: [174, -40.99] as LngLat, altitude: 1000, distance: 1000, drop: 500 };

        const height = meetGround(line, [
            { distance: 0, elevation: 100 },
            { distance: 600, elevation: 800 },
            { distance: 1000, elevation: 100 },
            { distance: 2000, elevation: 100 },
        ]);

        expect(height).toBeGreaterThan(600);
    });
});
