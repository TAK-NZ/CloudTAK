import test from 'node:test';
import assert from 'node:assert';
import Err from '@openaddresses/batch-error';
import {
    authorizationUrl,
    clearDiscoveryCache,
    discovery,
    endSessionUrl,
    identityFromClaims,
    exchangeCode,
    userinfo,
    cookieValue,
    errorMessage,
    rolesFromGroups,
    allowedAppSchemes,
    defaultAppScheme,
    requestedAppScheme,
    type OIDCConfig,
    type OIDCDiscovery,
} from '../stateless/lib/oidc.js';

test('authorizationUrl sets OIDC authorize params', () => {
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 'secret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: 'openid profile email',
    };

    const url = new URL(authorizationUrl(disc, oidc, 'state-token'));
    assert.equal(url.origin + url.pathname, 'https://idp.example/authorize');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('client_id'), 'cloudtak');
    assert.equal(url.searchParams.get('redirect_uri'), oidc.redirect);
    assert.equal(url.searchParams.get('scope'), 'openid profile email');
    assert.equal(url.searchParams.get('state'), 'state-token');
});

test('authorizationUrl sends the PKCE challenge only when it has one', () => {
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 'secret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: '',
    };

    const plain = new URL(authorizationUrl(disc, oidc, 's'));
    assert.equal(plain.searchParams.get('scope'), 'openid profile email');
    assert.equal(plain.searchParams.get('code_challenge'), null);

    const pkce = new URL(authorizationUrl(disc, oidc, 's', 'the-challenge'));
    assert.equal(pkce.searchParams.get('code_challenge'), 'the-challenge');
    assert.equal(pkce.searchParams.get('code_challenge_method'), 'S256');
});

test('endSessionUrl uses the advertised end session endpoint', () => {
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 'secret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: 'openid profile email',
    };

    assert.equal(endSessionUrl(disc, oidc), undefined);
    assert.equal(
        endSessionUrl({ ...disc, end_session_endpoint: 'https://idp.example/end-session/' }, oidc),
        'https://idp.example/end-session/?client_id=cloudtak',
    );
});

test('identityFromClaims names the user by preferred_username, falling back to the email', () => {
    assert.deepEqual(
        identityFromClaims({ sub: 'abc', preferred_username: ' JDoe ', email: 'other@example.com' }),
        { username: 'jdoe', login: 'JDoe', subject: 'abc' },
        'The Profile key is lowercase like every other way of signing in, Authentik is asked for the name it spells',
    );
    assert.deepEqual(
        identityFromClaims({ sub: 'abc', email: ' User@Example.COM ' }),
        { username: 'user@example.com', login: 'user@example.com', subject: 'abc' },
    );
    assert.throws(() => identityFromClaims({ preferred_username: 'jdoe' }), /sub claim/);
    assert.throws(() => identityFromClaims({ sub: 'abc', preferred_username: ' ', email: '' }), /preferred_username or email claim/);
});

test('cookieValue reads a single cookie', () => {
    assert.equal(cookieValue('a=1; cloudtak-oidc=abc; b=2', 'cloudtak-oidc'), 'abc');
    assert.equal(cookieValue('a=1', 'cloudtak-oidc'), undefined);
    assert.equal(cookieValue(undefined, 'cloudtak-oidc'), undefined);
});

test('errorMessage only exposes public errors', () => {
    assert.equal(errorMessage(new Err(400, null, 'Shown')), 'Shown');
    assert.equal(errorMessage(new Err(400, new Error('connect ECONNREFUSED 10.0.0.1'), 'Shown')), 'Shown');
    assert.equal(errorMessage(new Error('connect ECONNREFUSED 10.0.0.1')), 'SSO Login Failed');
    assert.equal(errorMessage('nope'), 'SSO Login Failed');
});

