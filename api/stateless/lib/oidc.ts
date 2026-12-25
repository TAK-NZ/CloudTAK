import type { Response } from 'express';
import Err from '@openaddresses/batch-error';
import { canonicalUsername } from '../../common/models/Profile.js';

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
    end_session_endpoint?: string;
    token_endpoint_auth_methods_supported?: string[];
};

const DISCOVERY_CACHE_MS = 5 * 60 * 1000;
const discoveryCache = new Map<string, { fetched: number; doc: OIDCDiscovery }>();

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

    const methods = Array.isArray(doc.token_endpoint_auth_methods_supported)
        ? doc.token_endpoint_auth_methods_supported.filter((m): m is string => typeof m === 'string')
        : undefined;

    const parsed: OIDCDiscovery = {
        authorization_endpoint: String(doc.authorization_endpoint),
        token_endpoint: String(doc.token_endpoint),
        userinfo_endpoint: String(doc.userinfo_endpoint),
        ...(typeof doc.end_session_endpoint === 'string' && doc.end_session_endpoint
            ? { end_session_endpoint: doc.end_session_endpoint }
            : {}),
        ...(methods && methods.length ? { token_endpoint_auth_methods_supported: methods } : {}),
    };

    discoveryCache.set(url, { fetched: Date.now(), doc: parsed });

    return parsed;
}

export function clearDiscoveryCache(): void {
    discoveryCache.clear();
}

/**
 * @param challenge - PKCE S256 challenge (RFC 7636): the verifier behind it stays in the browser's cookie, so a code
 *                    that is intercepted on its way back from the IdP cannot be redeemed without it
 */
export function authorizationUrl(disc: OIDCDiscovery, oidc: OIDCConfig, state: string, challenge?: string): string {
    const url = new URL(disc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', oidc.client);
    url.searchParams.set('redirect_uri', oidc.redirect);
    url.searchParams.set('scope', oidc.scopes || 'openid profile email');
    url.searchParams.set('state', state);
    if (challenge) {
        url.searchParams.set('code_challenge', challenge);
        url.searchParams.set('code_challenge_method', 'S256');
    }
    return String(url);
}

/**
 * RP-Initiated Logout URL, if the provider advertises an end session endpoint
 */
export function endSessionUrl(disc: OIDCDiscovery, oidc: OIDCConfig): string | undefined {
    if (!disc.end_session_endpoint) return undefined;

    const url = new URL(disc.end_session_endpoint);
    url.searchParams.set('client_id', oidc.client);
    return String(url);
}

function pickTokenAuthMethod(disc: OIDCDiscovery): 'client_secret_basic' | 'client_secret_post' {
    const supported = disc.token_endpoint_auth_methods_supported;
    if (!supported || !supported.length) return 'client_secret_basic';
    if (supported.includes('client_secret_basic')) return 'client_secret_basic';
    if (supported.includes('client_secret_post')) return 'client_secret_post';
    return 'client_secret_basic';
}

/**
 * @param verifier - The PKCE verifier whose challenge began the login
 * @returns The access token of the user that logged in
 */
export async function exchangeCode(disc: OIDCDiscovery, oidc: OIDCConfig, code: string, verifier?: string): Promise<string> {
    const method = pickTokenAuthMethod(disc);
    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: oidc.redirect,
    });
    if (verifier) body.set('code_verifier', verifier);

    const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
    };

    if (method === 'client_secret_basic') {
        headers.Authorization = `Basic ${Buffer.from(`${oidc.client}:${oidc.secret}`).toString('base64')}`;
    } else {
        body.set('client_id', oidc.client);
        body.set('client_secret', oidc.secret);
    }

    let res;
    try {
        res = await fetch(disc.token_endpoint, {
            method: 'POST',
            headers,
            body: String(body),
        });
    } catch (err) {
        throw new Err(400, err instanceof Error ? err : null, 'OIDC Token Exchange failed');
    }

    if (!res.ok) throw new Err(401, null, `OIDC Token Exchange failed: ${res.status}`);

    const tokenBody = await res.json() as Record<string, unknown>;
    if (typeof tokenBody.access_token !== 'string' || !tokenBody.access_token) {
        throw new Err(401, null, 'OIDC Token Exchange did not return an access_token');
    }

    return tokenBody.access_token;
}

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

export type OIDCIdentity = {
    /** The key of the user's Profile - always lowercase, like every other way of signing in */
    username: string;
    /** The name as the Identity Provider spells it, which is what Authentik looks the account up by */
    login: string;
    /** The subject of the user at the Identity Provider */
    subject: string;
};

