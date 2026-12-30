import test from 'node:test';
import assert from 'node:assert';
import Sinon from 'sinon';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();

/** The `<track>` of the CoT the location route submits for a fix */
async function track(method: 'PUT' | 'POST', fix: Record<string, number | null>) {
    const submitStub = Sinon.stub(flight.config!.hub, 'submitCots').resolves();
    try {
        const res = await flight.fetch('/api/profile/location', {
            method,
            auth: { bearer: flight.token.admin },
            body: { longitude: 174.7, latitude: -41.3, ...fix },
        }, true);

        assert.equal(res.body.message, 'Location submitted');

        return submitStub.firstCall.args[0].cots[0].detail().track?._attributes ?? {};
    } finally {
        submitStub.restore();
    }
}

for (const method of ['PUT', 'POST'] as const) {
    test(`${method}: api/profile/location - a null speed & bearing are not reported`, async () => {
        const attributes = await track(method, { speed: null, bearing: null });

        assert.equal(attributes.speed, undefined);
        assert.equal(attributes.course, undefined);
    });

    test(`${method}: api/profile/location - a speed of 0 & a bearing of due north are reported`, async () => {
        const attributes = await track(method, { speed: 0, bearing: 0 });

        assert.equal(attributes.speed, '0');
        assert.equal(attributes.course, '0');
    });

    test(`${method}: api/profile/location - a moving fix is reported`, async () => {
        const attributes = await track(method, { speed: 4.5, bearing: 270 });

        assert.equal(attributes.speed, '4.5');
        assert.equal(attributes.course, '270');
    });
}
