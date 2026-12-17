import { describe, expect, it } from 'vitest';
import { nextZoom, zoomLevels } from './zoom-steps.ts';
describe('zoomLevels', () => {
    it('are 16, 18 and 20, and begin at the minimum zoom of a marker that has one', () => {
        expect(zoomLevels(16)).toEqual([16, 18, 20]);
        expect(zoomLevels(19)).toEqual([19, 20]);
        expect(zoomLevels(20)).toEqual([20]);
        expect(zoomLevels(14)).toEqual([14, 18, 20]);
    });
});
describe('nextZoom', () => {
    it('goes to 16 first, then 18, then 20, when the map stays on the marker', () => {
        let zoom = 11;
        const seen: number[] = [];
        for (let i = 0; i < 4; i++) {
            zoom = nextZoom({ current: zoom, centered: true });
            seen.push(zoom);
        }
        expect(seen).toEqual([16, 18, 20, 20]);
    });
    it('starts at 16 when the map is not on the marker, wherever it was', () => {
        for (const current of [3, 16, 18, 19.5, 22]) expect(nextZoom({ current, centered: false })).toBe(16);
    });
    it('goes to the next level above where the map is, even when the user zoomed by hand', () => {
        expect(nextZoom({ current: 17.2, centered: true })).toBe(18);
        expect(nextZoom({ current: 18.4, centered: true })).toBe(20);
        expect(nextZoom({ current: 21, centered: true })).toBe(20);
    });
    it('counts a zoom a hair short of a level as at it', () => {
        expect(nextZoom({ current: 15.95, centered: true })).toBe(18);
        expect(nextZoom({ current: 15.8, centered: true })).toBe(16);
        expect(nextZoom({ current: 19.95, centered: true })).toBe(20);
    });
    it('uses the minimum zoom of a marker as the first level', () => {
        expect(nextZoom({ current: 10, centered: true, first: 19 })).toBe(19);
        expect(nextZoom({ current: 19, centered: true, first: 19 })).toBe(20);
        expect(nextZoom({ current: 10, centered: false, first: 17 })).toBe(17);
        expect(nextZoom({ current: 17, centered: true, first: 17 })).toBe(18);
    });
});
