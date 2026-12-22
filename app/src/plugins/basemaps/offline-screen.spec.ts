import { describe, it, expect } from 'vitest';
import {
    SATELLITE_BYTES_PER_SECOND,
    arrange,
    canStartNow,
    catalogFromDevice,
    contains,
    describeLink,
    formatDuration,
    installedBytes,
    linkLabel,
    secondsLeft,
    sortByName,
} from './offline-screen.ts';
import { packBytes } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';
import type { DBOfflinePack } from '../../database.ts';

function pack(tileset: string, group: string, bounds: Array<number>, over: Partial<OfflinePack> = {}): OfflinePack {
    return {
        tileset, label: tileset, group, available: true, size: 100, updated: null, source_date: '2026-12-01', sha256: null,
        tile_type: 'mvt', bounds, minzoom: 0, maxzoom: 15, layers: [], ...over,
    };
}

const NORTH = pack('north', 'Islands', [172.5, -41.8, 178.9, -34.2]);
const SOUTH = pack('south', 'Islands', [165.5, -47.8, 174.6, -40.1]);
const AUCKLAND = pack('auckland', 'Regions', [173.7, -37.5, 176.1, -35.6]);
const WELLINGTON = pack('wellington', 'Regions', [174.5, -41.8, 176.4, -40.5]);
const NELSON = pack('nelson', 'Regions', [171.9, -42.5, 173.7, -40.1]);
const WEST = pack('west', 'Regions', [167.9, -44.6, 172.8, -40.6]);
const ALL = [NORTH, SOUTH, AUCKLAND, WELLINGTON, NELSON, WEST];

describe('arrange', () => {
    it('lists everything by group while nothing is on the device', () => {
        const sections = arrange(ALL, new Set(), new Set());
        expect(sections.map((s) => s.group)).toEqual(['Islands', 'Regions']);
        expect(sections[1].rows.every((row) => row.kind === 'pack')).toBe(true);
    });

    it('folds the regions of an installed island into one row at the end of their group', () => {
        const sections = arrange(ALL, new Set(['south']), new Set());
        const regions = sections.find((s) => s.group === 'Regions')!.rows;
        expect(regions.map((row) => row.kind)).toEqual(['pack', 'pack', 'covered']);
        const covered = regions[2];
        expect(covered.kind === 'covered' && covered.by.tileset).toBe('south');
        expect(covered.kind === 'covered' && covered.packs.map((p) => p.tileset)).toEqual(['nelson', 'west']);
    });

    it('keeps a region that is installed or downloading itself', () => {
        const sections = arrange(ALL, new Set(['north', 'auckland']), new Set(['wellington']));
        const regions = sections.find((s) => s.group === 'Regions')!.rows;
        expect(regions.filter((row) => row.kind === 'covered')).toHaveLength(0);
        expect(regions).toHaveLength(4);
    });

    it('does not fold a region that reaches outside the island', () => {
        const sections = arrange([NORTH, NELSON], new Set(['north']), new Set());
        expect(sections.flatMap((s) => s.rows).some((row) => row.kind === 'covered')).toBe(false);
    });

    it('folds under the smallest installed pack that holds the region', () => {
        const middle = pack('middle', 'Islands', [173, -38, 177, -35]);
        const sections = arrange([NORTH, middle, AUCKLAND], new Set(['north', 'middle']), new Set());
        const row = sections.flatMap((s) => s.rows).find((r) => r.kind === 'covered');
        expect(row?.kind === 'covered' && row.by.tileset).toBe('middle');
    });

    it('leaves out a pack whose tileset is gone', () => {
        const sections = arrange([pack('gone', 'Islands', [0, 0, 1, 1], { available: false })], new Set(), new Set());
        expect(sections).toEqual([]);
    });
});

describe('contains', () => {
    it('allows a little slack for rounding', () => {
        expect(contains([0, 0, 10, 10], [0.05, -0.05, 10, 10])).toBe(true);
        expect(contains([0, 0, 10, 10], [-1, 0, 10, 10])).toBe(false);
    });
});

describe('time', () => {
    it('formats durations', () => {
        expect(formatDuration(20)).toBe('1 min');
        expect(formatDuration(540)).toBe('9 min');
        expect(formatDuration(2 * 3600 + 11 * 60)).toBe('2 h 11 min');
        expect(formatDuration(12 * 3600 + 28 * 60)).toBe('12 h 28 min');
        expect(formatDuration(52 * 3600)).toBe('2 d 4 h');
    });

    it('estimates what is left from progress since first seen', () => {
        expect(secondsLeft(0.5, { at: 0, progress: 0.25 }, 10_000)).toBe(20);
        expect(secondsLeft(0.5, { at: 0, progress: 0.5 }, 10_000)).toBeUndefined();
        expect(secondsLeft(0.5, { at: 0, progress: 0.25 }, 1_000)).toBeUndefined();
    });

    it('takes 12 h 28 min to fetch the North Island over satellite', () => {
        expect(formatDuration(1401908806 / SATELLITE_BYTES_PER_SECOND)).toBe('12 h 28 min');
    });
});

