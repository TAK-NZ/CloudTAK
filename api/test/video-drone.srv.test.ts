/*
 * TAK.NZ: POST /api/video/lease/:lease/drone puts a relayed drone on the map of the lease's channel
 */
import test from 'node:test';
import assert from 'node:assert';
import Sinon from 'sinon';
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher } from 'undici';
import { egm96ToEllipsoid } from 'egm96-universal';
import Flight from './flight.js';
import type { SubmitCotsRequest } from '../common/hub/index.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });

let agent: MockAgent;
let originalDispatcher: ReturnType<typeof getGlobalDispatcher>;
let shared: number;
let sharedPath: string;
let unshared: number;

const position = { latitude: -41.29, longitude: 174.78, altitudeMsl: 300, azimuth: 45.4, elevation: -35.3, fov: 60, vfov: 35, range: 282.8 };

test('Mock Media Server Start', async () => {
    originalDispatcher = getGlobalDispatcher();
    agent = new MockAgent();
    agent.disableNetConnect();
    agent.enableNetConnect(new URL(flight.base).host);
    setGlobalDispatcher(agent);

    const media = agent.get('http://media-server:9997');
    media.intercept({ path: '/path', method: 'POST' }).reply(200, {}).persist();
    media.intercept({ path: '/path', method: 'GET' }).reply(200, { pageCount: 0, itemCount: 0, items: [] }).persist();
    media.intercept({ path: '/v3/config/global/get', method: 'GET' }).reply(200, {
        api: true, apiAddress: ':9997', metrics: true, metricsAddress: ':9998', pprof: false, pprofAddress: '',
        playback: false, playbackAddress: '', rtsp: true, rtspAddress: ':8554', rtspsAddress: '', rtspAuthMethods: [],
        rtmp: true, rtmpAddress: ':1935', rtmpsAddress: '', hls: true, hlsAddress: ':8888', webrtc: true,
        webrtcAddress: ':8889', srt: true, srtAddress: ':8890',
    }).persist();

    await flight.config!.models.Setting.generate({ key: 'media::url', value: 'http://media-server' });
});

async function createLease(body: Record<string, unknown>) {
    const res = await flight.fetch('/api/video/lease', {
        method: 'POST',
        auth: { bearer: flight.token.admin },
        body: { duration: 3600, secure: true, ...body },
    }, true);
    return res.body;
}

test('Leases with and without a channel', async () => {
    const lease = await createLease({ name: 'SAR Drone', channel: 'Test Channel', share: true });
    shared = lease.id;
    sharedPath = lease.path;
    unshared = (await createLease({ name: 'Private Drone' })).id;
});

function post(lease: number, body: unknown, token = flight.token.admin) {
    return flight.fetch(`/api/video/lease/${lease}/drone`, {
        method: 'POST',
        auth: { bearer: token },
        body: body as Record<string, unknown>,
    }, false);
}

test('POST: the drone goes to the lease channel, with its video and field of view', async () => {
    const submit = Sinon.stub(flight.config!.hub, 'submitCots').resolves();
    try {
        const res = await post(shared, position);
        assert.equal(res.status, 200, JSON.stringify(res.body));

        const request = submit.firstCall.args[0] as SubmitCotsRequest;
        assert.equal(request.connection, 'admin@example.com');
        assert.equal(request.broadcast, true);
        assert.equal(request.ensureProfile, true);

        const { event } = request.cots[0].raw;
        assert.equal(event._attributes.uid, `drone-${sharedPath}`);
        assert.equal(event._attributes.type, 'a-f-A-M-H-Q');
        assert.deepEqual(event.detail!.marti!.dest, [{ _attributes: { group: 'Test Channel' } }]);
        assert.match(event.detail!.__video!._attributes!.url!, new RegExp(`^rtsp://read\\d+:[0-9a-f]+@media-server:8554/${sharedPath}$`));
        assert.deepEqual(event.detail!.sensor!._attributes, {
            type: 'Camera', azimuth: 45, fov: 60, vfov: 35, elevation: -35, range: 283,
        });
        assert.equal(event.detail!.contact!._attributes.callsign, 'SAR Drone');
        assert.equal(Number(event.point._attributes.lat), -41.29);
        assert.equal(event.detail!.track, undefined, 'the symbol is not turned');
        const hae = Number(event.point._attributes.hae);
        assert.equal(hae, egm96ToEllipsoid(-41.29, 174.78, 300));
        assert.ok(Math.abs(hae - 300) > 5, 'the geoid was applied');

        const seconds = (Date.parse(event._attributes.stale) - Date.parse(event._attributes.time)) / 1000;
        assert.equal(seconds, 20);
    } finally {
        submit.restore();
    }
});

test('POST: an ellipsoid height is used as it is, and a position alone draws no cone', async () => {
    const submit = Sinon.stub(flight.config!.hub, 'submitCots').resolves();
    try {
        const res = await post(shared, { latitude: -41.29, longitude: 174.78, altitudeHae: 321 });
        assert.equal(res.status, 200, JSON.stringify(res.body));

        const { event } = (submit.firstCall.args[0] as SubmitCotsRequest).cots[0].raw;
        assert.equal(Number(event.point._attributes.hae), 321);
        assert.equal(event.detail!.sensor, undefined);
    } finally {
        submit.restore();
    }
});

test('POST: refused for a lease without a channel, another user and impossible values', async () => {
    const submit = Sinon.stub(flight.config!.hub, 'submitCots').resolves();
    try {
        const noChannel = await post(unshared, position);
        assert.equal(noChannel.status, 400);
        assert.equal(noChannel.body.message, 'The lease has no channel to show the drone to');

        const stranger = await post(shared, position, flight.token.user);
        assert.ok([400, 403].includes(stranger.status), JSON.stringify(stranger.body));

        const impossible = await post(shared, { ...position, latitude: 95 });
        assert.equal(impossible.status, 400);

        assert.equal(submit.callCount, 0);
    } finally {
        submit.restore();
    }
});

test('Mock Media Server Stop', async () => {
    setGlobalDispatcher(originalDispatcher);
    await agent.close();
});

flight.landing();
