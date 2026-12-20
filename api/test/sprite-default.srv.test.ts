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

flight.landing();
