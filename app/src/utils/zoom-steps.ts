/**
 * Zoom To on a marker goes closer each time it is pressed: the level the app has always used (16, or the marker's own minimum
 * zoom), then 18, then 20, and stays at 20. It starts again at the first level when the map is not on the marker any more
 */
export const ZOOM_STEPS = [18, 20];
/** How far from the middle of the map, in pixels, the marker can be for the map to count as being on it */
export const CENTERED_PX = 40;
/** A zoom this close to a step counts as being at it, as a pinch never stops at exactly 16 */
const NEAR = 0.1;
/** The levels for a marker, whose first level is the one it has always had */
export function zoomLevels(first: number): number[] {
    return [first, ...ZOOM_STEPS.filter((s) => s > first)];
}
/**
 * The zoom to go to. When the map is not on the marker it is the first level, wherever the map was. When it is, it is the next level
 * above the one the map is at, and the last level when the map is there already
 */
export function nextZoom(opts: { current: number; centered: boolean; first?: number }): number {
    const levels = zoomLevels(opts.first ?? 16);
    if (!opts.centered) return levels[0];
    return levels.find((level) => opts.current < level - NEAR) ?? levels[levels.length - 1];
}
