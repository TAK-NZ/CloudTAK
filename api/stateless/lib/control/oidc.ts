import jwt from 'jsonwebtoken';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import Err from '@openaddresses/batch-error';
import type { InferSelectModel } from 'drizzle-orm';
import type { Profile } from '../../../common/schema.js';
import type ConfigStateless from '../../config.js';
import type { OIDCConfig, OIDCIdentity } from '../oidc.js';
import { isLocalOnlyAccount } from '../../../common/auth.js';

export const OIDC_COOKIE = 'cloudtak-oidc';
export const OIDC_COOKIE_PATH = '/api/login/oidc';
export const OIDC_STATE_MS = 10 * 60 * 1000;
const OIDC_CODE_MS = 2 * 60 * 1000;

export type OIDCState = {
    // base64url SHA-256 of the verifier in the browser's OIDC_COOKIE - also the PKCE challenge sent to the IdP
    nonce: string;
    // base64url SHA-256 of the verifier held by the client that began the login
    challenge: string;
    // The login began in the mobile app and returns to it by URL scheme
    app: boolean;
    // TAK-NZ: the URL scheme the app asked the login to return to. Undefined when it did not ask, which is every build
    // from before the app sent it, and the state of a login begun before the server knew it
    scheme?: string;
    expires: number;
};

const INVALID_STATE = 'Invalid OIDC State - Please try logging in again';
const INVALID_CODE = 'Invalid or expired login code - Please try logging in again';

/** The PKCE S256 challenge of a verifier */
export function pkceChallenge(verifier: string): string {
    return createHash('sha256').update(verifier).digest('base64url');
}

function sameBytes(a: Buffer, b: Buffer): boolean {
    return a.length === b.length && timingSafeEqual(a, b);
}

export default class OIDCControl {
    config: ConfigStateless;

    constructor(config: ConfigStateless) {
        this.config = config;
    }

    async settings(): Promise<OIDCConfig> {
        const settings = await this.config.models.Setting.typedMany({
            'oidc::enabled': false,
            'oidc::discovery': '',
            'oidc::client': '',
            'oidc::secret': '',
            'oidc::redirect': '',
            'oidc::scopes': '',
        });

        // TAK-NZ: the client secret is injected from Secrets Manager and is deliberately not copied into the settings
        // table (where a System Administrator could read it back), so the environment wins over a stored value
        const secret = process.env.OIDC_CLIENT_SECRET || settings['oidc::secret'];

        if (!settings['oidc::enabled']) {
            throw new Err(403, null, 'OIDC authentication is not enabled');
        } else if (!settings['oidc::discovery'] || !settings['oidc::client'] || !secret) {
            throw new Err(400, null, 'OIDC authentication is not fully configured');
        }

        return {
            discovery: settings['oidc::discovery'],
            client: settings['oidc::client'],
            secret,
            redirect: settings['oidc::redirect'] || `${this.config.API_URL}/api/login/oidc/callback`,
            scopes: settings['oidc::scopes'] || 'openid profile email',
        };
    }

    async enforced(): Promise<boolean> {
        const settings = await this.config.models.Setting.typedMany({
            'oidc::enabled': false,
            'oidc::enforced': false,
        });

        return settings['oidc::enabled'] && settings['oidc::enforced'];
    }

    /**
     * Sign a state carrying the PKCE challenge of a verifier the caller must also set as the OIDC_COOKIE,
     * binding the login to the browser that started it
     *
     * The state is visible in the address bar, so it only holds the challenge. The same value is sent to the
     * IdP as `code_challenge` (RFC 7636), and the verifier is sent back as `code_verifier` by the callback.
     */
    state(challenge: string, app = false, scheme?: string): { state: string; verifier: string; challenge: string } {
        const verifier = randomBytes(32).toString('base64url');
        const pkce = pkceChallenge(verifier);

        const state = jwt.sign({
            t: 'oidc',
            n: pkce,
            c: challenge,
            ...(app ? { a: true } : {}),
            ...(app && scheme ? { s: scheme } : {}),
        }, this.config.SigningSecret, { expiresIn: OIDC_STATE_MS / 1000 });

        return { state, verifier, challenge: pkce };
    }

