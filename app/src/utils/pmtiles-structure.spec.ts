import { describe, it, expect } from 'vitest';
import { makePMTilesWithTiles } from '../test/pmtiles-fixture.ts';
import { structureProblem, HEADER_BYTES } from './pmtiles-structure.ts';

const archive = makePMTilesWithTiles([{ z: 0, x: 0, y: 0, data: Uint8Array.from([1, 2, 3]) }], { tileType: 1, minzoom: 0, maxzoom: 15 });
const expected = { size: archive.length, tile_type: 'mvt', minzoom: 0, maxzoom: 15 };

describe('structureProblem', () => {
    it('accepts a pack that is what the server described', () => {
        expect(structureProblem(archive.subarray(0, HEADER_BYTES), expected)).toBeUndefined();
    });

    it('refuses something that is not a pack, or is cut short', () => {
        expect(structureProblem(new Uint8Array(10), expected)).toContain('too short');
        expect(structureProblem(new Uint8Array(HEADER_BYTES), expected)).toContain('not a map pack');
        const bad = archive.slice(0, HEADER_BYTES);
        bad[7] = 2;
        expect(structureProblem(bad, expected)).toContain('version 2');
    });

    it('refuses a file shorter than its header says, as a truncated download is', () => {
        expect(structureProblem(archive.subarray(0, HEADER_BYTES), { ...expected, size: archive.length - 1 })).toContain('shorter');
    });

    it('refuses another kind of tile or another zoom range than the catalog gave', () => {
        expect(structureProblem(archive.subarray(0, HEADER_BYTES), { ...expected, tile_type: 'png' })).toContain('mvt tiles, not png');
        expect(structureProblem(archive.subarray(0, HEADER_BYTES), { ...expected, maxzoom: 14 })).toContain('zoom 0 to 15, not 0 to 14');
    });
});
