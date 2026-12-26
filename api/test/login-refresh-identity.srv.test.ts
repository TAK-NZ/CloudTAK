import test from 'node:test';
import assert from 'node:assert';
import jwt from 'jsonwebtoken';
import Sinon from 'sinon';
import ws from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { rawDataToString } from '../common/stringify.js';
import Flight from './flight.js';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';
import { resetIdentityChecks } from '../stateless/lib/user/identity-check.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });
flight.server('admin@example.com', 'password123');
flight.connection();

/** A WebSocket of the live map, resolved once the server has accepted it */
async function open(connection: string, token: string): Promise<{ conn: ws; closed: Promise<boolean> }> {
    const url = new URL(flight.base.replace(/^http/, 'ws'));
    url.searchParams.append('format', 'geojson');
    url.searchParams.append('connection', connection);
    url.searchParams.append('token', token);

    const conn = new ws(url);
    const closed = new Promise<boolean>((resolve) => conn.on('close', () => resolve(true)));

    await new Promise<void>((resolve, reject) => {
        conn.on('error', reject);
        conn.on('close', () => reject(new Error('Closed before connecting')));
        conn.on('message', (data) => {
            if (JSON.parse(rawDataToString(data)).type === 'connected') resolve();
        });
    });

    return { conn, closed };
}

type Lookup = { active: boolean; groups: string[] } | null;

let lookup: Sinon.SinonStub;

async function login() {
    const res = await flight.fetch('/api/login', {
        method: 'POST',
        body: { username: 'user@example.com', password: 'password123' },
    }, true);
    return res.body as { token: string; refresh: string; session: string };
}

async function refresh(token: string) {
    return await flight.fetch('/api/login/refresh', {
        method: 'POST',
        body: { refresh: token },
    }, false);
}

function access(token: string): string {
    return (jwt.decode(token) as { access: string }).access;
}

async function sessionsOf(username: string): Promise<number> {
    return (await flight.config!.models.ProfileSession.idsFor(username)).length;
}

function answer(value: Lookup | Error) {
    resetIdentityChecks();
    lookup.reset();
    if (value instanceof Error) lookup.rejects(value);
    else lookup.resolves(value);
}

test('start: SSO on with a fake Authentik', async () => {
    process.env.OIDC_ENABLED = 'true';
    process.env.AUTHENTIK_URL = 'http://authentik.invalid';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:fake:fake:secret:fake';
    Sinon.stub(AuthentikProvider.prototype, 'auth').resolves({
        expires: new Date(Date.now() + 60_000),
        token: 'fake-authentik-token',
    });
    lookup = Sinon.stub(AuthentikProvider.prototype, 'lookupUser');
});

test('POST: api/login/refresh - an account that is inactive in Authentik ends every session of the person', async () => {
    try {
        answer({ active: false, groups: [] });
        const first = await login();
        await login();
        assert.equal(await sessionsOf('user@example.com'), 2);

        const res = await refresh(first.refresh);
        assert.deepEqual(res.body, {
            status: 401,
            message: 'User is no longer active',
            messages: [],
        });
        assert.equal(await sessionsOf('user@example.com'), 0);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - an account Authentik no longer has ends every session of the person', async () => {
    try {
        answer(null);
        const first = await login();
        const res = await refresh(first.refresh);
        assert.equal(res.status, 401);
        assert.equal(await sessionsOf('user@example.com'), 0);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - the person is not disabled in CloudTAK, so a reactivated account signs in again', async () => {
    try {
        const profile = await flight.config!.models.Profile.from('user@example.com');
        assert.equal(profile.disabled, false);
        answer({ active: true, groups: [] });
        const again = await login();
        assert.equal((await refresh(again.refresh)).status, 200);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - a System Administrator taken out of the group is demoted', async () => {
    try {
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: true });
        answer({ active: true, groups: ['tak_Response - Waikato'] });
        const session = await login();
        assert.equal(access(session.token), 'admin');

        const res = await refresh(session.refresh);
        assert.equal(res.status, 200);
        assert.equal(access(res.body.token), 'user');
        assert.equal(res.body.access, 'user');
        assert.equal((await flight.config!.models.Profile.from('user@example.com')).system_admin, false);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - losing the System Administrator group closes the WebSockets the role allowed', async () => {
    await flight.config!.models.Profile.commit('user@example.com', { system_admin: true, agency_admin: [] });
    answer({ active: true, groups: [] });
    const session = await login();
    const connection = await open('1', session.token);
    const own = await open('user@example.com', session.token);
    try {
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal(await Promise.race([connection.closed, sleep(5000, false)]), true);
        assert.equal(await Promise.race([own.closed, sleep(500, false)]), false);
    } finally {
        connection.conn.terminate();
        own.conn.terminate();
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: false, agency_admin: [] });
    }
});

