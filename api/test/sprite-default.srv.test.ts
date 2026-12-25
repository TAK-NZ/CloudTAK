import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();

test('GET: api/iconset/default/sprite.png - served as an optimized PNG that still matches the JSON', async () => {
    const image = await flight.fetch('/api/iconset/default/sprite.png', {
        method: 'GET',
        auth: { bearer: flight.token.admin },
    }, { verify: false, json: false, binary: true });
    assert.equal(image.status, 200);
    const png = Buffer.from(image.body as ArrayBuffer);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(png.length < 2_500_000, `sprite.png is ${png.length} bytes`);

    const json = await flight.fetch('/api/iconset/default/sprite.json', {
        method: 'GET',
        auth: { bearer: flight.token.admin },
    }, false);
    assert.equal(json.status, 200);

    // Every icon rectangle has to lie inside the sheet
    const { default: Sharp } = await import('sharp');
    const meta = await Sharp(png).metadata();
    for (const [id, r] of Object.entries(json.body as Record<string, { x: number; y: number; width: number; height: number }>)) {
        assert.ok(r.x + r.width <= (meta.width ?? 0) && r.y + r.height <= (meta.height ?? 0), `${id} is outside the sheet`);
    }
});

test('GET/HEAD: api/iconset/default/sprite.png - a strong ETag that is the sha256 of the bytes, readable by the apps', async () => {
    const { createHash } = await import('node:crypto');
    const get = await flight.fetch('/api/iconset/default/sprite.png', {
        method: 'GET',
        headers: { Origin: 'https://localhost' },
        auth: { bearer: flight.token.admin },
    }, { verify: false, json: false, binary: true });
    assert.equal(get.status, 200);
    const etag = get.headers.get('etag');
    assert.equal(etag, `"${createHash('sha256').update(Buffer.from(get.body as ArrayBuffer)).digest('hex')}"`);
    assert.match(String(get.headers.get('access-control-expose-headers')).toLowerCase(), /etag/);
    const head = await flight.fetch('/api/iconset/default/sprite.png', {
        method: 'HEAD',
        auth: { bearer: flight.token.admin },
    }, { verify: false, json: false });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('etag'), etag);
    // The same hash answers a conditional request without the 2 MB
    const again = await flight.fetch('/api/iconset/default/sprite.png', {
        method: 'GET',
        headers: { 'If-None-Match': String(etag) },
        auth: { bearer: flight.token.admin },
    }, { verify: false, json: false });
    assert.equal(again.status, 304);
});
flight.landing();
