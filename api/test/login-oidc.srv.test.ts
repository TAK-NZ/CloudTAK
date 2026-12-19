import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import Sinon from 'sinon';
import Flight from './flight.js';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.server('admin@example.com', 'password123');

let idpUrl = '';
let userinfoEmail = 'Admin@Example.com';
let userinfoGroups: string[] = [];

const idp = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
        res.end(JSON.stringify({
            authorization_endpoint: `${idpUrl}/authorize`,
            token_endpoint: `${idpUrl}/token`,
            userinfo_endpoint: `${idpUrl}/userinfo`,
        }));
    } else if (req.method === 'POST' && req.url === '/token') {
        res.end(JSON.stringify({
            access_token: 'idp-access-token',
            token_type: 'Bearer',
        }));
    } else if (req.method === 'GET' && req.url === '/userinfo') {
        if (req.headers.authorization !== 'Bearer idp-access-token') {
            res.statusCode = 401;
            res.end(JSON.stringify({ error: 'invalid_token' }));
        } else {
            res.end(JSON.stringify({ sub: 'test-subject', email: userinfoEmail, groups: userinfoGroups }));
        }
    } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not_found' }));
    }
});

test('start: mock OIDC IdP', async () => {
    await new Promise<void>(resolve => idp.listen(0, '127.0.0.1', resolve));
    idpUrl = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;

    process.env.OIDC_ENABLED = 'true';
    process.env.OIDC_DISCOVERY_URL = `${idpUrl}/.well-known/openid-configuration`;
    process.env.OIDC_CLIENT_ID = 'test-client';
    process.env.OIDC_CLIENT_SECRET = 'test-secret';
});

/**
 * Complete the browser side of the SSO flow: obtain the IdP redirect,
 * then hit the callback with the state and a fake code, returning the
 * callback's redirect location
 */
async function ssoLogin(): Promise<URL> {
    const { state, cookie } = await ssoStart();

    const cb = await fetch(
        `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(state)}`,
        { redirect: 'manual', headers: { Cookie: cookie } },
    );

    assert.equal(cb.status, 302);

    return new URL(String(cb.headers.get('location')), flight.base);
}

/**
 * Begin a login the way a browser does: the IdP redirect carries `state` and
 * the response sets the cookie that binds the login to this browser
 */
async function ssoStart(query = ''): Promise<{ state: string; cookie: string; setCookie: string }> {
    const start = await fetch(`${flight.base}/api/login/oidc${query}`, { redirect: 'manual' });
    assert.equal(start.status, 302);

    const state = new URL(String(start.headers.get('location'))).searchParams.get('state');
    assert.ok(state);

    const setCookie = start.headers.get('set-cookie');
    assert.ok(setCookie, 'Expected /login/oidc to set the browser binding cookie');

    return { state, setCookie, cookie: setCookie.split(';')[0] };
}

function ssoPayload(location: URL): {
    access: string;
    email: string;
    session: string;
    token: string;
    redirect?: string;
} {
    assert.ok(location.hash.startsWith('#sso='), `Expected #sso= fragment, got: ${location}`);
    return JSON.parse(Buffer.from(location.hash.slice('#sso='.length), 'base64url').toString());
}

test('GET: api/login/oidc - disabled returns a redirect to /login with sso_error', async () => {
    try {
        delete process.env.OIDC_ENABLED;

        const res = await fetch(`${flight.base}/api/login/oidc`, { redirect: 'manual' });
        assert.equal(res.status, 302);
        const location = new URL(String(res.headers.get('location')), flight.base);
        assert.equal(location.pathname, '/login');
        assert.ok(location.searchParams.get('sso_error'));
    } finally {
        process.env.OIDC_ENABLED = 'true';
    }
});

