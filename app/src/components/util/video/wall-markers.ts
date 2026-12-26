/**
 * Markers for the Video Wall. The wall is a tab of its own with no map, so it
 * asks a map tab of this browser what is in view, and for the pictures of the icons
 */
import type { Correction } from './camera.ts';
import type { Telemetry } from './klv.ts';
import type { MarkerImage, SightedPoint } from './marker-layout.ts';
import type { FindMarkers } from './find-on-map.ts';

export const WALL_MARKERS_CHANNEL = 'cloudtak-video-wall-markers';

/** A map tab which has not answered in this long is taken not to be there */
const ANSWER_MS = 2000;
/** An answer is used for this long, telemetry arrives far more often */
const FRESH_MS = 400;

type Ask = {
    type: 'ask';
    id: string;
    /** The map tab which answered last, so that two of them do not take turns */
    to?: string;
    telemetry: Telemetry;
    aspect: number | undefined;
    correction: Correction;
};

type Answer = {
    type: 'answer';
    id: string;
    from: string;
    points: SightedPoint[];
    images: Record<string, MarkerImage>;
};

/**
 * Answer the Video Wall from this tab's map
 *
 * @returns a function which stops answering
 */
export function answerVideoWall(
    find: FindMarkers,
    image: (id: string) => MarkerImage | undefined
): () => void {
    const tab = crypto.randomUUID();
    const channel = new BroadcastChannel(WALL_MARKERS_CHANNEL);

    channel.onmessage = async ({ data }: MessageEvent<Ask | Answer>) => {
        if (data.type !== 'ask' || (data.to && data.to !== tab)) return;

        try {
            const points = await find(data.telemetry, data.aspect, data.correction);
            if (!points) return;

            const images: Answer['images'] = {};
            for (const { icon } of points) {
                if (!icon || images[icon]) continue;
                const drawn = image(icon);
                if (drawn) images[icon] = drawn;
            }

            channel.postMessage({ type: 'answer', id: data.id, from: tab, points, images } satisfies Answer);
        } catch (err) {
            // A map which is still starting up, or being torn down
            console.warn('Failed to find markers for the Video Wall', err);
        }
    };

    return () => channel.close();
}

/** The wall's side: one for each video */
export function askMap(): {
    find: FindMarkers;
    image: (id: string) => MarkerImage | undefined;
    close: () => void;
} {
    const channel = new BroadcastChannel(WALL_MARKERS_CHANNEL);
    const waiting = new Map<string, (answer?: Answer) => void>();
    const images = new Map<string, MarkerImage>();
    let tab: string | undefined;
    let last: { at: number; points: SightedPoint[] } | undefined;

    channel.onmessage = ({ data }: MessageEvent<Ask | Answer>) => {
        if (data.type === 'answer') waiting.get(data.id)?.(data);
    };

    function ask(query: Pick<Ask, 'telemetry' | 'aspect' | 'correction'>): Promise<Answer | undefined> {
        return new Promise((resolve) => {
            const id = crypto.randomUUID();
            const settle = (answer?: Answer) => {
                clearTimeout(timer);
                waiting.delete(id);
                resolve(answer);
            };
            const timer = setTimeout(settle, ANSWER_MS);
            waiting.set(id, settle);
            channel.postMessage({ type: 'ask', id, to: tab, ...query } satisfies Ask);
        });
    }

    const find: FindMarkers = async (telemetry, aspect, correction) => {
        if (last && Date.now() - last.at < FRESH_MS) return last.points;

        let answer = await ask({ telemetry, aspect, correction });
        // The tab which answered before may have been closed while another is open
        if (!answer && tab) {
            tab = undefined;
            answer = await ask({ telemetry, aspect, correction });
        }

        if (!answer) {
            last = undefined;
            return;
        }

        tab = answer.from;
        for (const [id, image] of Object.entries(answer.images)) images.set(id, image);
        last = { at: Date.now(), points: answer.points };
        return answer.points;
    };

    return {
        find,
        image: (id) => images.get(id),
        close: () => {
            for (const settle of [...waiting.values()]) settle();
            channel.close();
        }
    };
}
