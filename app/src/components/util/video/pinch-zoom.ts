/**
 * Pinch to zoom and drag to pan a picture which is letterboxed in its box
 */
import { ref, type Ref } from 'vue';

/** `x` and `y` move the picture, in pixels from centred */
export type Zoom = { scale: number; x: number; y: number };
export type Size = { width: number; height: number };
/** Pixels from the middle of the box */
export type Point = { x: number; y: number };

export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 5;

/** The size a picture of this shape is drawn at, fitted inside the box */
export function fitted(box: Size, aspect: number): Size {
    const width = Math.min(box.width, box.height * aspect);
    return { width, height: width / aspect };
}

function middle(points: Point[]): Point {
    return {
        x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
        y: points.reduce((sum, p) => sum + p.y, 0) / points.length
    };
}

function spread(points: Point[]): number {
    const centre = middle(points);
    return points.reduce((sum, p) => sum + Math.hypot(p.x - centre.x, p.y - centre.y), 0) / points.length;
}

/**
 * The zoom after the fingers moved from `from` to `to`: what was under the
 * middle of them stays there, and the picture never leaves a gap at an edge it
 * can cover
 */
export function moved(zoom: Zoom, from: Point[], to: Point[], box: Size, picture: Size): Zoom {
    const before = spread(from);
    const stretch = from.length > 1 && before > 0 ? spread(to) / before : 1;
    const scale = Math.min(Math.max(zoom.scale * stretch, 1), MAX_ZOOM);
    const factor = scale / zoom.scale;
    const [a, b] = [middle(from), middle(to)];

    const within = (value: number, size: number, room: number): number => {
        const reach = Math.max((size * scale - room) / 2, 0);
        return Math.min(Math.max(value, -reach), reach) || 0;
    };

    return {
        scale,
        x: within(b.x - factor * (a.x - zoom.x), picture.width, box.width),
        y: within(b.y - factor * (a.y - zoom.y), picture.height, box.height)
    };
}

/**
 * Pointer handlers for the box the picture sits in
 *
 * @param enabled whether a finger on the picture is free to zoom and pan it
 * @param aspect the shape of the picture, width over height
 */
export function usePinchZoom(enabled: () => boolean, aspect: () => number | undefined): {
    zoom: Ref<Zoom>;
    reset: () => void;
    down: (event: PointerEvent) => void;
    move: (event: PointerEvent) => void;
    up: (event: PointerEvent) => void;
} {
    const zoom = ref<Zoom>(NO_ZOOM);
    const pointers = new Map<number, Point>();

    function position(event: PointerEvent): { at: Point; box: Size } {
        const box = (event.currentTarget as Element).getBoundingClientRect();
        return {
            at: {
                x: event.clientX - box.left - box.width / 2,
                y: event.clientY - box.top - box.height / 2
            },
            box
        };
    }

    return {
        zoom,
        reset(): void {
            pointers.clear();
            zoom.value = NO_ZOOM;
        },
        down(event: PointerEvent): void {
            if (!enabled()) return;
            // A lift which was never reported would otherwise count as a second finger for good
            if (event.isPrimary) pointers.clear();
            pointers.set(event.pointerId, position(event).at);
        },
        move(event: PointerEvent): void {
            if (!pointers.has(event.pointerId) || !enabled()) return;
            const { at, box } = position(event);
            const from = [...pointers.values()];
            pointers.set(event.pointerId, at);
            const shape = aspect();
            if (!shape) return;
            zoom.value = moved(zoom.value, from, [...pointers.values()], box, fitted(box, shape));
        },
        up(event: PointerEvent): void {
            pointers.delete(event.pointerId);
        }
    };
}
