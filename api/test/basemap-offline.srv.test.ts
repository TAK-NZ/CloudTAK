import test from 'node:test';
import assert from 'node:assert';
import Sinon from 'sinon';
import { S3Client } from '@aws-sdk/client-s3';
import Flight from './flight.js';
import { clearPackInfoCache } from '../stateless/lib/pmtiles-info.js';
import { fakeS3, makePMTiles } from './pmtiles-fixture.js';
import type { FakeObject } from './pmtiles-fixture.js';

const flight = new Flight();
flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });

const SOURCE_DATE = { 'source-date': '2026-12-01', sha256: 'f'.repeat(64) };
const objects = new Map<string, FakeObject>([
    ['public/pack-north.pmtiles', { body: makePMTiles({ bounds: [172.5, -41.8, 178.9, -34.2] }), size: 1401908806, metadata: SOURCE_DATE }],
    ['public/pack-south.pmtiles', { body: makePMTiles({ bounds: [165.5, -47.8, 174.6, -40.1] }), size: 1530665872, metadata: SOURCE_DATE }],
    ['public/pack-low-zoom.pmtiles', { body: makePMTiles({ maxzoom: 14 }), size: 1000, metadata: SOURCE_DATE }],
    ['public/pack-old-data.pmtiles', { body: makePMTiles(), size: 1000, metadata: { 'source-date': '2026-11-01' } }],
    ['public/pack-other-layers.pmtiles', { body: makePMTiles({ layers: ['road'] }), size: 1000, metadata: SOURCE_DATE }],
    ['public/pack-raster.pmtiles', { body: makePMTiles({ tileType: 2, layers: [] }), size: 1000, metadata: SOURCE_DATE }],
    ['public/pack-jpeg.pmtiles', { body: makePMTiles({ tileType: 3, layers: [] }), size: 1000, metadata: SOURCE_DATE }],
    ['public/pack-webp.pmtiles', { body: makePMTiles({ tileType: 4, layers: [] }), size: 1000, metadata: SOURCE_DATE }],
]);

let stub: Sinon.SinonStub;
test('stub S3', () => {
    process.env.AWS_ACCESS_KEY_ID = 'test-key';
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
    process.env.AWS_REGION = 'us-east-1';
    clearPackInfoCache();
    stub = Sinon.stub(S3Client.prototype, 'send').callsFake(fakeS3(objects) as never);
});

const admin = () => ({ bearer: flight.token.admin });
const user = () => ({ bearer: flight.token.user });

test('POST: api/basemap - a vector basemap', async () => {
    const res = await flight.fetch('/api/basemap', {
        method: 'POST',
        auth: admin(),
        body: {
            name: 'Vector Basemap',
            url: 'https://test.com/test/{z}/{x}/{y}',
            protocol: 'zxy',
            type: 'vector',
            format: 'mvt',
            scope: 'server',
            sharing_enabled: false,
        },
    }, false);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.id, 1);
});

test('GET: api/basemap/1/offline - off until an admin sets it up', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', { method: 'GET', auth: admin() }, true);
    assert.deepEqual(res.body, { basemap: 1, enabled: false, packs: [], issues: [] });
});

test('GET: api/offline/tileset/pack-north - what a hosted tileset says about itself', async () => {
    const res = await flight.fetch('/api/offline/tileset/pack-north', { method: 'GET', auth: admin() }, true);
    assert.equal(res.body.tileset, 'pack-north');
    assert.equal(res.body.label, '');
    assert.equal(res.body.available, true);
    assert.equal(res.body.size, 1401908806);
    assert.equal(res.body.source_date, '2026-12-01');
    assert.deepEqual(res.body.bounds, [172.5, -41.8, 178.9, -34.2]);
});

test('GET: api/offline/tileset/nope - a tileset that does not exist', async () => {
    const res = await flight.fetch('/api/offline/tileset/nope', { method: 'GET', auth: admin() }, false);
    assert.equal(res.status, 404);
});

test('GET: api/offline/tileset/pack-north - only a System Administrator', async () => {
    const res = await flight.fetch('/api/offline/tileset/pack-north', { method: 'GET', auth: user() }, false);
    assert.equal(res.status, 401);
});

test('PUT: api/basemap/1/offline - only a System Administrator', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: user(),
        body: { enabled: true, packs: [] },
    }, false);
    assert.equal(res.status, 401);
});

test('PUT: api/basemap/1/offline - a tileset that does not exist', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: 'nope', label: 'Nope', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Hosted tileset nope does not exist/);
});

test('PUT: api/basemap/1/offline - the same tileset twice', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [
            { tileset: 'pack-north', label: 'North', group: '' },
            { tileset: 'pack-north', label: 'North again', group: '' },
        ] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /listed twice/);
});

test('PUT: api/basemap/1/offline - a tileset name that is a path', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: '../secret', label: 'Bad', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
});

