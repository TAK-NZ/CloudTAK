import Err from '@openaddresses/batch-error';
import Auth, { AuthUserAccessType } from '../../common/auth.js';
import type ConfigStateless from '../config.js';
import Schema from '@openaddresses/batch-schema';
import { Type } from '@sinclair/typebox';
import Provider from '../lib/provider.js';
import TAKServerControl from '../../common/control/takserver.js';
import { sql } from 'drizzle-orm';
import UserControl from '../lib/control/user.js';
import OIDCControl, { OIDC_COOKIE, OIDC_COOKIE_PATH, OIDC_STATE_MS } from '../lib/control/oidc.js';
import {
    discovery,
    authorizationUrl,
    exchangeCode,
    endSessionUrl,
    userinfo,
    identityFromClaims,
    rolesFromGroups,
    cookieValue,
    errorMessage,
    returnToClient,
    requestedAppScheme,
    LEGACY_APP_SCHEME,
} from '../lib/oidc.js';
import {
    LoginResponse,
    CertificateStatusResponse,
    certificateStatus,
    issueSession,
    recordLogin,
    refreshSession,
    revokeOnDemotion,
} from '../lib/user/session.js';
import ProfileControl from '../../common/control/profile.js';

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

const PASSWORD_RESTRICTED = 'Username/Password login is restricted to System Administrators - Please use SSO';

