import type { InferSelectModel } from 'drizzle-orm';
import { isOidcEnabled, isLocalOnlyAccount } from '../../../common/auth.js';
import type { Profile } from '../../../common/schema.js';
import type ConfigStateless from '../../config.js';
import AuthentikProvider from '../authentik-provider.js';
import ProfileControl from '../../../common/control/profile.js';
import { rolesFromGroups } from '../oidc.js';

/**
 * TAK-NZ: check a person against Authentik when their session is refreshed.
 *
 * CloudTAK roles (System Administrator, agency administrator) come from the person's Authentik groups, but are read
 * only when the person signs in with SSO, and a refresh never looked again. Someone who was deactivated in Authentik,
 * or taken out of a group, kept their session and their roles for as long as they kept refreshing.
 *
 * On a refresh this asks Authentik whether the account is still active and which groups it is in:
 * - an account that is inactive, or that Authentik no longer has, is reported so the caller can end its sessions
 * - roles that changed are written to the profile, so the new token carries them
 * - Authentik not answering changes nothing: an outage must not sign everyone out or promote or demote anyone
 *
 * It only applies to accounts whose roles the identity provider owns: SSO is on and the account is not one of the
 * local-only accounts (see `isSystemAdminIdpManaged` in common/auth.ts). A person checked in the last few minutes is
 * not asked about again, which also bounds the load on Authentik.
 */

/** How long a good answer is kept before Authentik is asked about the same person again */
export const RECHECK_MS = 5 * 60 * 1000;

const checked = new Map<string, number>();

/** Forget which people were checked, for tests */
export function resetIdentityChecks(): void {
    checked.clear();
}

export async function checkIdentity(
    config: ConfigStateless,
    profile: InferSelectModel<typeof Profile>,
): Promise<{ inactive: boolean; profile: InferSelectModel<typeof Profile> }> {
    if (!isOidcEnabled() || isLocalOnlyAccount(profile.username)) return { inactive: false, profile };
    if (!process.env.AUTHENTIK_URL || !process.env.AUTHENTIK_API_TOKEN_SECRET_ARN) return { inactive: false, profile };

    const last = checked.get(profile.username);
    if (last !== undefined && Date.now() - last < RECHECK_MS) return { inactive: false, profile };

    let found;
    try {
        const authentik = await AuthentikProvider.init(config);
        found = await authentik.lookupUser(profile.username);
    } catch (err) {
        console.error(`Could not check ${profile.username} against Authentik, keeping the current roles:`, err);
        return { inactive: false, profile };
    }

    if (!found || !found.active) {
        checked.delete(profile.username);
        console.error(`${profile.username} is ${found ? 'inactive' : 'no longer'} in Authentik, ending the sessions`);
        return { inactive: true, profile };
    }

    checked.set(profile.username, Date.now());

    const roles = rolesFromGroups(found.groups);
    const current = [...(profile.agency_admin || [])].sort((a, b) => a - b);
    const next = [...roles.agency_admin].sort((a, b) => a - b);
    if (roles.system_admin === profile.system_admin && current.length === next.length && current.every((id, i) => id === next[i])) {
        return { inactive: false, profile };
    }

    console.error(`Roles of ${profile.username} changed in Authentik: system_admin ${profile.system_admin} -> ${roles.system_admin}, agency_admin [${current.join(',')}] -> [${next.join(',')}]`);
    await config.models.Profile.commit(profile.username, {
        system_admin: roles.system_admin,
        agency_admin: roles.agency_admin,
    });
    return { inactive: false, profile: await new ProfileControl(config).fromUnchecked(profile.username) };
}
