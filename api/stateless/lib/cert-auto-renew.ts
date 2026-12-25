import type { InferSelectModel } from 'drizzle-orm';
import Err from '@openaddresses/batch-error';
import { isOidcEnabled, isLocalOnlyAccount } from '../../common/auth.js';
import type { Profile } from '../../common/schema.js';
import type ConfigStateless from '../config.js';
import Provider from './provider.js';
import ProfileControl from '../../common/control/profile.js';

/**
 * - `renewed`: the profile holds a certificate that TAK Server accepts
 * - `inactive`: Authentik says the account is locked or gone, nothing was issued and the caller must end the sessions
 * - `unavailable`: nothing was renewed (not configured, not an SSO account, Authentik did not answer, enrolment failed)
 */
export type RenewResult =
    | { status: 'renewed'; profile: InferSelectModel<typeof Profile> }
    | { status: 'inactive' }
    | { status: 'unavailable' };

const UNAVAILABLE: RenewResult = { status: 'unavailable' };

// One renewal at a time per user in this process. A page that is left open has several callers (the
// hourly check of every tab, the refresh of the session) and each would otherwise enrol a certificate.
const inflight = new Map<string, Promise<RenewResult>>();

// An account that Authentik cannot enrol (a local TAK account, say) would otherwise be tried on every check
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const failed = new Map<string, number>();

/**
 * Accounts whose identity Authentik owns: SSO is on and the account is not one of the local-only accounts.
 * Anyone else has a password to type into the modal.
 */
export function idpManagedAccount(username: string): boolean {
    return isOidcEnabled() && !isLocalOnlyAccount(username);
}

/** True when an Authentik provider is configured, which is what can sign a certificate without the user's password */
export function autoRenewConfigured(config: ConfigStateless, username: string): boolean {
    return Boolean(
        idpManagedAccount(username)
        && process.env.AUTHENTIK_API_TOKEN_SECRET_ARN
        && process.env.AUTHENTIK_URL
        && config.server.webtak
    );
}

/**
 * TAK-NZ: replace the TAK certificate of a signed in user without asking for a password.
 *
 * Upstream asks the user to type their password into a modal, but an SSO user has none to type. The Authentik provider
 * signs a certificate with a short-lived app password instead, the same enrolment the SSO callback runs at login,
 * so a session that outlives its certificate (or has it revoked) mends itself.
 *
 * Authentik is asked first whether the account is still active, so a person who was locked out is not given a new
 * credential. The caller decides what to do with them (`inactive`). When nothing could be renewed the caller falls back
 * to asking for the password.
 */
export async function renewCertificateAutomatically(
    config: ConfigStateless,
    profile: InferSelectModel<typeof Profile>,
): Promise<RenewResult> {
    if (!autoRenewConfigured(config, profile.username)) return UNAVAILABLE;

    const failedAt = failed.get(profile.username);
    if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) return UNAVAILABLE;

    const running = inflight.get(profile.username);
    if (running) return await running;

    const renewal = renew(config, profile).finally(() => {
        inflight.delete(profile.username);
    });
    inflight.set(profile.username, renewal);

    return await renewal;
}

async function renew(
    config: ConfigStateless,
    profile: InferSelectModel<typeof Profile>,
): Promise<RenewResult> {
    const provider = new Provider(config);

    let authentik: InstanceType<typeof import('./authentik-provider.js').default>;
    try {
        const AuthentikProvider = (await import('./authentik-provider.js')).default;
        authentik = await AuthentikProvider.init(config);

        // Not cached: this is the moment a credential is handed out, and it is rare
        const found = await authentik.lookupUser(profile.username);
        if (!found || !found.active) {
            console.error(`${profile.username} is ${found ? 'inactive' : 'no longer'} in Authentik, no certificate is renewed`);
            return { status: 'inactive' };
        }
    } catch (err) {
        // Authentik not answering says nothing about the account, but nothing can be enrolled either
        console.error(`Could not check ${profile.username} against Authentik, no certificate is renewed:`, err);
        failed.set(profile.username, Date.now());
        return UNAVAILABLE;
    }

    try {
        // Another task of the service may have renewed it since this request read the profile
        const current = await new ProfileControl(config).fromUnchecked(profile.username);
        if (current.auth && current.auth.cert !== profile.auth?.cert) {
            await provider.valid(current);
            return { status: 'renewed', profile: current };
        }
    } catch {
        // Still needs a new one
    }

    try {
        console.log(`Renewing TAK certificate for ${profile.username} without a password`);
        const auth = await authentik.enrollUserCertificate(profile.username, config.server.webtak);
        const updated = await config.models.Profile.commit(profile.username, { auth });

        // Open connections hold the old certificate until the hub drops them
        await provider.profileSync(profile.username);

        // A certificate that TAK Server does not accept is no better than the one it replaced. An unreachable
        // TAK Server says nothing about it, so only a rejection counts.
        try {
            await provider.valid(updated);
        } catch (err) {
            if (err instanceof Err && err.status === 401) throw err;
            console.error(err);
        }

        failed.delete(profile.username);
        return { status: 'renewed', profile: updated };
    } catch (err) {
        failed.set(profile.username, Date.now());
        console.error(`Automatic TAK certificate renewal failed for ${profile.username}:`, err);
        return UNAVAILABLE;
    }
}

/** For the tests: forget what has been tried */
export function resetCertAutoRenew(): void {
    inflight.clear();
    failed.clear();
}
