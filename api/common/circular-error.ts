import type CoT from '@tak-ps/node-cot';

/**
 * Write the accuracy of the user's own position, in metres, to `<point ce>`.
 *
 * CoTParser.from_geojson() copies any `properties.ce` there, and a phone can report 0 or a negative number for a fix it
 * cannot rate. Anything that is not an accuracy is written as 9999999, CoT's "unknown"
 */
export function setCircularError(cot: CoT, ce: unknown): void {
    cot.raw.event.point._attributes.ce = typeof ce === 'number' && ce > 0 && ce < 9_999_999 ? ce : 9999999;
}