test('GET: api/login/oidc/callback - first-time SSO login creates a profile and returns a session', async () => {
    userinfoEmail = 'newuser@example.com';
    userinfoGroups = [];

    const location = await ssoLogin();
    const payload = ssoPayload(location);

    assert.equal(payload.email, 'newuser@example.com');
    assert.equal(payload.access, 'user');
    assert.ok(payload.token);
    assert.ok(payload.session);
});

test('GET: api/login/oidc/callback - CloudTAKSystemAdmin group grants admin access', async () => {
    userinfoEmail = 'sysadmin@example.com';
    userinfoGroups = ['CloudTAKSystemAdmin'];

    const location = await ssoLogin();
    const payload = ssoPayload(location);

    assert.equal(payload.email, 'sysadmin@example.com');
    assert.equal(payload.access, 'admin');
});

test('GET: api/login/oidc/callback - email claim is lowercased for lookup', async () => {
    // admin@example.com already exists (created by flight.user()) as a system
    // admin. Role membership is re-synced from the IdP's groups claim on every
    // OIDC login, so the CloudTAKSystemAdmin group must be present here or the
    // account would be demoted to a regular user.
    userinfoEmail = 'Admin@Example.com';
    userinfoGroups = ['CloudTAKSystemAdmin'];

    const location = await ssoLogin();
    const payload = ssoPayload(location);

    assert.equal(payload.email, 'admin@example.com');
    assert.equal(payload.access, 'admin');
});

test('GET: api/login/oidc/callback - LOCAL_ONLY_ACCOUNTS redirects with local=true, not just sso_error', async () => {
    // Regression test for an infinite redirect loop: this redirect used to omit
    // `local=true`, so under OIDC_FORCED, Login.vue's forced-SSO auto-redirect
    // (gated on `!route.query.local`) would see no `local` param and immediately
    // send the browser back to SSO, which re-authenticates as the same
    // local-only account and lands back here - forever, with the error message
    // never shown because nothing on the frontend read `sso_error` either.
    userinfoEmail = 'ckadmin@example.com';
    userinfoGroups = [];
    process.env.LOCAL_ONLY_ACCOUNTS = 'ckadmin@example.com';

    try {
        const location = await ssoLogin();
        assert.equal(location.pathname, '/login');
        assert.equal(location.searchParams.get('local'), 'true');
        assert.ok(location.searchParams.get('sso_error'));
    } finally {
        delete process.env.LOCAL_ONLY_ACCOUNTS;
    }
});

test('GET: api/login/oidc/callback - invalid state is rejected', async () => {
    const res = await fetch(
        `${flight.base}/api/login/oidc/callback?code=test-code&state=not-a-real-jwt`,
        { redirect: 'manual' },
    );
    assert.equal(res.status, 302);
    const location = new URL(String(res.headers.get('location')), flight.base);
    assert.ok(location.searchParams.get('sso_error'));
});

