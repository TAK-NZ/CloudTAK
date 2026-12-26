import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerVideoWall, askMap } from '../components/util/video/wall-markers.ts';
import { NO_CORRECTION } from '../components/util/video/camera.ts';
import type { Telemetry } from '../components/util/video/klv.ts';
import type { SightedPoint } from '../components/util/video/marker-layout.ts';

vi.mock('../stores/map.ts', () => ({ useMapStore: () => ({}) }));

const TELEMETRY: Telemetry = { sensor: [174, -41.01], centre: [174, -41], altitude: 500, hfov: 30, vfov: 17 };
const POST: SightedPoint = { id: 'post', callsign: 'Post', path: '/', point: [174, -41], icon: 'a-f-G' };
const IMAGE = { href: 'data:image/png;base64,AA==', width: 32, height: 24 };

const open: (() => void)[] = [];
afterEach(() => {
    for (const close of open.splice(0)) close();
});

/** A map tab, `null` for one which has no map to look at */
function mapTab(points: SightedPoint[] | null = [POST]) {
    const find = vi.fn(async () => points ?? undefined);
    const image = vi.fn(() => IMAGE);
    const close = answerVideoWall(find, image);
    open.push(close);
    return { find, image, close };
}

/** A video on the wall */
function wall() {
    const asking = askMap();
    open.push(asking.close);
    return {
        ...asking,
        ask: () => asking.find(TELEMETRY, 16 / 9, NO_CORRECTION)
    };
}

/** Long enough that the last answer is not used again */
const later = () => new Promise((resolve) => setTimeout(resolve, 450));

describe('Video Wall markers', () => {
    it('gets the points and the pictures of their icons from a map tab', async () => {
        const map = mapTab([POST, { ...POST, id: 'other' }]);
        const video = wall();

        expect((await video.ask())?.map((p) => p.id)).toEqual(['post', 'other']);
        expect(video.image('a-f-G')).toEqual(IMAGE);
        expect(map.find).toHaveBeenCalledWith(TELEMETRY, 16 / 9, NO_CORRECTION);
        // One picture for an icon two points share
        expect(map.image).toHaveBeenCalledTimes(1);
    });

    it('uses an answer for a moment rather than asking for every telemetry packet', async () => {
        const map = mapTab();
        const video = wall();

        await video.ask();
        await video.ask();
        expect(map.find).toHaveBeenCalledTimes(1);

        await later();
        await video.ask();
        expect(map.find).toHaveBeenCalledTimes(2);
    });

    it('keeps to one of two map tabs, and moves to the other when that one closes', async () => {
        const tabs = [mapTab(), mapTab()];
        const video = wall();

        await video.ask();
        await later();
        const first = tabs.findIndex((tab) => tab.find.mock.calls.length === 1);
        tabs[0].find.mockClear();
        tabs[1].find.mockClear();

        await video.ask();
        expect(tabs[first].find).toHaveBeenCalledTimes(1);
        expect(tabs[1 - first].find).not.toHaveBeenCalled();

        tabs[first].close();
        await later();
        expect((await video.ask())?.map((p) => p.id)).toEqual(['post']);
        expect(tabs[1 - first].find).toHaveBeenCalledTimes(1);
    }, 10000);

    it('says so when no map tab is open', async () => {
        const video = wall();
        expect(await video.ask()).toBeUndefined();
    }, 10000);

    it('takes no answer from a map which is not ready', async () => {
        mapTab(null);
        const notReady = vi.fn(async () => {
            throw new Error('Map is not loaded');
        });
        open.push(answerVideoWall(notReady, () => undefined));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const video = wall();

        expect(await video.ask()).toBeUndefined();
        expect(notReady).toHaveBeenCalled();
        vi.restoreAllMocks();
    }, 10000);
});
