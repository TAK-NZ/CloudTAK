import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();
flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });

const SPRITE_BLOB = JSON.stringify({
    sprite: 'https://maps.example.com/v2/styles/Standard/Light/sprites/sprites',
    spriteId: 'aws-standard-light',
});

async function basemap(body: Record<string, unknown>, bearer = flight.token.admin) {
    const res = await flight.fetch('/api/basemap', {
        method: 'POST',
        auth: { bearer },
        body: { protocol: 'zxy', scope: 'server', ...body },
    }, true);
    return res.body as { id: number };
}

async function setTerrain(value: Record<string, number> | null, ok = true) {
    return await flight.fetch('/api/config', {
        method: 'PUT',
        auth: { bearer: flight.token.admin },
        body: { 'map::terrain::by-basemap': value },
    }, ok);
}

let vector: number;
let dem: number;
let dem2: number;
let raster: number;
let userScoped: number;
let spriteBasemap: number;

test('Terrain by basemap - create basemaps', async () => {
    try {
        vector = (await basemap({ name: 'Vector', url: 'https://test.com/v/{z}/{x}/{y}', type: 'vector', format: 'mvt' })).id;
        dem = (await basemap({ name: 'DEM', url: 'https://test.com/dem/{z}/{x}/{y}', type: 'raster-dem' })).id;
        dem2 = (await basemap({ name: 'DEM 2', url: 'https://test.com/dem2/{z}/{x}/{y}', type: 'raster-dem' })).id;
        raster = (await basemap({ name: 'Raster', url: 'https://test.com/r/{z}/{x}/{y}' })).id;
        userScoped = (await basemap({ name: 'User DEM', url: 'https://test.com/u/{z}/{x}/{y}', type: 'raster-dem', scope: 'user' }, flight.token.user)).id;
    } catch (err) {
        assert.ifError(err);
    }
});

test('Terrain by basemap - not set by default', async () => {
    const res = await flight.fetch('/api/config?keys=map::terrain::by-basemap', {
        method: 'GET',
        auth: { bearer: flight.token.user },
    }, true);
    assert.equal(res.body['map::terrain::by-basemap'], undefined);
});

test('Terrain by basemap - assign a terrain and read it back as a normal user', async () => {
    try {
        const put = await setTerrain({ [vector]: dem });
        assert.deepEqual(put.body['map::terrain::by-basemap'], { [vector]: dem });
        const get = await flight.fetch('/api/config?keys=map::terrain::by-basemap', {
            method: 'GET',
            auth: { bearer: flight.token.user },
        }, true);
        assert.deepEqual(get.body['map::terrain::by-basemap'], { [vector]: dem });
    } catch (err) {
        assert.ifError(err);
    }
});

test('Terrain by basemap - only an admin can change it', async () => {
    const res = await flight.fetch('/api/config', {
        method: 'PUT',
        auth: { bearer: flight.token.user },
        body: { 'map::terrain::by-basemap': {} },
    }, false);
    assert.equal(res.status, 401);
});

test('Terrain by basemap - rejects invalid assignments', async () => {
    const bad: Array<[Record<string, number>, string]> = [
        [{ [vector]: raster }, 'raster-dem type'],
        [{ [vector]: vector }, 'its own terrain'],
        [{ [vector]: 9999 }, 'does not exist'],
        [{ 9999: dem }, 'does not exist'],
        [{ [vector]: userScoped }, 'Server Basemaps'],
        [{ [userScoped]: dem }, 'Server Basemaps'],
        [{ vector: dem } as unknown as Record<string, number>, 'not a Basemap ID'],
    ];
    for (const [body, message] of bad) {
        try {
            const res = await setTerrain(body, false);
            assert.equal(res.status, 400, message);
            assert.match(res.body.message, new RegExp(message));
        } catch (err) {
            assert.ifError(err);
        }
    }
    const get = await flight.fetch('/api/config?keys=map::terrain::by-basemap', {
        method: 'GET',
        auth: { bearer: flight.token.admin },
    }, true);
    assert.deepEqual(get.body['map::terrain::by-basemap'], { [vector]: dem }, 'rejected requests changed nothing');
});

