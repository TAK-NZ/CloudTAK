import test from 'node:test';
import assert from 'node:assert';
import {
    discovery,
    authorizationUrl,
    exchangeCode,
    userinfo,
    cookieValue,
    nonceMatches,
} from '../stateless/lib/oidc.js';
import type { OIDCConfig, OIDCDiscovery } from '../stateless/lib/oidc.js';

const oidc: OIDCConfig = {
    discovery: 'https://idp.test/.well-known/openid-configuration',
    client: 'client-id',
    secret: 'client-secret',
    redirect: 'https://cloudtak.test/api/login/oidc/callback',
    scopes: 'openid profile email groups',
};

const disc: OIDCDiscovery = {
    authorization_endpoint: 'https://idp.test/authorize',
    token_endpoint: 'https://idp.test/token',
    userinfo_endpoint: 'https://idp.test/userinfo',
};

const realFetch = globalThis.fetch;

type Call = { url: string; init?: RequestInit };

/**
 * Replace fetch for the duration of fn, answering every call with `respond`
 */
async function withFetch(
    respond: (url: string, init?: RequestInit) => Response | Promise<Response>,
    fn: (calls: Call[]) => Promise<void>,
): Promise<void> {
    const calls: Call[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : input.toString();
        calls.push({ url, init });
        return await respond(url, init);
    }) as typeof fetch;

    try {
        await fn(calls);
    } finally {
        globalThis.fetch = realFetch;
    }
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('discovery: returns the required endpoints and caches the document', async () => {
    const url = 'https://idp-cache.test/.well-known/openid-configuration';

    await withFetch(() => json({ ...disc, extra: 'ignored' }), async (calls) => {
        const first = await discovery(url);
        assert.deepEqual(first, disc);

        const second = await discovery(url);
        assert.deepEqual(second, disc);
        assert.equal(calls.length, 1, 'The second lookup is served from the cache');
    });
});

test('discovery: rejects a document that is missing an endpoint', async () => {
    const { userinfo_endpoint: _omitted, ...incomplete } = disc;

    await withFetch(() => json(incomplete), async () => {
        await assert.rejects(
            discovery('https://idp-incomplete.test/.well-known/openid-configuration'),
            /missing userinfo_endpoint/,
        );
    });
});

test('discovery: rejects a failed or unreachable provider', async () => {
    await withFetch(() => json({}, 500), async () => {
        await assert.rejects(discovery('https://idp-500.test/.well-known/openid-configuration'), /Discovery request failed: 500/);
    });

    await withFetch(() => { throw new Error('ECONNREFUSED'); }, async () => {
        await assert.rejects(discovery('https://idp-down.test/.well-known/openid-configuration'), /ECONNREFUSED/);
    });
});

test('authorizationUrl: carries the client, redirect, scopes and state', () => {
    const url = new URL(authorizationUrl(disc, oidc, 'the-state'));

    assert.equal(url.origin + url.pathname, 'https://idp.test/authorize');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('client_id'), 'client-id');
    assert.equal(url.searchParams.get('redirect_uri'), oidc.redirect);
    assert.equal(url.searchParams.get('scope'), 'openid profile email groups');
    assert.equal(url.searchParams.get('state'), 'the-state');
});

test('authorizationUrl: falls back to the default scopes', () => {
    const url = new URL(authorizationUrl(disc, { ...oidc, scopes: '' }, 's'));
    assert.equal(url.searchParams.get('scope'), 'openid profile email');
});

test('exchangeCode: posts the code and client credentials, returns the tokens', async () => {
    await withFetch(() => json({ access_token: 'at', id_token: 'it', token_type: 'Bearer' }), async (calls) => {
        const tokens = await exchangeCode(disc, oidc, 'auth-code');
        assert.deepEqual(tokens, { access_token: 'at', id_token: 'it' });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, disc.token_endpoint);
        assert.equal(calls[0].init?.method, 'POST');

        const body = new URLSearchParams(calls[0].init?.body as string);
        assert.equal(body.get('grant_type'), 'authorization_code');
        assert.equal(body.get('code'), 'auth-code');
        assert.equal(body.get('redirect_uri'), oidc.redirect);
        assert.equal(body.get('client_id'), 'client-id');
        assert.equal(body.get('client_secret'), 'client-secret');
    });
});

test('exchangeCode: rejects a refused code and a response without an access token', async () => {
    await withFetch(() => json({ error: 'invalid_grant' }, 400), async () => {
        await assert.rejects(exchangeCode(disc, oidc, 'bad'), /Token Exchange failed: 400/);
    });

    await withFetch(() => json({ token_type: 'Bearer' }), async () => {
        await assert.rejects(exchangeCode(disc, oidc, 'code'), /did not return an access_token/);
    });
});

test('userinfo: sends the access token as a bearer and returns the claims', async () => {
    await withFetch(() => json({ sub: '1', email: 'a@example.com' }), async (calls) => {
        assert.deepEqual(await userinfo(disc, 'at'), { sub: '1', email: 'a@example.com' });

        assert.equal(calls[0].url, disc.userinfo_endpoint);
        const headers = calls[0].init?.headers as Record<string, string>;
        assert.equal(headers.Authorization, 'Bearer at');
    });
});

test('userinfo: rejects a refused token', async () => {
    await withFetch(() => json({ error: 'invalid_token' }, 401), async () => {
        await assert.rejects(userinfo(disc, 'at'), /UserInfo request failed: 401/);
    });
});

test('cookieValue: finds a cookie among several and ignores look-alikes', () => {
    const header = 'a=1; cloudtak-oidc=abc_-123; xcloudtak-oidc=nope; b=2';

    assert.equal(cookieValue(header, 'cloudtak-oidc'), 'abc_-123');
    assert.equal(cookieValue(header, 'b'), '2');
    assert.equal(cookieValue(header, 'missing'), undefined);
    assert.equal(cookieValue(undefined, 'a'), undefined);
    assert.equal(cookieValue('', 'a'), undefined);
});

test('nonceMatches: only an identical, non-empty nonce matches', () => {
    assert.ok(nonceMatches('nonce-value', 'nonce-value'));

    assert.ok(!nonceMatches('nonce-value', 'nonce-valuf'));
    assert.ok(!nonceMatches('nonce-value', 'nonce-value-longer'));
    assert.ok(!nonceMatches('nonce-value', ''));
    assert.ok(!nonceMatches('nonce-value', undefined));
    assert.ok(!nonceMatches(undefined, 'nonce-value'));
    assert.ok(!nonceMatches('', ''));
    assert.ok(!nonceMatches(42, '42'));
});
