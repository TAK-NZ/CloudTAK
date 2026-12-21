import { describe, expect, it, vi, beforeEach } from 'vitest';

const GET = vi.fn();
const PUT = vi.fn();
vi.mock('../std.ts', () => ({
    server: { GET: (...args: unknown[]) => GET(...args), PUT: (...args: unknown[]) => PUT(...args) },
}));

import { commonPrefix, defaultLabel, packIssues, packSummary, readOffline, readTileset, writeOffline } from './offline-packs.ts';

const pack = (tileset: string, over: Record<string, unknown> = {}) => ({
    tileset, tile_type: 'mvt', minzoom: 0, maxzoom: 15, source_date: '2026-12-01', layers: ['road', 'water'], ...over,
});

describe('packIssues', () => {
    it('finds nothing wrong with consistent packs, or with fewer than two', () => {
        expect(packIssues([])).toEqual([]);
        expect(packIssues([pack('a')])).toEqual([]);
        expect(packIssues([pack('a'), pack('b'), pack('c')])).toEqual([]);
    });

    it('reports each kind of mismatch against the first pack', () => {
        const issues = packIssues([
            pack('a'),
            pack('zoom', { maxzoom: 14 }),
            pack('date', { source_date: '2026-11-01' }),
            pack('layers', { layers: ['road'] }),
            pack('type', { tile_type: 'png' }),
        ]);
        expect(issues.map((issue) => issue.tileset)).toEqual(['zoom', 'date', 'layers', 'type']);
        expect(issues[0].message).toContain('Zoom range 0 to 14 does not match 0 to 15 of a');
        expect(issues[1].message).toContain('Source date 2026-11-01 does not match 2026-12-01');
    });

    it('treats an unknown source date as a value of its own', () => {
        const issues = packIssues([pack('a'), pack('b', { source_date: null })]);
        expect(issues).toHaveLength(1);
        expect(issues[0].message).toContain('Source date unknown does not match 2026-12-01');
    });
});

describe('labels', () => {
    it('writes a tileset name in words', () => {
        expect(defaultLabel('linz-vector-north-island', 'linz-vector-')).toBe('North Island');
        expect(defaultLabel('manawatu-whanganui', '')).toBe('Manawatu Whanganui');
        expect(defaultLabel('linz-vector-', 'linz-vector-')).toBe('Linz Vector');
    });

    it('finds the prefix shared by whole words', () => {
        expect(commonPrefix(['linz-vector-north-island', 'linz-vector-otago'])).toBe('linz-vector-');
        expect(commonPrefix(['linz-vector-otago'])).toBe('');
        expect(commonPrefix(['alpha', 'beta'])).toBe('');
        // Not a whole word: "nor" is not a prefix worth cutting at
        expect(commonPrefix(['north-island', 'northland'])).toBe('');
    });

    it('summarises a pack in one line', () => {
        expect(packSummary({ minzoom: 0, maxzoom: 15, size: 1401908806, source_date: '2026-12-01' }, (n) => `${(n / 1e9).toFixed(1)} GB`))
            .toBe('Zoom 0 to 15 · 1.4 GB · source 2026-12-01');
    });
});

describe('server calls', () => {
    beforeEach(() => { GET.mockReset(); PUT.mockReset(); });

    it('readOffline returns the list, or null when the answer is not a pack list', async () => {
        GET.mockResolvedValueOnce({ data: { basemap: 5, enabled: true, packs: [], issues: [] } });
        expect((await readOffline(5))?.enabled).toBe(true);
        expect(GET).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', { params: { path: { ':basemapid': 5 } } });

        GET.mockResolvedValueOnce({ data: { id: 5, name: 'A basemap' } });
        expect(await readOffline(5)).toBeNull();
        GET.mockResolvedValueOnce({ error: { message: 'nope' } });
        expect(await readOffline(5)).toBeNull();
    });

    it('readTileset returns the tileset, or the server reason', async () => {
        GET.mockResolvedValueOnce({ data: { tileset: 'a', size: 1 } });
        expect((await readTileset('a')).tileset).toBe('a');
        GET.mockResolvedValueOnce({ error: { message: 'Hosted tileset b does not exist' } });
        await expect(readTileset('b')).rejects.toThrow('Hosted tileset b does not exist');
    });

    it('writeOffline says the basemap itself was saved when the packs were refused', async () => {
        PUT.mockResolvedValueOnce({ data: {} });
        await expect(writeOffline(5, { enabled: true, packs: [] })).resolves.toBeUndefined();
        expect(PUT).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', {
            params: { path: { ':basemapid': 5 } },
            body: { enabled: true, packs: [] },
        });

        PUT.mockResolvedValueOnce({ error: { message: 'Zoom range 0 to 14 does not match' } });
        await expect(writeOffline(5, { enabled: true, packs: [] })).rejects.toThrow('The basemap was saved but its offline packs were not: Zoom range 0 to 14 does not match');
    });
});