export default async function router(schema: Schema, config: ConfigStateless) {
    const profileControl = new ProfileControl(config);
    const oidcControl = new OIDCControl(config);
    const userControl = new UserControl(config);

    await schema.post('/login', {
        security: [],
        name: 'Create Login',
        group: 'Login',
        body: Type.Object({
            username: Type.String({
                description: 'Case-Insensitive username',
            }),
            password: Type.String(),
        }),
        res: LoginResponse,
    }, async (req, res) => {
        try {
            if (!config.server.auth.key || !config.server.auth.cert || !config.server.webtak) {
                throw new Err(400, null, 'Server has not been configured');
            }

            const provider = new Provider(config);
            const enforced = await oidcControl.enforced();

            // Checked before the login is able to create a Profile or issue a certificate
            if (enforced) {
                const { username } = await provider.authenticate(req.body.username, req.body.password);

                if (!(await config.models.Profile.optional(username))?.system_admin) {
                    throw new Err(403, null, PASSWORD_RESTRICTED);
                }
            }

            const username = await provider.login(req.body.username, req.body.password);
            const profile = await recordLogin(config, username);

            // The User Provider may have just removed the role
            if (enforced && !profile.system_admin) {
                throw new Err(403, null, PASSWORD_RESTRICTED);
            }

            res.json(await issueSession(config, req, profile));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/login/refresh', {
        security: [],
        name: 'Refresh Login',
        group: 'Login',
        description: 'Exchange a refresh token for a new login token - the refresh token is single use, a replacement is returned and the session expiry is extended',
        body: Type.Object({
            refresh: Type.String(),
        }),
        res: LoginResponse,
    }, async (req, res) => {
        try {
            res.json(await refreshSession(config, req.body.refresh));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/login/certificate', {
        name: 'Get Certificate Status',
        group: 'Login',
        description: 'Check whether the TAK certificate of the authenticated user must be renewed',
        res: CertificateStatusResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const profile = await profileControl.from(user, user.email);

            if (!config.server.auth.key || !config.server.auth.cert) {
                res.json({});
                return;
            }

            res.json(await certificateStatus(config, profile, { signInAgain: true }));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/login/certificate', {
        name: 'Renew Certificate',
        group: 'Login',
        description: 'Regenerate the TAK certificate of the authenticated user if it is missing, revoked, expired or about to expire - the login session is unchanged',
        body: Type.Object({
            password: Type.String({ minLength: 1 }),
        }),
        res: CertificateStatusResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);

            if (!config.server.auth.key || !config.server.auth.cert || !config.server.webtak) {
                throw new Err(400, null, 'Server has not been configured');
            }

            const profile = await new Provider(config).valid(
                await profileControl.from(user, user.email),
                req.body.password,
            );

            res.json(await certificateStatus(config, profile));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/login', {
        name: 'Get Login',
        group: 'Login',
        res: Type.Object({
            email: Type.String(),
            access: AuthUserAccessType,
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);

            const profile = await profileControl.from(user, user.email);

            // If the server hasn't been configured the user won't have a valid cert
            if (config.server.auth.key && config.server.auth.cert) {
                const provider = new Provider(config);
                await provider.valid(profile);
            }

            res.json({
                email: user.email,
                access: user.access,
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/login/oidc', {
        security: [],
        name: 'OIDC Login',
        group: 'Login',
        description: 'Redirect the browser to the configured OIDC Identity Provider to begin an SSO login',
        query: Type.Object({
            challenge: Type.Optional(Type.String({
                pattern: '^[A-Za-z0-9_-]{43}$',
                description: 'base64url SHA-256 of a verifier held by the client - the login returns a one-time code that only this verifier can exchange for a session',
            })),
            app: Type.Optional(Type.Boolean({
                description: 'Return to the mobile app by its URL scheme instead of to the web login page',
            })),
            scheme: Type.Optional(Type.String({
                description: 'The URL scheme the app is registered for and the login returns to when `app` is set, such as `io.cloudtak.app`. Must be one the server allows. An app that sends none is returned to the server\'s default scheme',
            })),
            app_challenge: Type.Optional(Type.String({
                description: 'Deprecated: native builds before v14.20.0 send this instead of `challenge` & `app`',
            })),
            redirect: Type.Optional(Type.String({
                description: 'Deprecated and ignored: the client keeps where to continue to itself',
            })),
        }),
    }, async (req, res) => {
        // TAK-NZ: installed native builds (which do not update over the air) still send `app_challenge`
        const challenge = req.query.challenge ?? req.query.app_challenge;
        const app = req.query.app === true || req.query.app_challenge !== undefined;

        // Checked here rather than as a schema pattern so a bad value is a plain 400
        if (!challenge || !CHALLENGE.test(challenge)) {
            return Err.respond(new Err(400, null, 'challenge must be a base64url SHA-256 digest'), res);
        }

        // TAK-NZ: which app began the login, so that it is returned to that app. Builds before v14.20.0 are always our own
        // app. A request with no scheme is returned to the server's default one. The scheme means nothing to the web login
        let scheme: string | undefined;
        try {
            if (req.query.app_challenge !== undefined) {
                scheme = LEGACY_APP_SCHEME;
            } else if (app) {
                scheme = requestedAppScheme(req.query.scheme);
            }
        } catch (err) {
            return Err.respond(err, res);
        }

        try {
            const oidc = await oidcControl.settings();
            const disc = await discovery(oidc.discovery);

            const { state, verifier, challenge: pkce } = oidcControl.state(challenge, app, scheme);

            // Lax still sends this on the IdP's top-level redirect back to the callback, but not on a cross-site
            // subrequest. It holds the PKCE verifier, so it is also what the callback redeems the code with.
            res.cookie(OIDC_COOKIE, verifier, {
                httpOnly: true,
                sameSite: 'lax',
                secure: config.API_URL.startsWith('https://'),
                maxAge: OIDC_STATE_MS,
                path: OIDC_COOKIE_PATH,
            });

            res.redirect(authorizationUrl(disc, oidc, state, pkce));
        } catch (err) {
            console.error('OIDC login error:', err);
            returnToClient(res, app, { sso_error: errorMessage(err) }, scheme);
        }
    });

    await schema.get('/login/oidc/callback', {
        security: [],
        name: 'OIDC Login Callback',
        group: 'Login',
        description: 'OIDC Authorization Code callback - validates the user, enrols or renews their TAK certificate, syncs their roles and attributes from the Identity Provider and returns a one-time code to the client that began the login',
        query: Type.Object({
            code: Type.Optional(Type.String()),
            state: Type.Optional(Type.String()),
            error: Type.Optional(Type.String()),
            error_description: Type.Optional(Type.String()),
        }),
    }, async (req, res) => {
        // Set once the state proves where the login began, so that every outcome (including failures) returns there
        let app = false;
        let appScheme: string | undefined;

        try {
            // Single use: whatever the outcome, this login attempt is over
            res.clearCookie(OIDC_COOKIE, { path: OIDC_COOKIE_PATH });

            if (!req.query.state) {
                throw new Err(400, null, 'OIDC Callback is missing state');
            }

            const state = oidcControl.parse(req.query.state);
            app = state.app;
            appScheme = state.scheme;

            if (req.query.error) {
                throw new Err(401, null, req.query.error_description || req.query.error);
            } else if (!req.query.code) {
                throw new Err(400, null, 'OIDC Callback is missing code');
            } else if (!config.server.auth.key || !config.server.auth.cert || !config.server.webtak) {
                throw new Err(400, null, 'Server has not been configured');
            }

            // TAK-NZ: the login was started more than OIDC_STATE_MS ago - a tab that sent itself to the IdP when its
            // session ran out and waited there until the person came back. The signature is ours, so the code is
            // discarded and the login is started again for the same client (same challenge). The IdP session the person
            // has just made answers at once, so it costs no second sign-in.
            if (state.expires < Date.now()) {
                console.error('OIDC login state had expired, starting the login again');

                const restart = new URLSearchParams({ challenge: state.challenge });
                if (state.app) restart.set('app', 'true');
                if (state.scheme) restart.set('scheme', state.scheme);

                return res.redirect(`/api/login/oidc?${restart}`);
            }

            const verifier = cookieValue(req.headers.cookie, OIDC_COOKIE);
            oidcControl.verify(state, verifier);

            const oidc = await oidcControl.settings();
            const disc = await discovery(oidc.discovery);
            const accessToken = await exchangeCode(disc, oidc, req.query.code, verifier);
            const claims = await userinfo(disc, accessToken);
            const identity = identityFromClaims(claims);
            const { username, login } = identity;

            // Block accounts configured for local-only login (the break-glass account)
            if (oidcControl.localOnly(identity)) {
                throw new Err(403, null, 'This account requires local login. Use /login?local=true');
            }

            // Fails for a disabled user and for a username that now belongs to a different IdP account,
            // before anything is created, issued or changed
            const existing = await oidcControl.link(identity);

            // Roles come from the Authentik groups in the userinfo `groups` claim (the groups scope mapping of the
            // OIDC provider, see the OIDC setup Lambda) and are rewritten on every login
            const groups: string[] = Array.isArray(claims.groups) ? claims.groups as string[] : [];
            const { system_admin: isSystemAdmin, agency_admin: agencyAdminIds } = rolesFromGroups(groups);

            let profile;
            if (existing) {
                profile = await config.models.Profile.commit(username, {
                    oidc_sub: identity.subject,
                    system_admin: isSystemAdmin,
                    agency_admin: agencyAdminIds,
                });
                await revokeOnDemotion(config, existing, profile);
            } else {
                // First SSO login - inherits any admin-configured system defaults and the default overlays
                profile = await userControl.generate({
                    username,
                    oidc_sub: identity.subject,
                    auth: { ca: [], key: '', cert: '' },
                    system_admin: isSystemAdmin,
                    agency_admin: agencyAdminIds,
                });
            }

            // Provision or renew the TAK client certificate + sync Authentik attributes. A failure of either is not
            // fatal on its own - the user still gets a session and both are tried again on the next login - except
            // that a user without a usable certificate gets nothing out of a session (see below).
            let noCertificate = false;

            if (process.env.AUTHENTIK_API_TOKEN_SECRET_ARN
                && process.env.AUTHENTIK_URL
                && config.server.webtak) {
                try {
                    const AuthentikProvider = (await import('../lib/authentik-provider.js')).default;
                    const authentik = await AuthentikProvider.init(config);
                    const updates: Record<string, unknown> = {};

                    // Certificate provisioning - runs for new users (empty cert), existing users whose cert is
                    // expired or expiring within 7 days, and existing users whose cert TAK Server has revoked.
                    //
                    // Expiry is readable straight out of the PEM. Revocation is not, and TAK Server exposes no
                    // validity endpoint, so it takes a probe. Without that probe a revoked SSO user is stranded:
                    // the cert still looks healthy here so nothing re-enrolls, but GET /login rejects it, so the
                    // frontend clears the token and bounces back to SSO - indefinitely. Local password login has
                    // always recovered inside AuthProvider.valid(); SSO has no password to re-enroll with, which is
                    // why it has to be handled here.
                    let needsCert = Provider.certificateRenewalRequired(profile.auth?.cert);
                    if (!needsCert && profile.auth?.cert && profile.auth?.key) {
                        try {
                            const probe = await new TAKServerControl(config).probeCertificate({
                                cert: profile.auth.cert,
                                key: profile.auth.key,
                            });

                            if (!probe.accepted) {
                                needsCert = true;
                                console.log(`TAK certificate for ${username} was rejected by TAK Server (${probe.reason}) - re-enrolling`);
                            }
                        } catch (err) {
                            // Fail safe. An unreachable or erroring TAK Server must not be mistaken for revocation,
                            // otherwise every login during an outage would churn a fresh certificate for no reason.
                            console.error(`Could not verify TAK certificate for ${username} (assuming still valid):`, err);
                        }
                    }

                    // Its own try/catch, deliberately separate from attribute sync below: a failed enrolment must
                    // not prevent the callsign/group/role sync from running and committing.
                    if (needsCert) {
                        try {
                            console.log(`Enrolling TAK certificate for OIDC user: ${username}`);
                            updates.auth = await authentik.enrollUserCertificate(login, config.server.webtak, accessToken);
                            console.log(`TAK certificate enrolled successfully for: ${username}`);
                        } catch (err) {
                            console.error(`Authentik cert enrollment error for ${username} (continuing):`, err);
                            // There is no password to fall back on: without a usable certificate the map cannot load
                            noCertificate = Provider.certificateExpired(profile.auth?.cert);
                        }
                    }

                    // Attribute sync - callsign, colour group, role, etc.
                    // Always runs on first login (created === updated means the profile has never been modified) so
                    // the "Welcome" wizard is suppressed. On subsequent logins gated on
                    // SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN so admins can opt out of overwriting user-customised values.
                    try {
                        const isFirstLogin = profile.created === profile.updated;

                        if (isFirstLogin || process.env.SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN === 'true') {
                            const userInfo = await authentik.login(login);

                            // name is a real column on the profile table - commit via Profile.
                            if (userInfo.name && userInfo.name !== 'Unknown') {
                                updates.name = userInfo.name;
                            }

                            // tak_callsign / tak_group / tak_role / tak_remarks live in profile_settings
                            // (ProfileConfig), NOT on the profile table. Profile.commit() silently drops unknown
                            // columns, so these MUST go through ProfileConfig.commit() with the tak:: key namespace.
                            const profileConfigUpdates: Record<string, unknown> = {};

                            if (userInfo.tak_callsign) {
                                profileConfigUpdates['tak::callsign'] = userInfo.tak_callsign;
                                profileConfigUpdates['tak::remarks'] = userInfo.tak_callsign;
                            }
                            if (userInfo.tak_group) {
                                profileConfigUpdates['tak::group'] = userInfo.tak_group;
                            }
                            // Only a default: a role belongs to an incident, so later the user owns it
                            if (userInfo.tak_role && isFirstLogin) {
                                profileConfigUpdates['tak::role'] = userInfo.tak_role;
                            }

                            // Whether any real value was synced. Captured before the `_managed` markers below are
                            // added, because those are written on every sync and would otherwise always make the map
                            // non-empty - which would bump `updated` (and so suppress the Welcome wizard) even when
                            // Authentik supplied no attributes at all.
                            const syncedValues = Object.keys(profileConfigUpdates).length > 0;

                            // Record which fields Authentik owns so the API can tell the frontend to lock them (see
                            // ProfileControl.from). Written unconditionally, including `false`, so that clearing an
                            // attribute in Authentik releases the lock on the next login rather than leaving the
                            // field stuck read-only forever.
                            profileConfigUpdates['tak::callsign_managed'] = Boolean(userInfo.tak_callsign);
                            profileConfigUpdates['tak::group_managed'] = Boolean(userInfo.tak_group);

                            await config.models.ProfileConfig.commit(username, profileConfigUpdates);

                            if (syncedValues) {
                                // The frontend (hasNoConfiguration() in atlas-profile.ts) and the isFirstLogin check
                                // above both key off `profile.created === profile.updated` to decide whether the user
                                // still needs the "Welcome" callsign/group/role wizard. Profile.commit() is a plain
                                // SQL UPDATE that never touches `updated` unless it is explicitly passed in the
                                // values - so without this, a successful sync would populate the real
                                // callsign/group/role but `updated` would stay pinned to `created` forever, and the
                                // wizard would keep reappearing on every login.
                                updates.updated = sql`Now()`;
                            }
                        }
                    } catch (err) {
                        console.error(`Authentik attribute sync error for ${username} (continuing):`, err);
                    }

                    // Commit profile-table updates (auth cert, name) if any.
                    if (Object.keys(updates).length > 0) {
                        profile = await config.models.Profile.commit(username, updates);
                        if (updates.auth) await new Provider(config).profileSync(username);
                    }
                } catch (err) {
                    console.error(`Authentik cert/attribute sync error for ${username} (continuing):`, err);
                    noCertificate = noCertificate || Provider.certificateExpired(profile.auth?.cert);
                }
            }

            if (noCertificate) {
                throw new Err(403, null, 'The TAK Server did not issue a certificate for this account - Contact your administrator');
            }

            await recordLogin(config, username);

            returnToClient(res, app, { code: oidcControl.code(username, state.challenge) }, state.scheme);
        } catch (err) {
            console.error('OIDC callback error:', err);
            returnToClient(res, app, { sso_error: errorMessage(err) }, appScheme);
        }
    });

    await schema.post('/login/oidc/exchange', {
        security: [],
        name: 'OIDC Login Exchange',
        group: 'Login',
        description: 'Exchange the one-time code an SSO login returned, with the verifier that began it, for a CloudTAK session',
        body: Type.Object({
            code: Type.String(),
            verifier: Type.String({ minLength: 32, maxLength: 128 }),
        }),
        res: LoginResponse,
    }, async (req, res) => {
        try {
            const profile = await profileControl.fromUnchecked(oidcControl.redeem(req.body.code, req.body.verifier));

            if (profile.disabled) {
                throw new Err(403, null, 'User is disabled - Contact your administrator');
            }

            res.json(await issueSession(config, req, profile));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/logout', {
        security: [],
        name: 'Logout',
        group: 'Login',
        description: 'Redirect the browser to the OIDC Identity Provider end session endpoint if one is configured, otherwise to the login page',
    }, async (req, res) => {
        try {
            const oidc = await oidcControl.settings();
            const disc = await discovery(oidc.discovery);

            res.redirect(endSessionUrl(disc, oidc) || '/login');
        } catch (err) {
            if (!(err instanceof Err)) console.error('OIDC logout error:', err);
            res.redirect('/login');
        }
    });
}