describe('link', () => {
    it('knows a satellite link from the type or the constrained flag, and gives it a rate', () => {
        expect(describeLink('SATELLITE', null)).toEqual({ kind: 'satellite', slowRate: SATELLITE_BYTES_PER_SECOND });
        expect(describeLink('CELLULAR', true).kind).toBe('satellite');
    });

    it('shows times on other links only when the measured speed is low', () => {
        expect(describeLink('WIFI', null, { downlink: 20 })).toEqual({ kind: 'wifi', slowRate: undefined });
        expect(describeLink('CELLULAR', null, { downlink: 0.5 })).toEqual({ kind: 'cellular', slowRate: 62_500 });
        expect(describeLink('WIFI', null).slowRate).toBeUndefined();
    });

    it('labels the link', () => {
        expect(linkLabel(describeLink('WIFI', null))).toBe('Connected over Wi-Fi');
        expect(linkLabel(describeLink('NONE', null))).toBe('Not connected');
    });

    it('starts a download unless Wi-Fi only is on and the link is not Wi-Fi, or there is no link', () => {
        expect(canStartNow(describeLink('WIFI', null), true)).toBe(true);
        expect(canStartNow(describeLink('CELLULAR', null), true)).toBe(false);
        expect(canStartNow(describeLink('CELLULAR', null), false)).toBe(true);
        expect(canStartNow(describeLink('NONE', null), false)).toBe(false);
    });
});

describe('device', () => {
    const row = (id: string, over: Partial<DBOfflinePack> = {}): DBOfflinePack => ({
        id, basemap: 48, basemap_name: 'LINZ', tileset: id, label: id.toUpperCase(), group: 'Islands', size: 100, sha256: null,
        source_date: '2026-12-01', tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 15, layers: [], state: 'complete',
        started: 1, installed: 1, ...over,
    });

    it('adds up the finished packs only', () => {
        expect(installedBytes([row('a'), row('b', { size: 50 }), row('c', { state: 'pending', size: 999 })])).toBe(150);
    });

    it('rebuilds a catalog from the packs on the device', () => {
        const [item] = catalogFromDevice([row('a'), row('b'), row('c', { state: 'pending' }), row('d', { basemap: 7, basemap_name: 'Topo50', tile_type: 'png' })].slice(0, 3));
        expect(item).toMatchObject({ id: 48, name: 'LINZ', type: 'vector' });
        expect(item.packs.map((p) => p.tileset)).toEqual(['a', 'b']);
        expect(catalogFromDevice([row('d', { basemap: 7, tile_type: 'png' })])[0].type).toBe('raster');
    });
});

describe('device catalog of terrain packs', () => {
    it('keeps the type of the basemap the pack was downloaded for, so an elevation pack is not taken for a raster map', () => {
        const row = {
            id: 'pack-t-elev', basemap: 37, basemap_name: 'LINZ Elevation', basemap_type: 'raster-dem', tileset: 'elev', label: 'NZ', group: '',
            size: 100, sha256: null, source_date: '2026-12-22', tile_type: 'png', bounds: [0, 0, 1, 1] as [number, number, number, number],
            minzoom: 0, maxzoom: 12, layers: [], state: 'complete' as const, started: 1, installed: 1,
        };
        expect(catalogFromDevice([row])[0]).toMatchObject({ id: 37, name: 'LINZ Elevation', type: 'raster-dem' });
        expect(catalogFromDevice([{ ...row, basemap_type: undefined }])[0].type).toBe('raster');
    });
});
describe('device catalog of shared packs', () => {
    const row = (id: string, over: Partial<DBOfflinePack> = {}): DBOfflinePack => ({
        id, basemap: 48, basemap_name: 'LINZ', tileset: id, label: id.toUpperCase(), group: 'Islands', size: 100, sha256: null,
        source_date: '2026-12-01', tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 15, layers: [], state: 'complete',
        started: 1, installed: 1, ...over,
    });
    it('lists a pack under every basemap it serves, named where the device knows the name', () => {
        const items = catalogFromDevice([
            row('a', { basemaps: [48, 7] }),
            row('b', { basemap: 7, basemap_name: 'Topo50', basemaps: [7] }),
            row('c', { basemaps: [48, 99] }),
        ]);
        const by = (id: number) => items.find((item) => item.id === id)!;
        expect(by(48).packs.map((p) => p.tileset)).toEqual(['a', 'c']);
        expect(by(7)).toMatchObject({ name: 'Topo50' });
        expect(by(7).packs.map((p) => p.tileset)).toEqual(['a', 'b']);
        expect(by(99)).toMatchObject({ name: 'Basemap #99' });
    });
});
describe('sortByName', () => {
    it('orders the basemaps by name, numbers as numbers and capitals alike, and keeps the list it was given', () => {
        const given = [
            { id: 3, name: '10 - LINZ Topo' },
            { id: 9, name: 'aws Standard' },
            { id: 1, name: '2 - LINZ Topolite' },
            { id: 7, name: 'Google Maps' },
            { id: 5, name: 'AWS Satellite' },
            { id: 2, name: '01 - LINZ Topographic' },
        ];
        expect(sortByName(given).map((item) => item.name)).toEqual([
            '01 - LINZ Topographic', '2 - LINZ Topolite', '10 - LINZ Topo', 'AWS Satellite', 'aws Standard', 'Google Maps',
        ]);
        expect(given[0].name).toBe('10 - LINZ Topo');
    });
    it('puts two basemaps with the same name in the order of their ids', () => {
        expect(sortByName([{ id: 8, name: 'Topo' }, { id: 4, name: 'Topo' }]).map((item) => item.id)).toEqual([4, 8]);
    });
});
describe('packBytes', () => {
    it('writes sizes as the mockups do', () => {
        expect(packBytes(1_401_908_806)).toBe('1.4 GB');
        expect(packBytes(246_386_119)).toBe('246 MB');
        expect(packBytes(5_640_823)).toBe('5.6 MB');
        expect(packBytes(146_792_641)).toBe('147 MB');
        expect(packBytes(18_000_000)).toBe('18 MB');
    });
});
