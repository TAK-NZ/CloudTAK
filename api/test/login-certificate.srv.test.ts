import test, { mock } from 'node:test';
import assert from 'node:assert';
import ws from 'ws';
import Flight from './flight.js';
import { rawDataToString } from '../common/stringify.js';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';
import Provider from '../stateless/lib/provider.js';
import { resetCertAutoRenew } from '../stateless/lib/cert-auto-renew.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });
flight.server('admin@example.com', 'password123');

let token: string;

async function currentCert(): Promise<string | undefined> {
    return (await flight.config!.models.Profile.from('user@example.com')).auth?.cert;
}

async function breakCert(): Promise<void> {
    const profile = await flight.config!.models.Profile.from('user@example.com');
    await flight.config!.models.Profile.commit('user@example.com', {
        auth: { ...profile.auth!, cert: 'not-a-certificate' },
    });
}

test('GET: api/login/certificate - valid certificate', async () => {
    const login = await flight.fetch('/api/login', {
        method: 'POST',
        body: { username: 'user@example.com', password: 'password123' },
    }, true);
    token = login.body.token;

    const res = await flight.fetch('/api/login/certificate', {
        method: 'GET',
        auth: { bearer: token },
    }, true);

    assert.deepEqual(res.body, {});
});

test('GET: api/login/certificate - requires a login', async () => {
    const res = await flight.fetch('/api/login/certificate', { method: 'GET' }, false);
    assert.equal(res.status, 401);
});

test('POST: api/login/certificate - a working certificate is kept', async () => {
    const before = await currentCert();

    const res = await flight.fetch('/api/login/certificate', {
        method: 'POST',
        auth: { bearer: token },
        body: { password: 'password123' },
    }, true);

    assert.deepEqual(res.body, {});
    assert.equal(await currentCert(), before);
});

test('POST: api/login/certificate - renews within the session & closes open sockets', async () => {
    const url = new URL(flight.base.replace(/^http/, 'ws'));
    url.searchParams.append('format', 'geojson');
    url.searchParams.append('connection', 'user@example.com');
    url.searchParams.append('token', token);

    const conn = new ws(url);
    const received: string[] = [];
    const closed = new Promise<void>((resolve) => conn.on('close', () => resolve()));

    await new Promise<void>((resolve, reject) => {
        conn.on('error', reject);
        conn.on('message', (data) => {
            const msg = JSON.parse(rawDataToString(data)) as { type: string };
            received.push(msg.type);
            if (msg.type === 'connected') resolve();
        });
    });

    await breakCert();

    const status = await flight.fetch('/api/login/certificate', {
        method: 'GET',
        auth: { bearer: token },
    }, true);
    assert.deepEqual(status.body, { certRenewalRequired: true, certExpired: true });

    const res = await flight.fetch('/api/login/certificate', {
        method: 'POST',
        auth: { bearer: token },
        body: { password: 'password123' },
    }, true);
    assert.deepEqual(res.body, {});

    await closed;
    assert.ok(!received.includes('logout'));
    assert.match(String(await currentCert()), /BEGIN CERTIFICATE/);

    const sessions = await flight.fetch('/api/user/user@example.com/session', {
        method: 'GET',
        auth: { bearer: token },
    }, true);
    assert.equal(sessions.body.total, 1);
});

async function loginAgain(): Promise<string> {
    const login = await flight.fetch('/api/login', {
        method: 'POST',
        body: { username: 'user@example.com', password: 'password123' },
    }, true);
    return login.body.token;
}

async function sessions(): Promise<number> {
    return (await flight.config!.models.ProfileSession.idsFor('user@example.com')).length;
}

function sso(account: { active: boolean, groups: string[] } | null, issued?: { cert: string, key: string, ca?: string[] }): { enrolled: () => number, undo: () => void } {
    resetCertAutoRenew();
    process.env.OIDC_ENABLED = 'true';
    process.env.AUTHENTIK_URL = 'https://authentik.example.com';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:token';
    let enrolled = 0;
    mock.method(AuthentikProvider, 'init', async () => ({
        lookupUser: async () => account,
        enrollUserCertificate: async () => {
            enrolled++;
            return issued ?? (await flight.config!.models.Profile.from('user@example.com')).auth!;
        },
    }));
    mock.method(console, 'error', () => {});

    return {
        enrolled: () => enrolled,
        undo: () => {
            mock.restoreAll();
            delete process.env.OIDC_ENABLED;
            delete process.env.AUTHENTIK_URL;
            delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
            resetCertAutoRenew();
        },
    };
}

test('GET: api/login/certificate - renews by itself when Authentik can sign it, asking for no password', async () => {
    const good = (await flight.config!.models.Profile.from('user@example.com')).auth!;
    await breakCert();
    const idp = sso({ active: true, groups: [] }, good);

    try {
        const res = await flight.fetch('/api/login/certificate', {
            method: 'GET',
            auth: { bearer: token },
        }, true);

        assert.deepEqual(res.body, {});
        assert.equal(idp.enrolled(), 1);
        assert.equal(await currentCert(), good.cert);
    } finally {
        idp.undo();
    }
});

test('GET: api/login/certificate - an account that is locked in Authentik gets no certificate and loses its sessions', async () => {
    token = await loginAgain();
    await breakCert();
    const idp = sso({ active: false, groups: [] });

    try {
        const res = await flight.fetch('/api/login/certificate', {
            method: 'GET',
            auth: { bearer: token },
        }, false);

        assert.equal(res.status, 401);
        assert.equal(idp.enrolled(), 0);
        assert.equal(await sessions(), 0);
        assert.equal(await currentCert(), 'not-a-certificate');
    } finally {
        idp.undo();
    }
});

test('GET: api/login/certificate - a certificate TAK Server rejects is not replaced, the person signs in again', async () => {
    token = await loginAgain();
    const before = await currentCert();
    const idp = sso({ active: true, groups: [] });
    mock.method(Provider.prototype, 'probe', async () => ({ accepted: false, reason: 'revoked' }));

    try {
        assert.equal(await sessions(), 1);

        const res = await flight.fetch('/api/login/certificate', {
            method: 'GET',
            auth: { bearer: token },
        }, false);

        assert.equal(res.status, 401);
        assert.equal(idp.enrolled(), 0);
        assert.equal(await sessions(), 0);
        assert.equal(await currentCert(), before);
    } finally {
        idp.undo();
    }
});

test('POST: api/login/refresh - a certificate TAK Server rejects ends the session instead of asking for a password', async () => {
    const login = await flight.fetch('/api/login', {
        method: 'POST',
        body: { username: 'user@example.com', password: 'password123' },
    }, true);
    const idp = sso({ active: true, groups: [] });
    mock.method(Provider.prototype, 'probe', async () => ({ accepted: false, reason: 'revoked' }));

    try {
        const res = await flight.fetch('/api/login/refresh', {
            method: 'POST',
            body: { refresh: login.body.refresh },
        }, false);

        assert.equal(res.status, 401);
        assert.equal(idp.enrolled(), 0);
        assert.equal(await sessions(), 0);
    } finally {
        idp.undo();
    }
});
