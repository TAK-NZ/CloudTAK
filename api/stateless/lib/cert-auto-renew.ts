import type { InferSelectModel } from 'drizzle-orm';
import Err from '@openaddresses/batch-error';
import type { Profile } from '../../common/schema.js';
import type ConfigStateless from '../config.js';
import Provider from './provider.js';

// One renewal at a time per user in this process. A page that is left open has several callers (the
// hourly check of every tab, the refresh of the session) and each would otherwise enrol a certificate.
const inflight = new Map<string, Promise<InferSelectModel<typeof Profile> | undefined>>();

// An account that Authentik cannot enrol (a local TAK account, say) would otherwise be tried on every check
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const failed = new Map<string, number>();

/** True when an Authentik provider is configured, which is what can sign a certificate without the user's password */
export function autoRenewConfigured(config: ConfigStateless): boolean {
    return Boolean(
        process.env.AUTHENTIK_API_TOKEN_SECRET_ARN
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
 * Returns the updated profile, or undefined when nothing could be renewed. The caller then falls back to
 * asking for the password.
 */
export async function renewCertificateAutomatically(
    config: ConfigStateless,
    profile: InferSelectModel<typeof Profile>,
): Promise<InferSelectModel<typeof Profile> | undefined> {
    if (!autoRenewConfigured(config)) return undefined;

    const failedAt = failed.get(profile.username);
    if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) return undefined;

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
): Promise<InferSelectModel<typeof Profile> | undefined> {
    const provider = new Provider(config);

    try {
        // Another task of the service may have renewed it since this request read the profile
        const current = await config.models.Profile.from(profile.username);
        if (current.auth && current.auth.cert !== profile.auth?.cert) {
            await provider.valid(current);
            return current;
        }
    } catch {
        // Still needs a new one
    }

    try {
        const AuthentikProvider = (await import('./authentik-provider.js')).default;
        const authentik = await AuthentikProvider.init(config);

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
        return updated;
    } catch (err) {
        failed.set(profile.username, Date.now());
        console.error(`Automatic TAK certificate renewal failed for ${profile.username}:`, err);
        return undefined;
    }
}

/** For the tests: forget what has been tried */
export function resetCertAutoRenew(): void {
    inflight.clear();
    failed.clear();
}
