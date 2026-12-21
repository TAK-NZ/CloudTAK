import test from 'node:test';
import assert from 'node:assert';
import Sinon from 'sinon';
import { S3Client } from '@aws-sdk/client-s3';
import { clearPackInfoCache, packInfo, packIssues, parseHeader, parseLayers } from '../stateless/lib/pmtiles-info.js';
import type { PackInfo } from '../stateless/lib/pmtiles-info.js';
import { fakeS3, makePMTiles } from './pmtiles-fixture.js';
import type { FakeObject } from './pmtiles-fixture.js';

process.env.ASSET_BUCKET = 'fake-asset-bucket';

test('parseHeader - reads zoom, bounds and tile type', () => {
    const header = parseHeader(makePMTiles({ minzoom: 2, maxzoom: 14, bounds: [165.5, -47.8, 174.6, -40.1], tileType: 1 }));
    assert.equal(header.tileType, 'mvt');
    assert.equal(header.minZoom, 2);
    assert.equal(header.maxZoom, 14);
    assert.deepEqual(header.bounds, [165.5, -47.8, 174.6, -40.1]);
    assert.equal(header.jsonMetadataOffset, 127);
});

test('parseHeader - rejects anything that is not a PMTiles v3 file', () => {
    assert.throws(() => parseHeader(Buffer.from('not a pack')), /Not a PMTiles file/);
    const old = makePMTiles();
    old.writeUInt8(2, 7);
    assert.throws(() => parseHeader(old), /Unsupported PMTiles version 2/);
});

test('parseLayers - gzip, plain and unreadable metadata', () => {
    const gzip = makePMTiles({ layers: ['road', 'water'] });
    const header = parseHeader(gzip);
    const raw = gzip.subarray(header.jsonMetadataOffset, header.jsonMetadataOffset + header.jsonMetadataLength);
    assert.deepEqual(parseLayers(raw, 2), ['road', 'water']);

    const plain = makePMTiles({ layers: ['b', 'a'], internalCompression: 1 });
    const plainHeader = parseHeader(plain);
    assert.deepEqual(parseLayers(plain.subarray(plainHeader.jsonMetadataOffset), 1), ['a', 'b']);

    assert.throws(() => parseLayers(Buffer.from('x'), 4), /compression/);
    assert.throws(() => parseLayers(Buffer.from('not json'), 1), /not valid JSON/);
});

test('packInfo - header, layers and S3 metadata', async () => {
    clearPackInfoCache();
    const objects = new Map<string, FakeObject>([
        ['public/pack-a.pmtiles', {
            body: makePMTiles({ layers: ['water', 'road'] }),
            size: 1401908806,
            metadata: { 'source-date': '2026-12-01', sha256: 'abc' },
        }],
    ]);
    const stub = Sinon.stub(S3Client.prototype, 'send').callsFake(fakeS3(objects) as never);
    try {
        const info = await packInfo('pack-a');
        assert.ok(info);
        assert.equal(info.size, 1401908806);
        assert.equal(info.source_date, '2026-12-01');
        assert.equal(info.sha256, 'abc');
        assert.equal(info.tile_type, 'mvt');
        assert.deepEqual(info.layers, ['road', 'water']);
        assert.equal(info.maxzoom, 15);

        // A second call inside the cache window does not touch S3 again
        const calls = stub.callCount;
        await packInfo('pack-a');
        assert.equal(stub.callCount, calls);

        assert.equal(await packInfo('missing'), null);
    } finally {
        stub.restore();
        clearPackInfoCache();
    }
});

function info(tileset: string, over: Partial<PackInfo> = {}): PackInfo {
    return {
        tileset,
        size: 1,
        updated: null,
        source_date: '2026-12-01',
        sha256: null,
        tile_type: 'mvt',
        bounds: [0, 0, 1, 1],
        minzoom: 0,
        maxzoom: 15,
        layers: ['road', 'water'],
        ...over,
    };
}

test('packIssues - consistent packs', () => {
    assert.deepEqual(packIssues([]), []);
    assert.deepEqual(packIssues([info('a')]), []);
    assert.deepEqual(packIssues([info('a'), info('b'), info('c')]), []);
});

test('packIssues - every kind of mismatch is reported against the first pack', () => {
    const issues = packIssues([
        info('a'),
        info('zoom', { maxzoom: 14 }),
        info('date', { source_date: '2026-11-01' }),
        info('layers', { layers: ['road'] }),
        info('type', { tile_type: 'png' }),
    ]);
    assert.deepEqual(issues.map((issue) => issue.tileset), ['zoom', 'date', 'layers', 'type']);
    assert.match(issues[0].message, /Zoom range 0 to 14 does not match 0 to 15/);
    assert.match(issues[1].message, /Source date 2026-11-01 does not match 2026-12-01/);
});