    /**
     * Read a state this server signed. Expiry is left to verify() so that a
     * login that took too long can still be returned to the client that began it
     */
    parse(state: string): OIDCState {
        let claims: { t?: string; n?: string; c?: string; a?: boolean; s?: string; exp?: number };
        try {
            claims = jwt.verify(state, this.config.SigningSecret, { ignoreExpiration: true }) as typeof claims;
        } catch (err) {
            throw new Err(401, err instanceof Error ? err : null, INVALID_STATE);
        }

        if (claims.t !== 'oidc' || !claims.n || !claims.c || !claims.exp) {
            throw new Err(401, null, INVALID_STATE);
        }

        return {
            nonce: claims.n,
            challenge: claims.c,
            app: claims.a === true,
            scheme: typeof claims.s === 'string' ? claims.s : undefined,
            expires: claims.exp * 1000,
        };
    }

    /**
     * @param verifier - The value of the browser's OIDC_COOKIE
     */
    verify(state: OIDCState, verifier?: string): void {
        if (state.expires < Date.now()) {
            throw new Err(401, null, 'The login took too long - Please try logging in again');
        } else if (!verifier || !sameBytes(Buffer.from(state.nonce), Buffer.from(pkceChallenge(verifier)))) {
            throw new Err(401, null, INVALID_STATE);
        }
    }

    /**
     * Sign a short lived code that stands in for the session in the URL the
     * client is returned to. It is redeemable only with the verifier behind
     * the challenge that began the login
     */
    code(username: string, challenge: string): string {
        return jwt.sign({
            t: 'oidc-code',
            u: username,
            c: challenge,
        }, this.config.SigningSecret, { expiresIn: OIDC_CODE_MS / 1000 });
    }

    /**
     * @returns The username the code was issued to
     */
    redeem(code: string, verifier: string): string {
        let claims: { t?: string; u?: string; c?: string };
        try {
            claims = jwt.verify(code, this.config.SigningSecret) as typeof claims;
        } catch (err) {
            throw new Err(401, err instanceof Error ? err : null, INVALID_CODE);
        }

        if (claims.t !== 'oidc-code' || !claims.u || !claims.c) {
            throw new Err(401, null, INVALID_CODE);
        }

        const challenge = createHash('sha256').update(verifier).digest();

        if (!sameBytes(Buffer.from(claims.c, 'base64url'), challenge)) {
            throw new Err(401, null, 'Login verification failed - Please try logging in again');
        }

        return claims.u;
    }

    /**
     * The Profile an SSO login belongs to, and the checks that bind the Identity Provider account to it
     *
     * TAK-NZ: the Profile is named by the username (see identityFromClaims). The subject is bound to it on the first
     * SSO login and from then on it must match, so a username that is given to a different person at the Identity
     * Provider (the account was deleted and created again, say) does not reach the Profile of the previous one.
     * An administrator unlinks the user on the Admin User page to accept the new account.
     *
     * @returns The Profile of the username, if there is one yet
     */
    async link(identity: OIDCIdentity): Promise<InferSelectModel<typeof Profile> | undefined> {
        const linked = await this.config.models.Profile.fromSubject(identity.subject);
        if (linked && linked.username !== identity.username) {
            throw new Err(403, null, 'This SSO identity is linked to a different user - Contact your administrator');
        }

        const profile = await this.config.models.Profile.optional(identity.username);

        if (profile && profile.oidc_sub && profile.oidc_sub !== identity.subject) {
            throw new Err(403, null, 'This username is linked to a different Identity Provider account - Contact your administrator');
        } else if (profile?.disabled) {
            throw new Err(403, null, 'User is disabled - Contact your administrator');
        }

        return profile;
    }

    /**
     * Accounts that sign in locally only, never through SSO (the break-glass account)
     */
    localOnly(identity: OIDCIdentity): boolean {
        return isLocalOnlyAccount(identity.username) || isLocalOnlyAccount(identity.login);
    }
}