test('POST: api/login/refresh - losing the Agency Administrator group closes the WebSockets the role allowed', async () => {
    await flight.config!.models.Profile.commit('user@example.com', { system_admin: true, agency_admin: [3] });
    answer({ active: true, groups: ['CloudTAKSystemAdmin'] });
    const session = await login();
    const connection = await open('1', session.token);
    const own = await open('user@example.com', session.token);
    try {
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal(await Promise.race([connection.closed, sleep(5000, false)]), true);
        assert.equal(await Promise.race([own.closed, sleep(500, false)]), false);
    } finally {
        connection.conn.terminate();
        own.conn.terminate();
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: false, agency_admin: [] });
    }
});

test('POST: api/login/refresh - a person added to the System Administrator group is promoted', async () => {
    try {
        answer({ active: true, groups: ['CloudTAKSystemAdmin'] });
        const session = await login();
        assert.equal(access(session.token), 'user');

        const res = await refresh(session.refresh);
        assert.equal(res.status, 200);
        assert.equal(access(res.body.token), 'admin');
        assert.equal((await flight.config!.models.Profile.from('user@example.com')).system_admin, true);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - agency groups set the agency administrator roles', async () => {
    try {
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: false, agency_admin: [] });
        answer({ active: true, groups: ['CloudTAKAgency7', 'CloudTAKAgency3', 'CloudTAKAgencyX', 'tak_Response - Waikato'] });
        const session = await login();
        const res = await refresh(session.refresh);
        assert.equal(res.status, 200);
        assert.equal(access(res.body.token), 'agency');
        const profile = await flight.config!.models.Profile.from('user@example.com');
        assert.deepEqual([...(profile.agency_admin || [])].sort((a, b) => a - b), [3, 7]);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - roles that did not change are left alone', async () => {
    try {
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: false, agency_admin: [7, 3] });
        const before = (await flight.config!.models.Profile.from('user@example.com')).updated;
        answer({ active: true, groups: ['CloudTAKAgency3', 'CloudTAKAgency7'] });
        const session = await login();
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal((await flight.config!.models.Profile.from('user@example.com')).updated, before);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - Authentik not answering changes nothing', async () => {
    try {
        await flight.config!.models.Profile.commit('user@example.com', { system_admin: true, agency_admin: [] });
        answer(new Error('connect ECONNREFUSED'));
        const session = await login();
        const res = await refresh(session.refresh);
        assert.equal(res.status, 200);
        assert.equal(access(res.body.token), 'admin');
        assert.equal(await sessionsOf('user@example.com') > 0, true);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - Authentik is asked once in a few minutes for the same person', async () => {
    try {
        answer({ active: true, groups: ['CloudTAKSystemAdmin'] });
        const session = await login();
        const first = await refresh(session.refresh);
        assert.equal(first.status, 200);
        const second = await refresh(first.body.refresh);
        assert.equal(second.status, 200);
        assert.equal(lookup.callCount, 1);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - a local-only account is not checked', async () => {
    try {
        process.env.LOCAL_ONLY_ACCOUNTS = 'user@example.com';
        answer({ active: false, groups: [] });
        const session = await login();
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal(lookup.callCount, 0);
    } catch (err) {
        assert.ifError(err);
    } finally {
        delete process.env.LOCAL_ONLY_ACCOUNTS;
    }
});

test('POST: api/login/refresh - nothing is checked when SSO is off', async () => {
    try {
        process.env.OIDC_ENABLED = 'false';
        answer({ active: false, groups: [] });
        const session = await login();
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal(lookup.callCount, 0);
    } catch (err) {
        assert.ifError(err);
    } finally {
        process.env.OIDC_ENABLED = 'true';
    }
});

test('POST: api/login/refresh - nothing is checked without an Authentik API token', async () => {
    const arn = process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
    try {
        delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
        answer({ active: false, groups: [] });
        const session = await login();
        assert.equal((await refresh(session.refresh)).status, 200);
        assert.equal(lookup.callCount, 0);
    } catch (err) {
        assert.ifError(err);
    } finally {
        process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = arn;
    }
});

test('stop: restore the environment', async () => {
    Sinon.restore();
    delete process.env.OIDC_ENABLED;
    delete process.env.AUTHENTIK_URL;
    delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
});

flight.landing();
