import Err from '@openaddresses/batch-error';
import { timingSafeEqual } from 'node:crypto';

/**
 * Binds an SSO login to the browser that started it: /login/oidc sets this
 * cookie to a random nonce that is also signed into `state`, and the callback
 * only proceeds when the two match. Without it, `state` alone is a bearer
 * value, so an attacker could begin a login with their own IdP account and
 * get a victim's browser to complete it (login CSRF).
 */
export const OIDC_COOKIE = 'cloudtak-oidc';
export const OIDC_COOKIE_PATH = '/api/login/oidc';
export const OIDC_STATE_MS = 10 * 60 * 1000;

export type OIDCConfig = {
    discovery: string;
    client: string;
    secret: string;
    redirect: string;
    scopes: string;
};

export type OIDCDiscovery = {
    authorization_endpoint: string;
    token_endpoint: string;
    userinfo_endpoint: string;
};

const DISCOVERY_CACHE_MS = 5 * 60 * 1000;
const discoveryCache = new Map<string, { fetched: number; doc: OIDCDiscovery }>();

/**
 * Fetch and cache the OpenID Connect Discovery document for the configured provider
 */
export async function discovery(url: string): Promise<OIDCDiscovery> {
    const cached = discoveryCache.get(url);
    if (cached && Date.now() - cached.fetched < DISCOVERY_CACHE_MS) {
        return cached.doc;
    }

    let res;
    try {
        res = await fetch(url, {
            headers: { Accept: 'application/json' },
        });
    } catch (err) {
        throw new Err(400, err instanceof Error ? err : null, 'Failed to fetch OIDC Discovery document');
    }

    if (!res.ok) throw new Err(400, null, `OIDC Discovery request failed: ${res.status}`);

    const doc = await res.json() as Record<string, unknown>;
    for (const key of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint']) {
        if (typeof doc[key] !== 'string' || !doc[key]) {
            throw new Err(400, null, `OIDC Discovery document is missing ${key}`);
        }
    }

    const parsed: OIDCDiscovery = {
        authorization_endpoint: String(doc.authorization_endpoint),
        token_endpoint: String(doc.token_endpoint),
        userinfo_endpoint: String(doc.userinfo_endpoint),
    };

    discoveryCache.set(url, { fetched: Date.now(), doc: parsed });

    return parsed;
}

export function authorizationUrl(disc: OIDCDiscovery, oidc: OIDCConfig, state: string): string {
    const url = new URL(disc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', oidc.client);
    url.searchParams.set('redirect_uri', oidc.redirect);
    url.searchParams.set('scope', oidc.scopes || 'openid profile email');
    url.searchParams.set('state', state);
    return String(url);
}

/**
 * Exchange an Authorization Code for tokens - performed server side over TLS
 * directly with the IdP so the returned tokens are implicitly trusted
 */
export async function exchangeCode(disc: OIDCDiscovery, oidc: OIDCConfig, code: string): Promise<{
    access_token: string;
    id_token?: string;
}> {
    let res;
    try {
        res = await fetch(disc.token_endpoint, {
            method: 'POST',
            headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: String(new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                redirect_uri: oidc.redirect,
                client_id: oidc.client,
                client_secret: oidc.secret,
            })),
        });
    } catch (err) {
        throw new Err(400, err instanceof Error ? err : null, 'OIDC Token Exchange failed');
    }

    if (!res.ok) throw new Err(401, null, `OIDC Token Exchange failed: ${res.status}`);

    const body = await res.json() as Record<string, unknown>;
    if (typeof body.access_token !== 'string' || !body.access_token) {
        throw new Err(401, null, 'OIDC Token Exchange did not return an access_token');
    }

    return {
        access_token: body.access_token,
        id_token: typeof body.id_token === 'string' ? body.id_token : undefined,
    };
}

/**
 * Validate the Access Token against the IdP's UserInfo endpoint and return the claims.
 * Authentik includes `groups` in the userinfo response when the `groups` scope/claim
 * mapping is attached to the OAuth2 provider (configured by the OIDC setup Lambda).
 */
export async function userinfo(disc: OIDCDiscovery, accessToken: string): Promise<Record<string, unknown>> {
    let res;
    try {
        res = await fetch(disc.userinfo_endpoint, {
            headers: {
                Accept: 'application/json',
                Authorization: `Bearer ${accessToken}`,
            },
        });
    } catch (err) {
        throw new Err(401, err instanceof Error ? err : null, 'OIDC UserInfo request failed');
    }

    if (!res.ok) throw new Err(401, null, `OIDC UserInfo request failed: ${res.status}`);

    return await res.json() as Record<string, unknown>;
}

/**
 * Read a single cookie out of a raw Cookie header
 */
export function cookieValue(header: string | undefined, name: string): string | undefined {
    for (const part of (header || '').split(';')) {
        const idx = part.indexOf('=');
        if (idx !== -1 && part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
    }

    return undefined;
}

/**
 * Constant time check that the nonce signed into `state` is the one in the browser's cookie
 */
export function nonceMatches(expected: unknown, actual: string | undefined): boolean {
    if (typeof expected !== 'string' || !expected || !actual) return false;

    const a = Buffer.from(expected);
    const b = Buffer.from(actual);

    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * CloudTAK roles of a user from the names of the Authentik groups the user is in: membership of the
 * System Administrator group (`OIDC_SYSTEM_ADMIN_GROUP`, default `CloudTAKSystemAdmin`) makes the user a System
 * Administrator, and each group named `<OIDC_AGENCY_ADMIN_GROUP_PREFIX><id>` (default `CloudTAKAgency<id>`)
 * makes the user an administrator of that agency.
 *
 * Used when the user logs in and again when the session is refreshed, so both agree on what a group means.
 */
export function rolesFromGroups(groups: string[]): { system_admin: boolean; agency_admin: number[] } {
    const systemAdminGroup = process.env.OIDC_SYSTEM_ADMIN_GROUP || 'CloudTAKSystemAdmin';
    const agencyAdminPrefix = process.env.OIDC_AGENCY_ADMIN_GROUP_PREFIX || 'CloudTAKAgency';
    const agencies = new Set<number>();
    for (const group of groups) {
        if (!group.startsWith(agencyAdminPrefix)) continue;
        const id = parseInt(group.substring(agencyAdminPrefix.length), 10);
        if (!isNaN(id) && id > 0) agencies.add(id);
    }
    return {
        system_admin: groups.includes(systemAdminGroup),
        agency_admin: [...agencies],
    };
}
