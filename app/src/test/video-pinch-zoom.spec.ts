import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, NO_ZOOM, fitted, moved, usePinchZoom } from '../components/util/video/pinch-zoom.ts';

// A phone held upright: the picture is a band across the middle of a tall box
const box = { width: 400, height: 800 };
const picture = { width: 400, height: 225 };

describe('fitted', () => {
    it('is as wide as a tall box, and as tall as a wide one', () => {
        expect(fitted(box, 16 / 9)).toEqual(picture);
        expect(fitted({ width: 800, height: 225 }, 16 / 9)).toEqual(picture);
    });
});

describe('pinching a video', () => {
    it('keeps what is between the fingers between them', () => {
        const zoom = moved(NO_ZOOM, [{ x: 40, y: 0 }, { x: 60, y: 0 }], [{ x: 30, y: 0 }, { x: 70, y: 0 }], box, picture);

        expect(zoom.scale).toBe(2);
        // The point 50 right of the middle was there before, and still is
        expect(50 * zoom.scale + zoom.x).toBe(50);
    });

    it('stops at the largest zoom, and never shrinks below the whole picture', () => {
        const apart = [{ x: -100, y: 0 }, { x: 100, y: 0 }];
        const together = [{ x: -1, y: 0 }, { x: 1, y: 0 }];

        expect(moved(NO_ZOOM, together, apart, box, picture).scale).toBe(MAX_ZOOM);
        expect(moved({ scale: 2, x: 50, y: 0 }, apart, together, box, picture)).toEqual(NO_ZOOM);
    });

    it('pans no further than the edge of the picture', () => {
        const zoom = moved({ scale: 2, x: 0, y: 0 }, [{ x: 0, y: 0 }], [{ x: 1000, y: 1000 }], box, picture);

        expect(zoom.x).toBe(200);
        // Twice as tall is still shorter than the box, so it stays in the middle
        expect(zoom.y).toBe(0);
    });

    it('does not move a picture which is not zoomed', () => {
        expect(moved(NO_ZOOM, [{ x: 0, y: 0 }], [{ x: 30, y: 30 }], box, picture)).toEqual(NO_ZOOM);
    });
});

describe('usePinchZoom', () => {
    const pointer = (id: number, x: number, y: number, isPrimary = false) => ({
        pointerId: id,
        isPrimary,
        clientX: x,
        clientY: y,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, ...box }) }
    }) as unknown as PointerEvent;

    function spreadFingers(pinch: ReturnType<typeof usePinchZoom>): void {
        pinch.down(pointer(1, 190, 400, true));
        pinch.down(pointer(2, 210, 400));
        pinch.move(pointer(1, 170, 400, true));
        pinch.move(pointer(2, 230, 400));
    }

    it('zooms with two fingers', () => {
        const pinch = usePinchZoom(() => true, () => 16 / 9);
        spreadFingers(pinch);
        expect(pinch.zoom.value.scale).toBeCloseTo(3);
    });

    it('leaves the picture alone while it is not allowed', () => {
        const pinch = usePinchZoom(() => false, () => 16 / 9);
        spreadFingers(pinch);
        expect(pinch.zoom.value).toEqual(NO_ZOOM);
    });

    it('forgets a finger whose lift was never reported', () => {
        const pinch = usePinchZoom(() => true, () => 16 / 9);
        pinch.down(pointer(1, 100, 400, true));
        pinch.down(pointer(2, 200, 400, true));
        pinch.move(pointer(2, 300, 400, true));
        expect(pinch.zoom.value).toEqual(NO_ZOOM);
    });
});
