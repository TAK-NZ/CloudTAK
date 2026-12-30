import test from 'node:test';
import assert from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import Sinon from 'sinon';
import Flight from './flight.js';
import { clearDiscoveryCache } from '../stateless/lib/oidc.js';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';

function client(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString('base64url');

    return {
        verifier,
        challenge: createHash('sha256').update(verifier).digest('base64url'),
    };
}

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ admin: false });
flight.server('admin@example.com', 'password123');

test('PUT: api/config - enable OIDC enforcement', async () => {
    try {
        const res = await flight.fetch('/api/config', {
            method: 'PUT',
            auth: {
                bearer: flight.token.admin,
            },
            body: {
                'oidc::enabled': true,
                'oidc::enforced': true,
            },
        }, false);

        assert.equal(res.status, 200);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login - non-admin rejected when OIDC enforced', async () => {
    try {
        const res = await flight.fetch('/api/login', {
            method: 'POST',
            body: {
                username: 'user@example.com',
                password: 'password123',
            },
        }, false);

        assert.equal(res.status, 403);
        assert.deepEqual(res.body, {
            status: 403,
            message: 'Username/Password login is restricted to System Administrators - Please use SSO',
            messages: [],
        });
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login - rejected login creates nothing when OIDC enforced', async () => {
    const res = await flight.fetch('/api/login', {
        method: 'POST',
        body: {
            username: 'ghost@example.com',
            password: 'password123',
        },
    }, false);

    assert.equal(res.status, 403);
    assert.equal(await flight.config!.models.Profile.optional('ghost@example.com'), undefined);
});

test('POST: api/login - System Administrator allowed when OIDC enforced', async () => {
    try {
        const res = await flight.fetch('/api/login', {
            method: 'POST',
            body: {
                username: 'admin@example.com',
                password: 'password123',
            },
        }, false);

        assert.equal(res.status, 200);
        assert.ok(res.body.token);
        assert.equal(res.body.access, 'admin');
        assert.equal(res.body.email, 'admin@example.com');
    } catch (err) {
        assert.ifError(err);
    }
});

test('PUT: api/config - disable OIDC enforcement, keep enabled', async () => {
    try {
        const res = await flight.fetch('/api/config', {
            method: 'PUT',
            auth: {
                bearer: flight.token.admin,
            },
            body: {
                'oidc::enabled': true,
                'oidc::enforced': false,
            },
        }, false);

        assert.equal(res.status, 200);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login - allowed when OIDC enabled but not enforced', async () => {
    try {
        const res = await flight.fetch('/api/login', {
            method: 'POST',
            auth: {
                bearer: flight.token.admin,
            },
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

test('GET: api/login/oidc - redirects with error when incomplete config', async () => {
    try {
        // enabled but missing discovery/client/secret → soft-fail redirect to login
        const res = await flight.fetch(`/api/login/oidc?challenge=${client().challenge}`, {
            method: 'GET',
            redirect: 'manual',
        }, { verify: false, json: false });

        assert.ok(res.status === 302 || res.status === 303);
        const location = res.headers.get('location') || '';
        assert.match(location, /\/login\?sso_error=/);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET: api/logout - redirects to login without a usable provider', async () => {
    try {
        const res = await flight.fetch('/api/logout', {
            method: 'GET',
            redirect: 'manual',
        }, { verify: false, json: false });

        assert.equal(res.status, 302);
        assert.equal(res.headers.get('location'), '/login');
    } catch (err) {
        assert.ifError(err);
    }
});

const IDP = 'https://idp.example';

const idp: {
    sub: string;
    username?: string;
    email?: string;
    groups: string[];
    token: string;
} = {
    sub: 'idp-jdoe',
    username: 'JDoe',
    email: 'jdoe@example.com',
    groups: [],
    token: JSON.stringify({ access_token: 'idp-access-token' }),
};

const originalFetch = globalThis.fetch;
let tokenRequest = new URLSearchParams();
let authorizeRequest = new URLSearchParams();

test('OIDC: mock Identity Provider', async () => {
    clearDiscoveryCache();

    // The client secret is injected from Secrets Manager, never stored in the settings table
    process.env.OIDC_CLIENT_SECRET = 'secret';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.startsWith(IDP)) return originalFetch(input, init);

        const json = { status: 200, headers: { 'Content-Type': 'application/json' } };

        if (url === `${IDP}/.well-known/openid-configuration`) {
            return new Response(JSON.stringify({
                authorization_endpoint: `${IDP}/authorize`,
                token_endpoint: `${IDP}/token`,
                userinfo_endpoint: `${IDP}/userinfo`,
                end_session_endpoint: `${IDP}/end-session/`,
            }), json);
        } else if (url === `${IDP}/token`) {
            tokenRequest = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
            return new Response(idp.token, json);
        } else if (url === `${IDP}/userinfo`) {
            return new Response(JSON.stringify({
                sub: idp.sub,
                ...(idp.username ? { preferred_username: idp.username } : {}),
                ...(idp.email ? { email: idp.email } : {}),
                groups: idp.groups,
            }), json);
        }

        return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    // What CDK writes through CLOUDTAK_Config_oidc_* - no secret
    const res = await flight.fetch('/api/config', {
        method: 'PUT',
        auth: {
            bearer: flight.token.admin,
        },
        body: {
            'oidc::enabled': true,
            'oidc::discovery': `${IDP}/.well-known/openid-configuration`,
            'oidc::client': 'cloudtak',
            'oidc::scopes': 'openid profile email groups',
        },
    }, false);

    assert.equal(res.status, 200);
});

async function begin(query: string): Promise<{ state: string; cookie: string; verifier: string }> {
    const res = await flight.fetch(`/api/login/oidc?${query}`, {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });

    assert.equal(res.status, 302);

    const location = new URL(res.headers.get('location') || '');
    assert.equal(location.origin + location.pathname, `${IDP}/authorize`);
    authorizeRequest = location.searchParams;

    const setCookie = res.headers.getSetCookie()[0] || '';
    assert.match(setCookie, /^cloudtak-oidc=[A-Za-z0-9_-]{43};/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\/api\/login\/oidc(;|$)/);

    const cookie = setCookie.split(';')[0];

    return {
        state: location.searchParams.get('state') || '',
        cookie,
        verifier: cookie.slice('cloudtak-oidc='.length),
    };
}

/**
 * @returns What the callback handed back to the client: the web login page
 * by redirect, or the mobile app by the link on the page it is shown
 */
async function callback(state: string, cookie?: string, app = false, scheme = 'nz.tak.app'): Promise<URLSearchParams> {
    const res = await flight.fetch(`/api/login/oidc/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
        method: 'GET',
        redirect: 'manual',
        headers: cookie ? { Cookie: cookie } : {},
    }, { verify: false, json: false });

    if (!app) {
        assert.equal(res.status, 302);

        const url = new URL(res.headers.get('location') || '', 'http://localhost');
        assert.equal(url.pathname, '/login');

        return url.searchParams;
    }

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);

    const link = String(res.body).match(/<a href="([^"]+)">/);
    assert.ok(link);
    assert.ok(link[1].startsWith(`${scheme}://login?`), `returns to ${scheme}, not ${link[1]}`);

    return new URLSearchParams(link[1].slice(`${scheme}://login?`.length).replace(/&amp;/g, '&'));
}

/**
 * A complete login as the Identity Provider's current user
 */
async function sso(app = false): Promise<{ outcome: URLSearchParams; verifier: string }> {
    const { verifier, challenge } = client();
    const { state, cookie } = await begin(`challenge=${challenge}${app ? '&app=true' : ''}`);

    return { outcome: await callback(state, cookie, app), verifier };
}

async function ssoError(): Promise<string | null> {
    const { outcome } = await sso();
    assert.equal(outcome.get('code'), null);
    return outcome.get('sso_error');
}

/**
 * A complete login, exchanged for a session
 */
async function session(): Promise<{ email: string; access: string; token: string }> {
    const { outcome, verifier } = await sso();
    assert.equal(outcome.get('sso_error'), null);

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier },
    }, true);

    return res.body;
}

/** The certificate step of an SSO login: Authentik is configured, and issues what the test says it does */
function authentik(enrol: () => Promise<{ ca: string[]; cert: string; key: string }>): Sinon.SinonStub {
    process.env.AUTHENTIK_URL = 'http://authentik.invalid';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:fake:fake:secret:fake';

    Sinon.stub(AuthentikProvider.prototype, 'auth').resolves({
        expires: new Date(Date.now() + 60_000),
        token: 'fake-authentik-token',
    });

    Sinon.stub(AuthentikProvider.prototype, 'login').rejects(new Error('No attributes in this test'));

    return Sinon.stub(AuthentikProvider.prototype, 'enrollUserCertificate').callsFake(enrol);
}

function restore(): void {
    Sinon.restore();
    delete process.env.AUTHENTIK_URL;
    delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
}

test('GET: api/login/oidc - requires a challenge', async () => {
    for (const query of ['', '?challenge=short']) {
        const res = await flight.fetch(`/api/login/oidc${query}`, {
            method: 'GET',
            redirect: 'manual',
        }, { verify: false, json: false });

        assert.equal(res.status, 400);
    }
});

test('GET: api/login/oidc - the browser keeps the PKCE verifier, the IdP only sees its challenge', async () => {
    const { verifier } = await begin(`challenge=${client().challenge}`);

    assert.equal(authorizeRequest.get('code_challenge_method'), 'S256');
    assert.equal(authorizeRequest.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
    assert.notEqual(authorizeRequest.get('code_challenge'), verifier);
    assert.ok(!String(authorizeRequest.get('state')).includes(verifier));
    assert.equal(authorizeRequest.get('scope'), 'openid profile email groups');
});

test('GET: api/login/oidc/callback - redeems the code with the PKCE verifier of the browser', async () => {
    idp.sub = 'idp-pkce';
    idp.username = 'pkce';
    idp.email = undefined;

    const { verifier, challenge } = client();
    const login = await begin(`challenge=${challenge}`);
    assert.ok((await callback(login.state, login.cookie)).get('code'));

    assert.equal(tokenRequest.get('code'), 'auth-code');
    assert.equal(tokenRequest.get('code_verifier'), login.verifier);
    assert.notEqual(login.verifier, verifier, 'The browser PKCE verifier is not the one of the client');
});

test('GET: api/login/oidc/callback - rejects a state from another browser', async () => {
    const { state } = await begin(`challenge=${client().challenge}`);
    const other = await begin(`challenge=${client().challenge}`);

    assert.equal((await callback(state)).get('sso_error'), 'Invalid OIDC State - Please try logging in again');
    assert.equal((await callback(state, 'cloudtak-oidc=forged')).get('sso_error'), 'Invalid OIDC State - Please try logging in again');
    assert.equal((await callback(state, other.cookie)).get('sso_error'), 'Invalid OIDC State - Please try logging in again');
});

test('GET: api/login/oidc/callback - the binding cookie is cleared once the callback has run', async () => {
    const { state, cookie } = await begin(`challenge=${client().challenge}`);

    const res = await flight.fetch(`/api/login/oidc/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
        method: 'GET',
        redirect: 'manual',
        headers: { Cookie: cookie },
    }, { verify: false, json: false });

    assert.match(res.headers.getSetCookie().join(';'), /cloudtak-oidc=;/);
});

test('GET: api/login/oidc/callback - a state that was not signed by this server is rejected', async () => {
    const forged = jwt.sign({ t: 'oidc', n: 'nonce', c: client().challenge }, 'some-other-secret', { expiresIn: 600 });
    assert.equal((await callback(forged, 'cloudtak-oidc=forged')).get('sso_error'), 'Invalid OIDC State - Please try logging in again');

    const otherKind = jwt.sign({ t: 'oidc-code', n: 'nonce', c: client().challenge }, flight.config!.SigningSecret, { expiresIn: 600 });
    assert.equal((await callback(otherKind, 'cloudtak-oidc=forged')).get('sso_error'), 'Invalid OIDC State - Please try logging in again');
});

/** A state as /login/oidc signs it, that ran out `ago` seconds ago */
function expiredState(payload: Record<string, unknown> = {}, ago = 1800): string {
    return jwt.sign({ t: 'oidc', n: 'nonce', c: client().challenge, ...payload }, flight.config!.SigningSecret, { expiresIn: -ago });
}

async function restartOf(state: string): Promise<URL> {
    const res = await flight.fetch(`/api/login/oidc/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });

    assert.equal(res.status, 302);
    return new URL(res.headers.get('location') || '', 'http://localhost');
}

test('GET: api/login/oidc/callback - a login that took too long starts again instead of failing', async () => {
    const { challenge } = client();
    const location = await restartOf(expiredState({ c: challenge }));

    assert.equal(location.pathname, '/api/login/oidc');
    assert.equal(location.searchParams.get('challenge'), challenge);
    assert.equal(location.searchParams.get('app'), null);
    assert.equal(location.searchParams.get('sso_error'), null);

    const app = await restartOf(expiredState({ c: challenge, a: true }));
    assert.equal(app.searchParams.get('challenge'), challenge);
    assert.equal(app.searchParams.get('app'), 'true');
});

test('GET: api/login/oidc/callback - the login started again from an expired state completes', async () => {
    idp.sub = 'idp-restart';
    idp.username = 'restart';

    const { verifier, challenge } = client();
    const restart = await restartOf(expiredState({ c: challenge }));
    const login = await begin(restart.searchParams.toString());
    const outcome = await callback(login.state, login.cookie);

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier },
    }, true);

    assert.equal(res.body.email, 'restart');
});

test('GET: api/login/oidc/callback - an IdP error is still reported when the state has expired', async () => {
    const res = await flight.fetch(`/api/login/oidc/callback?error=access_denied&state=${encodeURIComponent(expiredState())}`, {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });

    const location = new URL(res.headers.get('location') || '', 'http://localhost');
    assert.equal(location.pathname, '/login');
    assert.equal(location.searchParams.get('sso_error'), 'access_denied');
});

test('POST: api/login/oidc/exchange - provisions a new user by the Identity Provider username', async () => {
    idp.sub = 'idp-new';
    idp.username = 'NewUser';
    idp.email = 'new@example.com';
    idp.groups = [];

    const login = await session();

    assert.equal(login.email, 'newuser', 'The Profile is named by the username, in lowercase, not by the email');
    assert.equal(login.access, 'user');
    assert.ok(login.token);

    const profile = await flight.config!.models.Profile.from('newuser');
    assert.equal(profile.oidc_sub, 'idp-new');
    assert.equal(await flight.config!.models.Profile.optional('new@example.com'), undefined);
});

test('POST: api/login/oidc/exchange - the username of a later login finds the same user whatever its case', async () => {
    idp.username = 'newUSER';

    assert.equal((await session()).email, 'newuser');
    assert.equal((await flight.config!.models.Profile.optional('newuser'))?.oidc_sub, 'idp-new');
});

test('POST: api/login/oidc/exchange - falls back to the email when the provider sends no username', async () => {
    idp.sub = 'idp-email';
    idp.username = undefined;
    idp.email = ' Emailer@Example.COM ';

    assert.equal((await session()).email, 'emailer@example.com');
});

test('POST: api/login/oidc/exchange - the groups of the Identity Provider set the roles on every login', async () => {
    idp.sub = 'idp-roles';
    idp.username = 'roles';
    idp.email = undefined;
    idp.groups = ['CloudTAKSystemAdmin', 'CloudTAKAgency3'];

    assert.equal((await session()).access, 'admin');

    const profile = await flight.config!.models.Profile.from('roles');
    assert.equal(profile.system_admin, true);
    assert.deepEqual(profile.agency_admin, [3]);

    idp.groups = [];
    const revoke = Sinon.spy(flight.config!.hub!, 'wsRevoke');
    try {
        assert.equal((await session()).access, 'user');
        assert.equal((await flight.config!.models.Profile.from('roles')).system_admin, false);
        // The WebSockets opened with the old role are closed
        assert.deepEqual(revoke.args, [[{ elevated: ['roles'] }]]);

        revoke.resetHistory();
        await session();
        assert.deepEqual(revoke.args, []);
    } finally {
        revoke.restore();
    }
});

test('GET: api/login/oidc/callback - a username given to another Identity Provider account is refused until an admin unlinks the user', async () => {
    idp.sub = 'idp-impostor';
    idp.username = 'newuser';

    const refused = 'This username is linked to a different Identity Provider account - Contact your administrator';
    assert.equal(await ssoError(), refused);
    assert.equal((await flight.config!.models.Profile.from('newuser')).oidc_sub, 'idp-new');

    const unlink = await flight.fetch('/api/user/newuser', {
        method: 'PATCH',
        auth: { bearer: flight.token.admin },
        body: { oidc_sub: null },
    }, true);
    assert.equal(unlink.body.oidc_sub, null);

    assert.equal((await session()).email, 'newuser');
    assert.equal((await flight.config!.models.Profile.from('newuser')).oidc_sub, 'idp-impostor');
});

test('GET: api/login/oidc/callback - an Identity Provider account linked to one user does not log in as another', async () => {
    idp.sub = 'idp-impostor';
    idp.username = 'renamed';

    assert.equal(await ssoError(), 'This SSO identity is linked to a different user - Contact your administrator');
    assert.equal(await flight.config!.models.Profile.optional('renamed'), undefined);
});

test('GET: api/login/oidc/callback - a disabled user is refused before anything is issued', async () => {
    idp.sub = 'idp-disabled';
    idp.username = 'disabled';

    await flight.config!.models.Profile.generate({ username: 'disabled', disabled: true });

    const enrol = authentik(async () => ({ ca: [], cert: '', key: '' }));

    try {
        assert.equal(await ssoError(), 'User is disabled - Contact your administrator');
        assert.equal(enrol.callCount, 0, 'No certificate is issued to a disabled user');
        assert.equal((await flight.config!.models.Profile.from('disabled')).oidc_sub, null);
    } finally {
        restore();
    }
});

test('GET: api/login/oidc/callback - a local-only account is sent to the local login', async () => {
    idp.sub = 'idp-ckadmin';
    idp.username = 'ckadmin';
    process.env.LOCAL_ONLY_ACCOUNTS = 'ckadmin';

    try {
        assert.equal(await ssoError(), 'This account requires local login. Use /login?local=true');
        assert.equal(await flight.config!.models.Profile.optional('ckadmin'), undefined);
    } finally {
        delete process.env.LOCAL_ONLY_ACCOUNTS;
    }
});

test('GET: api/login/oidc/callback - a user without a usable certificate gets no session', async () => {
    idp.sub = 'idp-nocert';
    idp.username = 'nocert';

    const enrol = authentik(async () => { throw new Error('TAK Server refused'); });

    try {
        assert.equal(await ssoError(), 'The TAK Server did not issue a certificate for this account - Contact your administrator');
        assert.equal(enrol.callCount, 1);
    } finally {
        restore();
    }
});

test('GET: api/login/oidc/callback - an unreachable Authentik is not mistaken for a certificate', async () => {
    idp.sub = 'idp-down';
    idp.username = 'authentikdown';

    Sinon.stub(AuthentikProvider, 'init').rejects(new Error('connect ECONNREFUSED'));
    process.env.AUTHENTIK_URL = 'http://authentik.invalid';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:fake:fake:secret:fake';

    try {
        assert.equal(await ssoError(), 'The TAK Server did not issue a certificate for this account - Contact your administrator');
    } finally {
        restore();
    }
});

test('GET: api/login/oidc/callback - enrols the certificate with the access token of the user and tells the hub', async () => {
    idp.sub = 'idp-enrol';
    idp.username = 'Enrolled';

    const enrol = authentik(async () => ({ ca: ['ca'], cert: 'cert', key: 'key' }));

    try {
        assert.equal((await session()).email, 'enrolled');

        // Authentik knows the name as it spells it
        assert.deepEqual(enrol.firstCall.args.slice(0, 1), ['Enrolled']);
        assert.equal(enrol.firstCall.args[2], 'idp-access-token');
        assert.deepEqual((await flight.config!.models.Profile.from('enrolled')).auth, { ca: ['ca'], cert: 'cert', key: 'key' });
    } finally {
        restore();
    }
});

test('GET: api/login/oidc/callback - Authentik attribute sync populates callsign/group/role and suppresses the Welcome dialog', async () => {
    // The frontend (and the isFirstLogin check in login.ts) suppress the "Welcome" dialog based on
    // `profile.created === profile.updated`, so a sync that finds real values has to bump `updated`
    idp.sub = 'idp-attributes';
    idp.username = 'attributesync';

    authentik(async () => ({ ca: [], cert: '', key: '' }));
    (AuthentikProvider.prototype.login as unknown as Sinon.SinonStub).restore();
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
        const login = await session();
        assert.equal(login.email, 'attributesync');

        const res = await fetch(`${flight.base}/api/profile`, {
            headers: { Authorization: `Bearer ${login.token}` },
        });
        const profile = await res.json();

        assert.equal(profile.tak_callsign, 'ATTRSYNC');
        assert.equal(profile.tak_group, 'Blue');
        assert.equal(profile.tak_role, 'Team Lead');
        assert.notEqual(
            profile.updated, profile.created,
            'Profile.updated must be bumped once Authentik attribute sync succeeds, otherwise the Welcome dialog keeps reappearing',
        );

        // The role from Authentik is only the first-login default: the user's own choice
        // survives later logins, even with the attribute sync switched on
        const patched = await fetch(`${flight.base}/api/profile`, {
            method: 'PATCH',
            headers: { 'Authorization': `Bearer ${login.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ tak_role: 'Medic' }),
        });
        assert.equal(patched.status, 200);

        process.env.SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN = 'true';
        const again = await session();
        const later = await (await fetch(`${flight.base}/api/profile`, {
            headers: { Authorization: `Bearer ${again.token}` },
        })).json();
        assert.equal(later.tak_role, 'Medic');
        assert.equal(later.tak_role_locked, false);
        assert.equal(later.tak_callsign_locked, true);
    } finally {
        delete process.env.SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN;
        restore();
    }
});

test('POST: api/login/oidc/exchange - the code is useless without the verifier of the client that began the login', async () => {
    idp.sub = 'idp-pkce';
    idp.username = 'pkce';

    const { outcome } = await sso();

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier: client().verifier },
    }, false);
    assert.equal(res.status, 401);

    const garbage = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: 'not-a-real-code', verifier: client().verifier },
    }, false);
    assert.equal(garbage.status, 401);
});

test('POST: api/login/oidc/exchange - a user disabled after the callback gets no session', async () => {
    idp.sub = 'idp-pkce';
    idp.username = 'pkce';

    const { outcome, verifier } = await sso();
    await flight.config!.models.Profile.commit('pkce', { disabled: true });

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier },
    }, false);

    assert.equal(res.status, 403);
    await flight.config!.models.Profile.commit('pkce', { disabled: false });
});

test('GET: api/login/oidc/callback - hides internal errors', async () => {
    idp.token = JSON.stringify({ token_type: 'Bearer' });

    try {
        assert.equal(await ssoError(), 'OIDC Token Exchange did not return an access_token');
    } finally {
        idp.token = JSON.stringify({ access_token: 'idp-access-token' });
    }

    const original = globalThis.fetch;
    const fetching = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input instanceof Request ? input.url : input) === `${IDP}/token`) throw new Error('connect ECONNREFUSED 10.0.0.1');
        return await fetching(input, init);
    }) as typeof fetch;

    try {
        const message = await ssoError();
        assert.ok(!String(message).includes('10.0.0.1'));
    } finally {
        globalThis.fetch = original;
    }
});

/**
 * Mobile app flow: the app holds a verifier, the browser only sees its hash,
 * and the callback hands back a one-time code through the app's URL scheme
 */
test('POST: api/login/oidc/exchange - mobile app login', async () => {
    idp.sub = 'idp-app';
    idp.username = 'appuser';

    const { verifier, challenge } = client();
    const { state, cookie } = await begin(`challenge=${challenge}&app=true`);
    const outcome = await callback(state, cookie, true);

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier },
    }, true);

    assert.equal(res.body.email, 'appuser');
    assert.ok(res.body.refresh);
});

test('GET: api/login/oidc - builds before v14.20.0 begin the app login with app_challenge', async () => {
    idp.sub = 'idp-app';
    idp.username = 'appuser';

    const { verifier, challenge } = client();
    const { state, cookie } = await begin(`app_challenge=${challenge}&redirect=${encodeURIComponent('/menu')}`);
    const outcome = await callback(state, cookie, true);

    const res = await flight.fetch('/api/login/oidc/exchange', {
        method: 'POST',
        body: { code: outcome.get('code'), verifier },
    }, true);

    assert.equal(res.body.email, 'appuser');

    const bad = await flight.fetch('/api/login/oidc?app_challenge=short', {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });
    assert.equal(bad.status, 400);
});

test('GET: api/login/oidc/callback - app login failures return to the app, not the web page', async () => {
    const { challenge } = client();
    const { state } = await begin(`challenge=${challenge}&app=true`);

    const outcome = await callback(state, 'cloudtak-oidc=wrong', true);
    assert.equal(outcome.get('code'), null, 'No login code may be issued');
    assert.equal(outcome.get('sso_error'), 'Invalid OIDC State - Please try logging in again');
});

/**
 * Which app a login returns to. Upstream's CloudTAK app registers io.cloudtak.app and sends no scheme, and so does a
 * TAK.NZ build from before the app sent one: the server cannot tell them apart, so a request without a scheme gets the
 * default - nz.tak.app until the operator changes it - and an app that sends its scheme gets that one
 */
async function withAppSchemes(settings: { scheme?: string; schemes?: string }, run: () => Promise<void>): Promise<void> {
    const before = { scheme: process.env.MOBILE_APP_SCHEME, schemes: process.env.MOBILE_APP_SCHEMES };
    const set = (name: string, value?: string) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    };

    set('MOBILE_APP_SCHEME', settings.scheme);
    set('MOBILE_APP_SCHEMES', settings.schemes);
    try {
        await run();
    } finally {
        set('MOBILE_APP_SCHEME', before.scheme);
        set('MOBILE_APP_SCHEMES', before.schemes);
    }
}

test('GET: api/login/oidc - an app that sends its scheme is returned to that scheme', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        for (const scheme of ['io.cloudtak.app', 'nz.tak.app', 'IO.CloudTAK.app']) {
            idp.sub = 'idp-scheme';
            idp.username = 'schemeuser';
            const { verifier, challenge } = client();
            const { state, cookie } = await begin(`challenge=${challenge}&app=true&scheme=${scheme}`);
            const outcome = await callback(state, cookie, true, scheme.toLowerCase());

            const res = await flight.fetch('/api/login/oidc/exchange', {
                method: 'POST',
                body: { code: outcome.get('code'), verifier },
            }, true);
            assert.equal(res.body.email, 'schemeuser');
        }
    });
});

test('GET: api/login/oidc - an app that sends no scheme is returned to the default, whatever the allowed schemes', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        const { state, cookie } = await begin(`challenge=${challenge}&app=true`);
        await callback(state, cookie, true, 'nz.tak.app');
    });
});

test('GET: api/login/oidc - the default scheme can be changed without cutting off builds that name theirs', async () => {
    await withAppSchemes({ scheme: 'io.cloudtak.app', schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();

        // No scheme: upstream's app, or a TAK.NZ build from before the app sent one
        const upstream = await begin(`challenge=${challenge}&app=true`);
        await callback(upstream.state, upstream.cookie, true, 'io.cloudtak.app');

        // Our app says which it is
        const ours = await begin(`challenge=${challenge}&app=true&scheme=nz.tak.app`);
        await callback(ours.state, ours.cookie, true, 'nz.tak.app');

        // Builds before v14.20.0 were only ever our own app
        const legacy = await begin(`app_challenge=${challenge}`);
        await callback(legacy.state, legacy.cookie, true, 'nz.tak.app');
    });
});

test('GET: api/login/oidc - a scheme the server does not allow is refused', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        for (const scheme of ['com.example.other', 'javascript', 'https', 'nz.tak.app%3A%2F%2Fevil', '']) {
            const res = await flight.fetch(`/api/login/oidc?challenge=${challenge}&app=true&scheme=${scheme}`, {
                method: 'GET',
                redirect: 'manual',
            }, { verify: false, json: false });

            assert.equal(res.status, 400, `scheme "${scheme}"`);
            assert.equal(res.headers.get('set-cookie'), null);
        }
    });
});

test('GET: api/login/oidc - only the default scheme is allowed until the server lists more', async () => {
    await withAppSchemes({}, async () => {
        const { challenge } = client();
        const res = await flight.fetch(`/api/login/oidc?challenge=${challenge}&app=true&scheme=io.cloudtak.app`, {
            method: 'GET',
            redirect: 'manual',
        }, { verify: false, json: false });
        assert.equal(res.status, 400);

        const ok = await begin(`challenge=${challenge}&app=true&scheme=nz.tak.app`);
        await callback(ok.state, ok.cookie, true, 'nz.tak.app');
    });
});

test('GET: api/login/oidc - the web login ignores the scheme', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        const { state, cookie } = await begin(`challenge=${challenge}&scheme=com.example.other`);
        const outcome = await callback(state, cookie);
        assert.ok(outcome.get('code'));
    });
});

test('GET: api/login/oidc/callback - a failed app login returns to the scheme it began with', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        const { state } = await begin(`challenge=${challenge}&app=true&scheme=io.cloudtak.app`);
        const outcome = await callback(state, 'cloudtak-oidc=wrong', true, 'io.cloudtak.app');
        assert.equal(outcome.get('code'), null);
        assert.equal(outcome.get('sso_error'), 'Invalid OIDC State - Please try logging in again');
    });
});

test('GET: api/login/oidc/callback - a login that started again keeps the scheme it began with', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        const restart = await restartOf(expiredState({ c: challenge, a: true, s: 'io.cloudtak.app' }));
        assert.equal(restart.searchParams.get('app'), 'true');
        assert.equal(restart.searchParams.get('scheme'), 'io.cloudtak.app');

        const login = await begin(restart.searchParams.toString());
        await callback(login.state, login.cookie, true, 'io.cloudtak.app');

        // A login begun before the server knew about schemes has none, and the restart sends none
        const old = await restartOf(expiredState({ c: challenge, a: true }));
        assert.equal(old.searchParams.get('scheme'), null);
    });
});

test('GET: api/login/oidc/callback - a login that sent no scheme stores none, so a state from before the server knew them still works', async () => {
    await withAppSchemes({ schemes: 'nz.tak.app,io.cloudtak.app' }, async () => {
        const { challenge } = client();
        const { state, cookie } = await begin(`challenge=${challenge}&app=true`);
        const signed = jwt.decode(state) as Record<string, unknown>;
        assert.equal(signed.s, undefined);
        await callback(state, cookie, true, 'nz.tak.app');
    });
});


test('GET: api/logout - redirects to the provider end session endpoint', async () => {
    const res = await flight.fetch('/api/logout', {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });

    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${IDP}/end-session/?client_id=cloudtak`);
});

test('PUT: api/config - the client secret comes from the environment, not the settings table', async () => {
    assert.equal((await flight.config!.models.Setting.typedMany({ 'oidc::secret': '' }))['oidc::secret'], '');

    delete process.env.OIDC_CLIENT_SECRET;
    const res = await flight.fetch(`/api/login/oidc?challenge=${client().challenge}`, {
        method: 'GET',
        redirect: 'manual',
    }, { verify: false, json: false });
    assert.match(res.headers.get('location') || '', /sso_error=OIDC(\+|%20)authentication(\+|%20)is(\+|%20)not(\+|%20)fully(\+|%20)configured/);
    process.env.OIDC_CLIENT_SECRET = 'secret';
});

test('OIDC: restore fetch', async () => {
    globalThis.fetch = originalFetch;
    delete process.env.OIDC_CLIENT_SECRET;
    clearDiscoveryCache();

    const res = await flight.fetch('/api/config', {
        method: 'PUT',
        auth: { bearer: flight.token.admin },
        body: { 'oidc::enabled': false },
    }, false);
    assert.equal(res.status, 200);
});

flight.landing();
