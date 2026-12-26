import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import Err from '@openaddresses/batch-error';
import { Type } from '@sinclair/typebox';
import type { InferSelectModel } from 'drizzle-orm';
import { UAParser } from 'ua-parser-js';
import { AuthUserAccessType, accessFor, type AuthUserAccess, type AnyRequest } from '../../../common/auth.js';
import type { Profile } from '../../../common/schema.js';
import type ConfigStateless from '../../config.js';
import type Config from '../../../common/config.js';
import { tokenHash, type HubClient, type WebSocketRevoke } from '../../../common/hub/index.js';
import Provider from '../provider.js';
import { renewCertificateAutomatically, idpManagedAccount } from '../cert-auto-renew.js';
import { isWebSession, sessionDeadline, webSessionHours } from '../../../common/session-lifetime.js';
import { checkIdentity } from './identity-check.js';
import ProfileControl from '../../../common/control/profile.js';

// Accepting the previous refresh token this soon after a rotation is a lost
// race between two tabs, not a replay - reject it without revoking the session
const ROTATION_GRACE_MS = 60 * 1000;

export const CertificateStatusResponse = Type.Object({
    certRenewalRequired: Type.Optional(Type.Boolean({
        description: 'The stored TAK certificate is missing, revoked, expired or about to expire - the client should collect a password and call POST /login/certificate to regenerate it',
    })),
    certExpired: Type.Optional(Type.Boolean({
        description: 'The stored TAK certificate is unusable (missing, revoked or expired) - renewal cannot be skipped',
    })),
});

export const LoginResponse = Type.Object({
    token: Type.String(),
    refresh: Type.String({ description: 'Opaque token for POST /login/refresh - each use extends the session by the configured refresh lifetime' }),
    access: AuthUserAccessType,
    email: Type.String(),
    session: Type.String(),
    ...CertificateStatusResponse.properties,
});

export type LoginResponseType = {
    token: string;
    refresh: string;
    access: AuthUserAccess;
    email: string;
    session: string;
    certRenewalRequired?: boolean;
    certExpired?: boolean;
};

export function hashRefresh(refresh: string): string {
    return createHash('sha256').update(refresh).digest('hex');
}

/**
 * Delete login sessions and tell any WebSocket clients still using them to log out
 */
export async function revokeSessions(config: Config & { hub?: HubClient }, sessions: string[]): Promise<void> {
    if (!sessions.length) return;

    await config.models.ProfileSession.deleteMany(sessions);

    await revokeWebSockets(config, { sessions });
}

/**
 * Tell any WebSocket clients opened with the given API tokens to log out
 */
export async function revokeTokens(config: Config & { hub?: HubClient }, tokens: string[]): Promise<void> {
    if (!tokens.length) return;

    await revokeWebSockets(config, { tokens: tokens.map(tokenHash) });
}

export async function revokeWebSockets(config: Config & { hub?: HubClient }, revoke: WebSocketRevoke): Promise<void> {
    if (!config.hub) return;

    try {
        await config.hub.wsRevoke(revoke);
    } catch (err) {
        console.error('Error: Failed to close revoked WebSocket clients:', err);
    }
}

type Roles = Pick<InferSelectModel<typeof Profile>, 'username' | 'system_admin' | 'agency_admin'>;

/**
 * TAK-NZ: close the WebSockets a person opened with a role that Authentik has since taken away, as upstream does for
 * the roles its own User Provider takes away
 */
export async function revokeOnDemotion(config: ConfigStateless, before: Roles, after: Roles): Promise<void> {
    if (
        (before.system_admin && !after.system_admin)
        || (before.agency_admin || []).some((agency) => !(after.agency_admin || []).includes(agency))
    ) {
        await revokeWebSockets(config, { elevated: [before.username] });
    }
}

async function expiries(config: ConfigStateless): Promise<{ token: number; refresh: number }> {
    const settings = await config.models.Setting.typedMany({
        'login::token::expiry': 192,
        'login::refresh::expiry': 720,
    });

    return {
        token: settings['login::token::expiry'],
        refresh: settings['login::refresh::expiry'],
    };
}

