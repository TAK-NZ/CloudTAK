import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

// As the CDK sets it for `cloudtak.enableBroadcastToAll: false`, read when the API starts
process.env.CLOUDTAK_Config_share_broadcast = 'false';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ admin: false });

test('GET api/config - share::broadcast comes from the environment, for any signed-in user', async () => {
    try {
        const res = await flight.fetch('/api/config?keys=share::broadcast', {
            method: 'GET',
            auth: {
                bearer: flight.token.user,
            },
        }, true);

        assert.deepEqual(res.body, { 'share::broadcast': false });
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/config - share::broadcast is not public', async () => {
    try {
        const res = await flight.fetch('/api/config?keys=share::broadcast', {
            method: 'GET',
        }, false);

        assert.notEqual(res.status, 200);
    } catch (err) {
        assert.ifError(err);
    }
});

flight.landing();
