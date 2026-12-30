import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'roleuser', admin: false });

async function patch(body: Record<string, unknown>, url = '/api/profile', user = 'roleuser') {
    return await flight.fetch(url, {
        method: 'PATCH',
        auth: { bearer: flight.token[user] },
        body,
    }, false);
}

test('GET: api/config/roles', async () => {
    const res = await flight.fetch('/api/config/roles', {
        method: 'GET',
        auth: { bearer: flight.token.roleuser },
    }, false);

    assert.equal(res.body.name, 'CIMS');
    assert.deepEqual(res.body.roles[0], { name: 'Controller', abbreviation: 'IC', fallback: 'HQ' });
});

test('PATCH: api/profile - a custom role stores its fallback and reports its letters', async () => {
    const res = await patch({ tak_custom_role: 'Safety' });

    assert.equal(res.status, 200);
    assert.equal(res.body.tak_role, 'HQ');
    assert.equal(res.body.tak_custom_role, 'Safety');
    assert.equal(res.body.tak_custom_role_abbreviation, 'SO');
    assert.equal(res.body.tak_role_locked, false);
});

test('PATCH: api/profile - an unrelated change keeps the custom role', async () => {
    const res = await patch({ tak_phone: '123' });

    assert.equal(res.body.tak_custom_role, 'Safety');
});

test('PATCH: api/profile - a built-in role drops the custom role', async () => {
    const res = await patch({ tak_role: 'Medic' });

    assert.equal(res.body.tak_role, 'Medic');
    assert.equal(res.body.tak_custom_role, '');
    assert.equal(res.body.tak_custom_role_abbreviation, '');
});

test('PATCH: api/profile - refuses a role the file does not have', async () => {
    const res = await patch({ tak_custom_role: 'Astronaut' });

    assert.equal(res.status, 400);
    assert.match(res.body.message, /Unknown role/);
});

test('PATCH: api/user/:username - an admin setting a built-in role drops the custom role', async () => {
    await patch({ tak_custom_role: 'Planning' });

    const res = await patch({ tak_role: 'RTO' }, '/api/user/roleuser@example.com', 'admin');

    assert.equal(res.status, 200);
    assert.equal(res.body.tak_role, 'RTO');
    assert.equal(res.body.tak_custom_role, '');
});

flight.landing();