function signToken(config: ConfigStateless, profile: InferSelectModel<typeof Profile>, session: string, seconds: number): string {
    return jwt.sign(
        { access: accessFor(profile), email: profile.username, s: session },
        config.SigningSecret,
        { expiresIn: Math.max(1, Math.floor(seconds)) },
    );
}

/**
 * Lifetimes for a token pair minted now, in seconds. A web session cannot outlive its absolute deadline, so
 * neither its token nor its refresh window runs past it
 */
function lifetimes(
    hours: { token: number; refresh: number },
    deadline: Date | null,
    now = Date.now(),
): { token: number; refresh: number } {
    const left = deadline ? Math.max(0, (deadline.getTime() - now) / 1000) : Infinity;
    return {
        token: Math.min(hours.token * 3600, left),
        refresh: Math.min(hours.refresh * 3600, left),
    };
}

/**
 * Create a session for a freshly authenticated profile and mint its token pair
 */
export async function issueSession(
    config: ConfigStateless,
    req: AnyRequest,
    profile: InferSelectModel<typeof Profile>,
): Promise<LoginResponseType> {
    const hours = await expiries(config);
    const refresh = randomBytes(32).toString('base64url');
    const userAgent = req.headers['user-agent'] || '';
    const ua = UAParser(userAgent);
    const web = isWebSession(userAgent) ? await webSessionHours(config) : 0;
    // One clock reading for both, or a new web session comes out a second short
    const now = Date.now();
    const seconds = lifetimes(hours, web ? new Date(now + web * 3600 * 1000) : null, now);

    const session = await config.models.ProfileSession.generate({
        username: profile.username,
        created: new Date().toISOString(),
        ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'Unknown'),
        device_type: ua.device.type || 'Desktop',
        browser: [ua.browser.name, ua.browser.version].filter(Boolean).join(' ') || 'Unknown',
        os: [ua.os.name, ua.os.version].filter(Boolean).join(' ') || 'Unknown',
        user_agent: userAgent,
        refresh_hash: hashRefresh(refresh),
        refresh_expires: new Date(Date.now() + seconds.refresh * 1000).toISOString(),
    });

    return {
        access: accessFor(profile),
        email: profile.username,
        session: session.id,
        token: signToken(config, profile, session.id, seconds.token),
        refresh,
    };
}

/**
 * Exchange a refresh token for a new token pair - the refresh token is rotated
 * and the session's expiry slides forward by the configured refresh lifetime
 */
export async function refreshSession(
    config: ConfigStateless,
    refresh: string,
): Promise<LoginResponseType> {
    const hash = hashRefresh(refresh);

    const session = await config.models.ProfileSession.byRefresh(hash);

    if (!session) {
        const replayed = await config.models.ProfileSession.byPreviousRefresh(hash, ROTATION_GRACE_MS / 1000);

        if (replayed && !replayed.recent) {
            await revokeSessions(config, [replayed.id]);
            throw new Err(401, null, 'Refresh token reuse detected - session revoked');
        }

        throw new Err(401, null, 'Invalid refresh token');
    }

    if (session.expired) {
        await revokeSessions(config, [session.id]);
        throw new Err(401, null, 'Session has expired');
    }

    const provided = await providerProfile(config, session.username);
    if (Object.keys(provided).length) await config.models.Profile.commit(session.username, provided);

    let profile = await new ProfileControl(config).fromUnchecked(session.username);
    if (profile.disabled) throw new Err(401, null, 'User is disabled');

    const deadline = await sessionDeadline(config, session);
    if (deadline && deadline.getTime() <= Date.now()) {
        await revokeSessions(config, [session.id]);
        throw new Err(401, null, 'Session has expired');
    }

    // TAK-NZ: roles and account state follow Authentik, see identity-check.ts
    const identity = await checkIdentity(config, profile);
    if (identity.inactive) {
        await revokeSessions(config, await config.models.ProfileSession.idsFor(session.username));
        throw new Err(401, null, 'User is no longer active');
    }
    await revokeOnDemotion(config, profile, identity.profile);
    profile = identity.profile;

    const hours = await expiries(config);
    const seconds = lifetimes(hours, deadline);
    const next = randomBytes(32).toString('base64url');

    await config.models.ProfileSession.commit(session.id, {
        refresh_hash: hashRefresh(next),
        refresh_previous_hash: hash,
        refresh_expires: new Date(Date.now() + seconds.refresh * 1000).toISOString(),
        last_refreshed: new Date().toISOString(),
    });

    return {
        access: accessFor(profile),
        email: profile.username,
        session: session.id,
        token: signToken(config, profile, session.id, seconds.token),
        refresh: next,
        ...await certificateStatus(config, profile, { signInAgain: true }),
    };
}