test('PUT: api/basemap/1/offline - raster tiles do not fit a vector basemap', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: 'pack-raster', label: 'Raster', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /holds png tiles/);
});

for (const [tileset, expected] of [
    ['pack-low-zoom', /Zoom range 0 to 14 does not match 0 to 15/],
    ['pack-old-data', /Source date 2026-11-01 does not match 2026-12-01/],
    ['pack-other-layers', /Vector layers do not match/],
] as const) {
    test(`PUT: api/basemap/1/offline - ${tileset} does not fit pack-north`, async () => {
        const res = await flight.fetch('/api/basemap/1/offline', {
            method: 'PUT',
            auth: admin(),
            body: { enabled: true, packs: [
                { tileset: 'pack-north', label: 'North', group: 'Islands' },
                { tileset, label: 'Other', group: 'Islands' },
            ] },
        }, false);
        assert.equal(res.status, 400);
        assert.match(res.body.message, expected);
    });
}

test('PUT: api/basemap/1/offline - two packs that fit together', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [
            { tileset: 'pack-north', label: ' North Island ', group: 'Islands' },
            { tileset: 'pack-south', label: 'South Island', group: 'Islands' },
        ] },
    }, true);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.enabled, true);
    assert.deepEqual(res.body.issues, []);
    assert.equal(res.body.packs.length, 2);
    assert.deepEqual(res.body.packs[0], {
        tileset: 'pack-north',
        label: 'North Island',
        group: 'Islands',
        available: true,
        size: 1401908806,
        updated: '2026-12-01T18:59:34.000Z',
        source_date: '2026-12-01',
        sha256: 'f'.repeat(64),
        tile_type: 'mvt',
        bounds: [172.5, -41.8, 178.9, -34.2],
        minzoom: 0,
        maxzoom: 15,
        layers: ['road', 'water'],
    });
});

test('GET: api/basemap/1/offline - a user sees the packs while they are on', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', { method: 'GET', auth: user() }, true);
    assert.equal(res.body.enabled, true);
    assert.deepEqual(res.body.packs.map((pack: { tileset: string }) => pack.tileset), ['pack-north', 'pack-south']);
});

test('GET: api/offline/basemap - the catalog', async () => {
    const res = await flight.fetch('/api/offline/basemap', { method: 'GET', auth: user() }, true);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.items[0].id, 1);
    assert.equal(res.body.items[0].name, 'Vector Basemap');
    assert.equal(res.body.items[0].packs.length, 2);
});

test('GET: api/basemap/1/offline/pack/pack-north/download - redirects to a signed link', async () => {
    const res = await flight.fetch('/api/basemap/1/offline/pack/pack-north/download', {
        method: 'GET',
        redirect: 'manual',
        auth: user(),
    }, { json: false });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const link = new URL(String(res.headers.get('location')));
    assert.ok(link.pathname.endsWith('/public/pack-north.pmtiles'), link.pathname);
    assert.ok(link.searchParams.get('X-Amz-Signature'));
    assert.equal(link.searchParams.get('X-Amz-Expires'), '3600');
});

test('GET: api/basemap/1/offline/pack/pack-north/download - the token works as a query parameter', async () => {
    const res = await flight.fetch(`/api/basemap/1/offline/pack/pack-north/download?token=${flight.token.user}`, {
        method: 'GET',
        redirect: 'manual',
    }, { json: false });
    assert.equal(res.status, 302);
});

test('GET: api/basemap/1/offline/pack/pack-low-zoom/download - not one of the packs', async () => {
    const res = await flight.fetch('/api/basemap/1/offline/pack/pack-low-zoom/download', {
        method: 'GET',
        redirect: 'manual',
        auth: user(),
    }, false);
    assert.equal(res.status, 404);
});

test('GET: api/basemap/1/offline/pack/pack-north/download - not signed in', async () => {
    const res = await flight.fetch('/api/basemap/1/offline/pack/pack-north/download', {
        method: 'GET',
        redirect: 'manual',
    }, false);
    assert.equal(res.status, 401);
});

test('GET: api/offline/basemap - a pack whose tileset was removed is left out', async () => {
    const gone = objects.get('public/pack-south.pmtiles');
    objects.delete('public/pack-south.pmtiles');
    clearPackInfoCache();
    try {
        const catalog = await flight.fetch('/api/offline/basemap', { method: 'GET', auth: user() }, true);
        assert.deepEqual(catalog.body.items[0].packs.map((pack: { tileset: string }) => pack.tileset), ['pack-north']);

        const admins = await flight.fetch('/api/basemap/1/offline', { method: 'GET', auth: admin() }, true);
        assert.equal(admins.body.packs[1].available, false);
        assert.equal(admins.body.packs[1].size, 0);
    } finally {
        if (gone) objects.set('public/pack-south.pmtiles', gone);
        clearPackInfoCache();
    }
});

