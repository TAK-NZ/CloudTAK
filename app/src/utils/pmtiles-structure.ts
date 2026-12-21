/*
* A quick look at the first bytes of a downloaded pack: is it a PMTiles archive of the kind the server described, and
* do the sections its header names fit inside the file? Cheap, and it catches a file that is not what was expected
* before the slow check of every byte.
*/

/** The order is the tile type byte of the PMTiles header, and the names are the ones the server reports */
export const TILE_TYPES = ['unknown', 'mvt', 'png', 'jpeg', 'webp', 'avif', 'mlt'] as const;

export const HEADER_BYTES = 127;

export type ExpectedPack = { size: number; tile_type: string; minzoom: number; maxzoom: number };

/** What is wrong with the file, or undefined when its header is as expected */
export function structureProblem(head: Uint8Array, expected: ExpectedPack): string | undefined {
    if (head.length < HEADER_BYTES) return 'The file is too short to be a map pack';
    if (new TextDecoder().decode(head.subarray(0, 7)) !== 'PMTiles') return 'The file is not a map pack';
    if (head[7] !== 3) return `The map pack is version ${head[7]}, not 3`;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const section = (at: number) => Number(view.getBigUint64(at, true)) + Number(view.getBigUint64(at + 8, true));
    // Root directory, metadata, leaf directories and tile data, each as offset then length
    for (const at of [8, 24, 40, 56]) {
        if (section(at) > expected.size) return 'The file is shorter than its header says';
    }
    const type = TILE_TYPES[head[99]] ?? 'unknown';
    if (type !== expected.tile_type) return `The map pack holds ${type} tiles, not ${expected.tile_type}`;
    if (head[100] !== expected.minzoom || head[101] !== expected.maxzoom) {
        return `The map pack covers zoom ${head[100]} to ${head[101]}, not ${expected.minzoom} to ${expected.maxzoom}`;
    }
    return undefined;
}