/**
 * The Profile fields owned by the external User Provider, empty when none is
 * configured or it cannot be reached
 */
async function providerProfile(
    config: ConfigStateless,
    username: string,
): Promise<Partial<InferSelectModel<typeof Profile>>> {
    const cotak = config.user?.get('cotak');
    if (!cotak || !cotak.configured) return {};

    try {
        // `phone` is stored as a profile setting rather than a Profile column
        const { phone, ...profile } = await cotak.login(username);

        const stored = await config.models.Profile.optional(username);
        if (stored && (
            (stored.system_admin && !profile.system_admin)
            || (stored.agency_admin || []).some((agency) => !profile.agency_admin.includes(agency))
        )) {
            await revokeWebSockets(config, { elevated: [username] });
        }

        if (phone !== undefined) {
            await config.models.ProfileConfig.commit(username, { 'tak::phone': String(phone ?? '') });
        }

        return profile;
    } catch (err) {
        console.error(err);
        return {};
    }
}

/**
 * Stamp a login on the Profile, refreshing it from the external User
 * Provider when one is configured
 */
export async function recordLogin(
    config: ConfigStateless,
    username: string,
): Promise<InferSelectModel<typeof Profile>> {
    return await config.models.Profile.commit(username, {
        ...await providerProfile(config, username),
        last_login: new Date().toISOString(),
    });
}

/**
 * Whether a login without a password (passkey, refresh) must be followed by
 * a password login so the TAK certificate can be regenerated
 *
 * TAK-NZ: for an account that Authentik owns the certificate is renewed here instead, see cert-auto-renew.ts, so the
 * password is only asked for when that was not possible. Two cases are not left to the user:
 * - the account is locked or gone in Authentik: nothing is issued, the sessions end and the call answers 401
 * - TAK Server rejects the certificate (revoked, untrusted): it is not replaced silently. With `signInAgain` the sessions end
 *   and the call answers 401, so the person signs in with the identity provider, which decides, and the SSO callback enrols
 *   the new certificate
 */
export async function certificateStatus(
    config: ConfigStateless,
    profile: InferSelectModel<typeof Profile>,
    opts: { signInAgain?: boolean } = {},
): Promise<{ certRenewalRequired?: true; certExpired?: true }> {
    let certRenewalRequired = Provider.certificateRenewalRequired(profile.auth?.cert);
    let certExpired = Provider.certificateExpired(profile.auth?.cert);
    let rejected = false;
    if (!certRenewalRequired && config.server.auth.key && config.server.auth.cert) {
        try {
            await new Provider(config).valid(profile);
        } catch (err) {
            if (err instanceof Err && err.status === 401) {
                certRenewalRequired = true;
                certExpired = true;
                rejected = true;
            } else {
                // TAK Server is unreachable - don't block login on a check we can't perform
                console.error(err);
            }
        }
    }
    if (certRenewalRequired && rejected && idpManagedAccount(profile.username)) {
        if (opts.signInAgain) {
            await revokeSessions(config, await config.models.ProfileSession.idsFor(profile.username));
            throw new Err(401, null, 'The TAK certificate was rejected by the TAK Server - sign in again');
        }
    } else if (certRenewalRequired) {
        const renewal = await renewCertificateAutomatically(config, profile);
        if (renewal.status === 'inactive') {
            await revokeSessions(config, await config.models.ProfileSession.idsFor(profile.username));
            throw new Err(401, null, 'User is no longer active');
        }
        if (renewal.status === 'renewed') {
            certRenewalRequired = false;
            certExpired = false;
        }
    }
    return {
        ...(certRenewalRequired ? { certRenewalRequired: true } : {}),
        ...(certExpired ? { certExpired: true } : {}),
    };
}