/** A state as /login/oidc signs it, that ran out `ago` seconds ago */
function expiredState(payload: Record<string, unknown>, ago = 1800, secret = flight.config!.SigningSecret): string {
    return jwt.sign({ t: 'oidc', n: 'nonce', ...payload }, secret, { expiresIn: -ago });
}
async function callbackWith(state: string): Promise<URL> {
    const res = await fetch(
        `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(state)}`,
        { redirect: 'manual' },
    );
    assert.equal(res.status, 302);
    return new URL(String(res.headers.get('location')), flight.base);
}
test('GET: api/login/oidc/callback - an expired state starts the login again instead of failing', async () => {
    const location = await callbackWith(expiredState({ r: '/menu/settings' }));
    assert.equal(location.pathname, '/api/login/oidc');
    assert.equal(location.searchParams.get('redirect'), '/menu/settings');
    assert.equal(location.searchParams.get('sso_error'), null);
    assert.equal(location.searchParams.get('app_challenge'), null);
});
test('GET: api/login/oidc/callback - an expired state without a destination restarts without one', async () => {
    const location = await callbackWith(expiredState({}));
    assert.equal(location.pathname + location.search, '/api/login/oidc');
});
test('GET: api/login/oidc/callback - the login started again from an expired state completes', async () => {
    userinfoEmail = 'restart@example.com';
    userinfoGroups = [];
    const restart = await callbackWith(expiredState({ r: '/menu/settings' }));
    const { state, cookie } = await ssoStart(restart.search);
    const cb = await fetch(
        `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(state)}`,
        { redirect: 'manual', headers: { Cookie: cookie } },
    );
    assert.equal(cb.status, 302);
    const payload = ssoPayload(new URL(String(cb.headers.get('location')), flight.base));
    assert.equal(payload.email, 'restart@example.com');
    assert.equal(payload.redirect, '/menu/settings');
});
test('GET: api/login/oidc/callback - an expired app login starts again with the same challenge', async () => {
    const challenge = appPkce().challenge;
    const location = await callbackWith(expiredState({ c: challenge }));
    assert.equal(location.pathname, '/api/login/oidc');
    assert.equal(location.searchParams.get('app_challenge'), challenge);
    assert.equal(location.searchParams.get('sso_error'), null);
});
test('GET: api/login/oidc/callback - an expired state that is not ours still fails', async () => {
    const location = await callbackWith(expiredState({}, 1800, 'some-other-secret'));
    assert.equal(location.pathname, '/login');
    assert.ok(location.searchParams.get('sso_error'));
});
test('GET: api/login/oidc/callback - an expired token of another kind does not restart a login', async () => {
    const location = await callbackWith(expiredState({ t: 'oidc-app' }));
    assert.equal(location.pathname, '/login');
    assert.ok(location.searchParams.get('sso_error'));
});
test('GET: api/login/oidc/callback - an IdP error is still reported when the state has expired', async () => {
    const res = await fetch(
        `${flight.base}/api/login/oidc/callback?error=access_denied&state=${encodeURIComponent(expiredState({}))}`,
        { redirect: 'manual' },
    );
    const location = new URL(String(res.headers.get('location')), flight.base);
    assert.equal(location.pathname, '/login');
    assert.equal(location.searchParams.get('sso_error'), 'access_denied');
});
test('GET: api/login/oidc - binds the login to the browser with an httpOnly cookie', async () => {
    const { setCookie } = await ssoStart();

    assert.match(setCookie, /^cloudtak-oidc=[A-Za-z0-9_-]{43};/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\/api\/login\/oidc(;|$)/);
});

test('GET: api/login/oidc/callback - rejects a state that was not started in this browser', async () => {
    userinfoEmail = 'csrf@example.com';
    userinfoGroups = [];

    // A victim's browser is sent the attacker's callback URL: it holds no
    // cookie, or one from some other login attempt
    const { state } = await ssoStart();
    const other = await ssoStart();

    for (const headers of [{} as Record<string, string>, { Cookie: other.cookie }, { Cookie: 'cloudtak-oidc=' }]) {
        const cb = await fetch(
            `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(state)}`,
            { redirect: 'manual', headers },
        );

        assert.equal(cb.status, 302);
        const location = new URL(String(cb.headers.get('location')), flight.base);
        assert.equal(location.pathname, '/login');
        assert.equal(location.hash, '');
        assert.match(String(location.searchParams.get('sso_error')), /not started in this browser/);
    }
});

test('GET: api/login/oidc/callback - the binding cookie is cleared once the callback has run', async () => {
    userinfoEmail = 'replay@example.com';
    userinfoGroups = [];

    const { state, cookie } = await ssoStart();
    const url = `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(state)}`;

    const cb = await fetch(url, { redirect: 'manual', headers: { Cookie: cookie } });
    assert.ok(new URL(String(cb.headers.get('location')), flight.base).hash.startsWith('#sso='));
    assert.match(String(cb.headers.get('set-cookie')), /cloudtak-oidc=;/);
});

