import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();

test('OPTIONS: api/server - the preflight answer can be cached for 2 hours', async () => {
    const res = await flight.fetch('/api/server', {
        method: 'OPTIONS',
        headers: {
            'Origin': 'https://localhost',
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'authorization',
        },
    }, { verify: false, json: false });

    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
    assert.equal(res.headers.get('access-control-max-age'), '7200');
});

test('OPTIONS: api/upload chunk - the Upload-Offset header the apps send is allowed', async () => {
    const res = await flight.fetch('/api/upload/0123456789abcdef', {
        method: 'OPTIONS',
        headers: {
            'Origin': 'https://localhost',
            'Access-Control-Request-Method': 'PATCH',
            'Access-Control-Request-Headers': 'authorization,content-type,upload-offset,missionauthorization',
        },
    }, { verify: false, json: false });
    assert.equal(res.status, 204);
    const allowed = (res.headers.get('access-control-allow-headers') || '').toLowerCase().split(',').map((h: string) => h.trim());
    for (const header of ['authorization', 'content-type', 'upload-offset', 'missionauthorization']) {
        assert.ok(allowed.includes(header), `${header} is not allowed: ${allowed.join(',')}`);
    }
});
flight.landing();