test('discovery caches and validates document', async () => {
    clearDiscoveryCache();

    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
        calls++;
        return new Response(JSON.stringify({
            authorization_endpoint: 'https://idp.example/authorize',
            token_endpoint: 'https://idp.example/token',
            userinfo_endpoint: 'https://idp.example/userinfo',
            token_endpoint_auth_methods_supported: ['client_secret_basic'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    try {
        const a = await discovery('https://idp.example/.well-known/openid-configuration');
        const b = await discovery('https://idp.example/.well-known/openid-configuration');
        assert.equal(calls, 1);
        assert.equal(a.authorization_endpoint, b.authorization_endpoint);
        assert.deepEqual(a.token_endpoint_auth_methods_supported, ['client_secret_basic']);
    } finally {
        globalThis.fetch = original;
        clearDiscoveryCache();
    }
});

test('exchangeCode uses client_secret_basic when advertised', async () => {
    const { exchangeCode } = await import('../stateless/lib/oidc.js');
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 's3cret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: 'openid profile email',
    };

    const original = globalThis.fetch;
    let seenAuth = '';
    let seenBody = '';
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        seenAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
        const body = init?.body;
        seenBody = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : '';
        return new Response(JSON.stringify({ access_token: 'atok', id_token: 'idtok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }) as typeof fetch;

    try {
        assert.equal(await exchangeCode(disc, oidc, 'auth-code'), 'atok');
        assert.match(seenAuth, /^Basic /);
        assert.equal(
            Buffer.from(seenAuth.slice(6), 'base64').toString(),
            'cloudtak:s3cret',
        );
        assert.doesNotMatch(seenBody, /client_secret=/);
        assert.match(seenBody, /grant_type=authorization_code/);
        assert.match(seenBody, /code=auth-code/);
    } finally {
        globalThis.fetch = original;
    }
});

test('exchangeCode uses client_secret_post when only post advertised', async () => {
    const { exchangeCode } = await import('../stateless/lib/oidc.js');
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
        token_endpoint_auth_methods_supported: ['client_secret_post'],
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 's3cret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: 'openid profile email',
    };

    const original = globalThis.fetch;
    let seenAuth = '';
    let seenBody = '';
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined;
        seenAuth = String(headers?.Authorization || '');
        const body = init?.body;
        seenBody = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : '';
        return new Response(JSON.stringify({ access_token: 'atok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }) as typeof fetch;

    try {
        assert.equal(await exchangeCode(disc, oidc, 'auth-code'), 'atok');
        assert.equal(seenAuth, '');
        assert.match(seenBody, /client_id=cloudtak/);
        assert.match(seenBody, /client_secret=s3cret/);
    } finally {
        globalThis.fetch = original;
    }
});

test('exchangeCode sends the PKCE verifier and rejects a refused code or a response without a token', async () => {
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
    };
    const oidc: OIDCConfig = {
        discovery: 'https://idp.example/.well-known/openid-configuration',
        client: 'cloudtak',
        secret: 's3cret',
        redirect: 'https://map.example/api/login/oidc/callback',
        scopes: 'openid profile email',
    };

    const original = globalThis.fetch;
    const bodies: string[] = [];
    let respond: () => Response = () => new Response('{}', { status: 400 });
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return respond();
    }) as typeof fetch;

    try {
        respond = () => new Response(JSON.stringify({ access_token: 'atok' }), { status: 200 });
        assert.equal(await exchangeCode(disc, oidc, 'auth-code', 'the-verifier'), 'atok');
        assert.equal(new URLSearchParams(bodies[0]).get('code_verifier'), 'the-verifier');

        assert.equal(await exchangeCode(disc, oidc, 'auth-code'), 'atok');
        assert.equal(new URLSearchParams(bodies[1]).get('code_verifier'), null);

        respond = () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
        await assert.rejects(exchangeCode(disc, oidc, 'bad'), /Token Exchange failed: 400/);

        respond = () => new Response(JSON.stringify({ token_type: 'Bearer' }), { status: 200 });
        await assert.rejects(exchangeCode(disc, oidc, 'code'), /did not return an access_token/);
    } finally {
        globalThis.fetch = original;
    }
});

test('userinfo sends the access token as a bearer and rejects a refused token', async () => {
    const disc: OIDCDiscovery = {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        userinfo_endpoint: 'https://idp.example/userinfo',
    };

    const original = globalThis.fetch;
    let seen = '';
    let status = 200;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        seen = String((init?.headers as Record<string, string> | undefined)?.Authorization);
        return new Response(JSON.stringify({ sub: '1' }), { status });
    }) as typeof fetch;

    try {
        assert.deepEqual(await userinfo(disc, 'at'), { sub: '1' });
        assert.equal(seen, 'Bearer at');

        status = 401;
        await assert.rejects(userinfo(disc, 'at'), /UserInfo request failed: 401/);
    } finally {
        globalThis.fetch = original;
    }
});

test('rolesFromGroups reads the System Administrator and agency administrator groups', () => {
    assert.deepEqual(rolesFromGroups([]), { system_admin: false, agency_admin: [] });
    assert.deepEqual(
        rolesFromGroups(['CloudTAKSystemAdmin', 'CloudTAKAgency2', 'CloudTAKAgency2', 'CloudTAKAgency7', 'CloudTAKAgencyX', 'Other']),
        { system_admin: true, agency_admin: [2, 7] },
    );
});

test('the schemes an app login may return to are the default and the valid ones the operator listed', () => {
    const before = { scheme: process.env.MOBILE_APP_SCHEME, schemes: process.env.MOBILE_APP_SCHEMES };

    try {
        delete process.env.MOBILE_APP_SCHEME;
        delete process.env.MOBILE_APP_SCHEMES;
        assert.equal(defaultAppScheme(), 'nz.tak.app');
        assert.deepEqual(allowedAppSchemes(), ['nz.tak.app']);
        assert.equal(requestedAppScheme(undefined), undefined);

        // Junk in the list is dropped, not trusted: the scheme ends up in a link the browser follows
        process.env.MOBILE_APP_SCHEMES = ' IO.cloudtak.app, javascript:alert(1) ,,1abc,nz.tak.app, "x"';
        assert.deepEqual(allowedAppSchemes(), ['nz.tak.app', 'io.cloudtak.app']);
        assert.equal(requestedAppScheme('IO.cloudtak.app'), 'io.cloudtak.app');
        assert.throws(() => requestedAppScheme('javascript:alert(1)'), (err: unknown) => err instanceof Err && err.status === 400);
        assert.throws(() => requestedAppScheme(''), (err: unknown) => err instanceof Err && err.status === 400);

        // The default is always allowed, and changing it does not remove the other one
        process.env.MOBILE_APP_SCHEME = 'io.cloudtak.app';
        assert.equal(defaultAppScheme(), 'io.cloudtak.app');
        assert.deepEqual(allowedAppSchemes(), ['io.cloudtak.app', 'nz.tak.app']);
    } finally {
        if (before.scheme === undefined) delete process.env.MOBILE_APP_SCHEME; else process.env.MOBILE_APP_SCHEME = before.scheme;
        if (before.schemes === undefined) delete process.env.MOBILE_APP_SCHEMES; else process.env.MOBILE_APP_SCHEMES = before.schemes;
    }
});