/**
 * Mobile app flow: the app holds a verifier, the browser only sees its hash,
 * and the callback hands back a one-time code through the app's URL scheme
 */
function appPkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
async function appSsoCallback(challenge: string, cookie?: string): Promise<Response> {
    const start = await ssoStart(`?app_challenge=${challenge}`);

    return await fetch(
        `${flight.base}/api/login/oidc/callback?code=test-code&state=${encodeURIComponent(start.state)}`,
        { redirect: 'manual', headers: { Cookie: cookie ?? start.cookie } },
    );
}

async function appCode(challenge: string): Promise<string> {
    const cb = await appSsoCallback(challenge);
    assert.equal(cb.status, 200, String(cb.headers.get('location')));
    const html = await cb.text();
    const match = html.match(/nz\.tak\.app:\/\/login\?code=([^"&]+)/);
    assert.ok(match, `Expected an app link with a code, got: ${html}`);
    return decodeURIComponent(match[1]);
}
test('GET: api/login/oidc - malformed app_challenge is rejected', async () => {
    const res = await fetch(`${flight.base}/api/login/oidc?app_challenge=short`, { redirect: 'manual' });
    assert.equal(res.status, 400);
});
test('POST: api/login/oidc/exchange - app SSO login returns a session for the matching verifier', async () => {
    userinfoEmail = 'appuser@example.com';
    userinfoGroups = [];
    const { verifier, challenge } = appPkce();
    const code = await appCode(challenge);
    const res = await fetch(`${flight.base}/api/login/oidc/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, verifier }),
    });
    assert.equal(res.status, 200);
    const login = await res.json() as { email: string; access: string; token: string; refresh: string; session: string };
    assert.equal(login.email, 'appuser@example.com');
    assert.equal(login.access, 'user');
    assert.ok(login.token);
    assert.ok(login.refresh);
    assert.ok(login.session);
});
test('POST: api/login/oidc/exchange - the code is useless without the original verifier', async () => {
    userinfoEmail = 'appuser@example.com';
    userinfoGroups = [];
    const { challenge } = appPkce();
    const code = await appCode(challenge);
    const res = await fetch(`${flight.base}/api/login/oidc/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, verifier: appPkce().verifier }),
    });
    assert.equal(res.status, 401);
});
test('POST: api/login/oidc/exchange - rejects a code that was not issued by the callback', async () => {
    const { verifier } = appPkce();
    const res = await fetch(`${flight.base}/api/login/oidc/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'not-a-real-code', verifier }),
    });
    assert.equal(res.status, 401);
});
test('GET: api/login/oidc/callback - app login without the browser cookie returns to the app with an error', async () => {
    userinfoEmail = 'appuser@example.com';
    userinfoGroups = [];

    const cb = await appSsoCallback(appPkce().challenge, 'cloudtak-oidc=wrong');
    assert.equal(cb.status, 200);

    const html = await cb.text();
    assert.match(html, /nz\.tak\.app:\/\/login\?sso_error=/);
    assert.ok(!html.includes('code='), 'No login code may be issued');
});

test('GET: api/login/oidc/callback - app login failures return to the app, not the web page', async () => {
    process.env.LOCAL_ONLY_ACCOUNTS = 'localonly@example.com';
    userinfoEmail = 'localonly@example.com';
    userinfoGroups = [];
    try {
        const cb = await appSsoCallback(appPkce().challenge);
        assert.equal(cb.status, 200);
        assert.match(await cb.text(), /nz\.tak\.app:\/\/login\?sso_error=/);
    } finally {
        delete process.env.LOCAL_ONLY_ACCOUNTS;
    }
});
test('PUT: env - enable OIDC_FORCED', async () => {
    process.env.OIDC_FORCED = 'true';
});

test('POST: api/login - rejected for non-admin when OIDC_FORCED', async () => {
    try {
        const res = await flight.fetch('/api/login', {
            method: 'POST',
            body: {
                username: 'newuser@example.com',
                password: 'irrelevant',
            },
        }, false);

        assert.equal(res.status, 403);
        assert.equal(res.body.message, 'Local login is restricted to system admins. Please use SSO.');
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login - allowed for system admin when OIDC_FORCED', async () => {
    try {
        const res = await flight.fetch('/api/login', {
            method: 'POST',
            body: {
                username: 'admin@example.com',
                password: 'password123',
            },
        }, false);

        assert.ok(res.body.token);
        delete res.body.token;
        assert.ok(res.body.session);
        delete res.body.session;
        assert.ok(res.body.refresh);
        delete res.body.refresh;

        assert.deepEqual(res.body, {
            access: 'admin',
            email: 'admin@example.com',
        });
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET: api/login/oidc/callback - Authentik attribute sync populates callsign/group/role and suppresses the Welcome dialog', async () => {
    // Regression test for: new SSO users were shown the "Welcome" callsign/
    // group/role dialog even when Authentik attribute sync had already
    // populated real values, because the frontend (and the isFirstLogin
    // check in login.ts) suppress that dialog based on `profile.created ===
    // profile.updated`, and nothing in the sync path used to bump `updated`.
    userinfoEmail = 'attributesync@example.com';
    userinfoGroups = [];

    process.env.AUTHENTIK_URL = 'http://authentik.invalid';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:fake:fake:secret:fake';

    Sinon.stub(AuthentikProvider.prototype, 'auth').resolves({
        expires: new Date(Date.now() + 60_000),
        token: 'fake-authentik-token',
    });

    // enrollUserCertificate is exercised elsewhere (login.srv.test.ts /
    // OIDC_FORCED tests above) via the real HTTP mock TAK server - stub it
    // here purely so this test can focus on the attribute-sync/updated-bump
    // behaviour without also having to mock the Authentik core API user
    // lookup + password endpoints it depends on internally.
    Sinon.stub(AuthentikProvider.prototype, 'enrollUserCertificate').resolves({
        cert: '',
        key: '',
        ca: [],
    });

    Sinon.stub(AuthentikProvider.prototype, 'login').resolves({
        id: 42,
        name: 'Attribute Sync User',
        phone: null,
        system_admin: false,
        agency_admin: [],
        tak_callsign: 'ATTRSYNC',
        tak_group: 'Blue',
        tak_role: 'Team Lead',
    });

    try {
        const location = await ssoLogin();
        const payload = ssoPayload(location);
        assert.equal(payload.email, 'attributesync@example.com');

        const res = await fetch(`${flight.base}/api/profile`, {
            headers: { Authorization: `Bearer ${payload.token}` },
        });
        const profile = await res.json();

        assert.equal(profile.tak_callsign, 'ATTRSYNC');
        assert.equal(profile.tak_group, 'Blue');
        assert.equal(profile.tak_role, 'Team Lead');

        // The core regression check: created !== updated once real Authentik
        // attributes have been synced in, which is exactly what the frontend's
        // hasNoConfiguration() and the backend's isFirstLogin check rely on to
        // decide whether to show the "Welcome" dialog again.
        assert.notEqual(
            profile.updated, profile.created,
            'Profile.updated must be bumped once Authentik attribute sync succeeds, otherwise the Welcome dialog keeps reappearing',
        );
    } finally {
        Sinon.restore();
        delete process.env.AUTHENTIK_URL;
        delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
    }
});

test('stop: mock OIDC IdP', async () => {
    delete process.env.OIDC_ENABLED;
    delete process.env.OIDC_FORCED;
    delete process.env.OIDC_DISCOVERY_URL;
    delete process.env.OIDC_CLIENT_ID;
    delete process.env.OIDC_CLIENT_SECRET;

    await new Promise<void>((resolve, reject) => {
        idp.close(err => err ? reject(err) : resolve());
    });
});

flight.landing();