/**
 * TAK-NZ: the user is identified by `preferred_username` (the name the IdP would log the user in with),
 * falling back to `email` for an IdP that does not send it - not by the email alone, which not every Authentik
 * account has, and which is not what SCIM provisions the Profile under.
 *
 * The subject does not name the user, it guards the name: it is bound to the Profile on the first SSO login
 * (see OIDCControl.link) so a username that is later given to someone else does not reach the old Profile.
 */
export function identityFromClaims(claims: Record<string, unknown>): OIDCIdentity {
    if (typeof claims.sub !== 'string' || !claims.sub) {
        throw new Err(400, null, 'OIDC UserInfo did not return a sub claim');
    }

    let login: string;
    if (typeof claims.preferred_username === 'string' && claims.preferred_username.trim()) {
        login = claims.preferred_username.trim();
    } else if (typeof claims.email === 'string' && claims.email.trim()) {
        login = claims.email.trim().toLowerCase();
    } else {
        throw new Err(400, null, 'OIDC UserInfo did not return a preferred_username or email claim');
    }

    return {
        username: canonicalUsername(login),
        login,
        subject: claims.sub,
    };
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
    for (const part of (header || '').split(';')) {
        const idx = part.indexOf('=');
        if (idx !== -1 && part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
    }

    return undefined;
}

/**
 * Only messages written for the user are shown on the login page
 */
export function errorMessage(err: unknown): string {
    // `safe` is the text written for the user: `message` is that of the error an Err wraps (a refused connection, a
    // bad signature), which names hosts and addresses
    return err instanceof Err ? err.safe : 'SSO Login Failed';
}

/** TAK-NZ: the scheme of our own app, which builds before v14.20.0 (`app_challenge`) always return to */
export const LEGACY_APP_SCHEME = 'nz.tak.app';

/** A URL scheme as RFC 3986 writes it, in the lower case the server compares it in */
const APP_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;

/**
 * TAK-NZ: the scheme a login returns to when the app that began it did not say which it is, `nz.tak.app` unless
 * MOBILE_APP_SCHEME says otherwise. An app that sends no `scheme` is upstream's CloudTAK app or one of our builds from
 * before the app sent it, and the server cannot tell the two apart, so this is the one that wins
 */
export function defaultAppScheme(): string {
    return (process.env.MOBILE_APP_SCHEME || LEGACY_APP_SCHEME).trim().toLowerCase();
}

/**
 * TAK-NZ: the schemes an app may ask a login to return to: the default and those in MOBILE_APP_SCHEMES (comma
 * separated). The scheme is put into a page that opens it, so only schemes an operator named are accepted
 */
export function allowedAppSchemes(): string[] {
    const listed = (process.env.MOBILE_APP_SCHEMES || '')
        .split(',')
        .map((scheme) => scheme.trim().toLowerCase())
        .filter((scheme) => APP_SCHEME_PATTERN.test(scheme));

    return [...new Set([defaultAppScheme(), ...listed])];
}

/**
 * The scheme an app login returns to, from what the app asked for
 *
 * @param requested - The `scheme` the app sent, if it did
 * @returns the lower case scheme, or undefined when the app did not ask for one and the default applies
 * @throws a 400 for a scheme that is not allowed
 */
export function requestedAppScheme(requested?: string): string | undefined {
    if (requested === undefined) return undefined;

    const scheme = requested.trim().toLowerCase();
    if (!allowedAppSchemes().includes(scheme)) {
        throw new Err(400, null, 'scheme is not one this server returns app logins to');
    }

    return scheme;
}

/** The scheme to return to: the one the login was begun with, as long as it is still allowed, otherwise the default */
function appScheme(requested?: string): string {
    return requested && allowedAppSchemes().includes(requested) ? requested : defaultAppScheme();
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Browsers differ on following a redirect to a custom scheme, so the mobile
 * app is returned to by a page that also carries a link
 */
function appRedirectPage(url: string): string {
    const href = escapeHtml(url);

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${href}">
<title>Return to TAK.NZ</title>
</head>
<body style="font-family: system-ui, sans-serif; text-align: center; padding: 48px 16px;">
<p>Returning to the TAK.NZ app&hellip;</p>
<p><a href="${href}">Open TAK.NZ</a></p>
</body>
</html>`;
}

/**
 * Hand the outcome of a login back to the client that began it: the mobile
 * app by its URL scheme (the one it began the login with, if it sent one), or the web login page
 */
export function returnToClient(res: Response, app: boolean, outcome: { code: string } | { sso_error: string }, scheme?: string): void {
    const query = new URLSearchParams(outcome);

    if (app) {
        res.type('html').send(appRedirectPage(`${appScheme(scheme)}://login?${query}`));
    } else {
        res.redirect(`/login?${query}`);
    }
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