test('Terrain by basemap - cannot delete a terrain that is assigned', async () => {
    const res = await flight.fetch(`/api/basemap/${dem}`, {
        method: 'DELETE',
        auth: { bearer: flight.token.admin },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /assigned to another basemap/);
});

test('Terrain by basemap - an unassigned terrain can be deleted', async () => {
    const res = await flight.fetch(`/api/basemap/${dem2}`, {
        method: 'DELETE',
        auth: { bearer: flight.token.admin },
    }, true);
    assert.equal(res.status, 200);
});

test('Terrain by basemap - deleting a basemap removes its own assignment', async () => {
    try {
        await flight.fetch(`/api/basemap/${vector}`, {
            method: 'DELETE',
            auth: { bearer: flight.token.admin },
        }, true);
        const get = await flight.fetch('/api/config?keys=map::terrain::by-basemap', {
            method: 'GET',
            auth: { bearer: flight.token.admin },
        }, true);
        assert.equal(get.body['map::terrain::by-basemap'], undefined);
    } catch (err) {
        assert.ifError(err);
    }
});

test('Sprite - an admin can set a sprite on a server basemap', async () => {
    try {
        const created = await basemap({ name: 'Sprite Basemap', url: 'https://test.com/s/{z}/{x}/{y}', type: 'vector', format: 'mvt', tilejson: SPRITE_BLOB });
        spriteBasemap = created.id;
        const res = await flight.fetch(`/api/basemap/${created.id}`, {
            method: 'GET',
            auth: { bearer: flight.token.admin },
        }, true);
        assert.equal(res.body.tilejson, SPRITE_BLOB);
    } catch (err) {
        assert.ifError(err);
    }
});

test('Sprite - a normal user cannot create a basemap with a sprite', async () => {
    const res = await flight.fetch('/api/basemap', {
        method: 'POST',
        auth: { bearer: flight.token.user },
        body: { name: 'User Sprite', url: 'https://test.com/us/{z}/{x}/{y}', protocol: 'zxy', scope: 'user', tilejson: SPRITE_BLOB },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Only System Admin can set a Basemap sprite/);
});

test('Sprite - a normal user cannot add a sprite to their own basemap', async () => {
    const own = await basemap({ name: 'Own', url: 'https://test.com/own/{z}/{x}/{y}', scope: 'user' }, flight.token.user);
    const res = await flight.fetch(`/api/basemap/${own.id}`, {
        method: 'PATCH',
        auth: { bearer: flight.token.user },
        body: { tilejson: SPRITE_BLOB },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Only System Admin can set a Basemap sprite/);
});

test('Sprite - rejects an invalid sprite from an admin', async () => {
    const res = await flight.fetch('/api/basemap', {
        method: 'POST',
        auth: { bearer: flight.token.admin },
        body: {
            name: 'Bad Sprite',
            url: 'https://test.com/bad/{z}/{x}/{y}',
            protocol: 'zxy',
            scope: 'server',
            tilejson: JSON.stringify({ sprite: 'http://insecure.example.com/sprites', spriteId: 'bad' }),
        },
    }, false);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /https/);
});

test('Sprite - a profile overlay of the basemap carries the sprite in its TileJSON', async () => {
    try {
        const post = await flight.fetch('/api/profile/overlay', {
            method: 'POST',
            auth: { bearer: flight.token.admin },
            body: {
                name: 'Sprite Overlay',
                mode: 'basemap',
                mode_id: String(spriteBasemap),
                url: 'https://test.com/s/{z}/{x}/{y}',
            },
        }, true);
        const res = await flight.fetch(`/api/profile/overlay/${post.body.id}`, {
            method: 'GET',
            auth: { bearer: flight.token.admin },
        }, true);
        assert.equal(res.body.tilejson.sprite, 'https://maps.example.com/v2/styles/Standard/Light/sprites/sprites');
        assert.equal(res.body.tilejson.spriteId, 'aws-standard-light');
    } catch (err) {
        assert.ifError(err);
    }
});