test('PUT: api/basemap/1/offline - switched off', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', {
        method: 'PUT',
        auth: admin(),
        body: { enabled: false, packs: [{ tileset: 'pack-north', label: 'North Island', group: 'Islands' }] },
    }, true);
    assert.equal(res.body.enabled, false);
});

test('GET: api/basemap/1/offline - a user sees nothing while it is off', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', { method: 'GET', auth: user() }, true);
    assert.deepEqual(res.body, { basemap: 1, enabled: false, packs: [], issues: [] });

    const catalog = await flight.fetch('/api/offline/basemap', { method: 'GET', auth: user() }, true);
    assert.equal(catalog.body.total, 0);

    const download = await flight.fetch('/api/basemap/1/offline/pack/pack-north/download', {
        method: 'GET',
        redirect: 'manual',
        auth: user(),
    }, false);
    assert.equal(download.status, 404);
});

test('GET: api/basemap/1/offline - an administrator still sees the list', async () => {
    const res = await flight.fetch('/api/basemap/1/offline', { method: 'GET', auth: admin() }, true);
    assert.equal(res.body.enabled, false);
    assert.equal(res.body.packs.length, 1);
});

test('DELETE: api/basemap/1 - takes its offline settings with it', async () => {
    const rows = await flight.config!.pg.execute('SELECT count(*)::int AS n FROM basemap_offline');
    assert.equal((rows as unknown as Array<{ n: number }>)[0].n, 1);

    const del = await flight.fetch('/api/basemap/1', { method: 'DELETE', auth: admin() }, false);
    assert.equal(del.status, 200, JSON.stringify(del.body));

    const after = await flight.config!.pg.execute('SELECT count(*)::int AS n FROM basemap_offline');
    assert.equal((after as unknown as Array<{ n: number }>)[0].n, 0);
});

async function terrain(name: string, encoding: string) {
    const res = await flight.fetch('/api/basemap', {
        method: 'POST',
        auth: admin(),
        body: {
            name,
            url: 'https://test.com/dem/{z}/{x}/{y}',
            protocol: 'zxy',
            type: 'raster-dem',
            format: 'png',
            encoding,
            scope: 'server',
            sharing_enabled: false,
        },
    }, false);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.id as number;
}
let dem = 0;
test('POST: api/basemap - a terrain basemap', async () => {
    dem = await terrain('Terrain Basemap', 'mapbox');
});
test('PUT: api/basemap/:dem/offline - a terrain basemap can have png and webp packs', async () => {
    for (const tileset of ['pack-raster', 'pack-webp']) {
        const res = await flight.fetch(`/api/basemap/${dem}/offline`, {
            method: 'PUT',
            auth: admin(),
            body: { enabled: true, packs: [{ tileset, label: 'Elevation', group: '' }] },
        }, false);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.packs[0].tileset, tileset);
        assert.equal(res.body.packs[0].tile_type, tileset === 'pack-raster' ? 'png' : 'webp');
    }
});
test('PUT: api/basemap/:dem/offline - a lossy format would change the heights', async () => {
    const res = await flight.fetch(`/api/basemap/${dem}/offline`, {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: 'pack-jpeg', label: 'Elevation', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /holds jpeg tiles, which do not fit a raster-dem basemap/);
});
test('PUT: api/basemap/:dem/offline - vector tiles do not fit a terrain basemap', async () => {
    const res = await flight.fetch(`/api/basemap/${dem}/offline`, {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: 'pack-north', label: 'North', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /holds mvt tiles/);
});
test('PUT: api/basemap/:other/offline - a terrain basemap with another encoding is refused', async () => {
    const other = await terrain('Terrarium Basemap', 'terrarium');
    const res = await flight.fetch(`/api/basemap/${other}/offline`, {
        method: 'PUT',
        auth: admin(),
        body: { enabled: true, packs: [{ tileset: 'pack-raster', label: 'Elevation', group: '' }] },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /need the mapbox encoding, this one has terrarium/);
});
test('GET: api/offline/basemap - the catalog lists a terrain basemap with its type', async () => {
    const res = await flight.fetch('/api/offline/basemap', { method: 'GET', auth: user() }, true);
    const item = res.body.items.find((entry: { id: number }) => entry.id === dem);
    assert.ok(item, JSON.stringify(res.body));
    assert.equal(item.type, 'raster-dem');
    assert.equal(item.packs[0].tile_type, 'webp');
});
test('GET: api/basemap/:dem/offline/pack/pack-webp/download - a terrain pack downloads like any other', async () => {
    const res = await flight.fetch(`/api/basemap/${dem}/offline/pack/pack-webp/download`, {
        method: 'GET',
        redirect: 'manual',
        auth: user(),
    }, { json: false });
    assert.equal(res.status, 302);
});
test('restore S3', () => {
    stub.restore();
});

flight.landing();
