# Fork delta: how TAK-NZ differs from upstream in `api/`, `app/` and `tasks/`

This document explains **why** each TAK-NZ change to the synced application code
exists. That rationale is the reason this file is worth keeping: it is the one
thing git cannot reconstruct for you.

## What is authoritative, and what is not

**The file inventory is not maintained here.** It is derived from git on demand,
so it can never be stale:

```bash
# every file where TAK-NZ differs from the synced upstream tree
git diff --numstat vendor/upstream...HEAD -- api/ app/ tasks/

# the full diff for one area
git diff vendor/upstream...HEAD -- api/stateless/routes/login.ts
```

> **Layout change at v13.102.0.** Upstream moved the web frontend from `api/web/`
> to a root-level `app/`, and `api/Dockerfile` to a root `Dockerfile` (the image
> now builds `api/` and `app/` side by side). TAK-NZ follows: `scripts/sync-upstream.sh`
> vendors `app/` too, and the CDK docker asset, workflows and scripts build from the
> repository root. Any `api/web/...` path in an older commit or README maps to
> `app/...`. The root `Dockerfile` and `.dockerignore` are **not** vendored (they sit
> outside `SYNC_PATHS`), so diff them against upstream's by hand on each sync.

At v13.70.0 that was **98 code files** plus **113 logo/icon assets** under
`app/public/logos/`. `vendor/upstream` tracks the synced upstream tree; the
version currently synced is in [`.upstream-version`](../../.upstream-version).

**This document is the rationale layer on top of that diff.** It is grouped by
concern rather than by file, because most changes span several files, and it is
keyed by the paths that exist *today*. When you move or rename something, update
the paths here.

> ### Why there are no `.patch` files any more
>
> Until v13.70.0 this directory also held 45 `.patch` files. They were deleted,
> and the reasoning is worth recording so nobody recreates them.
>
> They stopped being applicable long before they were deleted. Upstream syncs are
> a real 3-way merge via the `vendor/upstream` branch, so TAK-NZ changes are
> carried forward by git and never need reinstating — see
> [`docs/UPSTREAM-SYNC.md`](../UPSTREAM-SYNC.md). Their only remaining job was as
> a reference while resolving merge conflicts.
>
> They failed even at that. Measured at v13.70.0, when they were removed:
>
> - **8 of 45** still matched the tree under `git apply --reverse --check`.
> - **19 of 45** had *every* target path missing; 8 more were partly missing.
>   Upstream's restructure moved `api/lib/` into `api/common/` and
>   `api/stateless/lib/`, and `api/routes/` into `api/stateless/routes/`. Git's
>   merge followed those renames automatically. The patch headers did not.
>
> So at the exact moment you would reach for one, it pointed at a path that no
> longer existed — worse than nothing, because it looked authoritative.
>
> Earlier problems, recorded here because they explain why the model was wrong
> rather than merely out of date:
>
> - `apply-patches.sh` applied patches **sequentially**, but they were
>   **cumulative diffs from a shared baseline**. Those two models contradict each
>   other for any file touched by more than one patch, and 19 of 57 files were.
>   Running the script against its own baseline died at patch 031, because 030 had
>   already added those lines. Nothing in the repo ever invoked the script, and it
>   has been removed.
> - They were **incomplete as a recovery mechanism**: the fork modified 83
>   upstream files and the patches covered 57. The 26 with no patch included the
>   OIDC test suite, `ConfigLogin.vue`, `SettingsCallsign.vue`, `lib/style.ts` and
>   `lib/logos.ts`. Reinstating from patches alone would have silently dropped all
>   of them — the same class of failure that lost TAK certificate provisioning
>   during the v13 port.
>
> The deleted files remain in git history if you ever need one.

---

## Authentication and identity

The largest single area. TAK-NZ replaces upstream's authentication with an in-app
OIDC flow against Authentik, and provisions TAK certificates as part of login.

### In-app OIDC login
`api/stateless/routes/login.ts`, `api/stateless/lib/oidc.ts`, `api/stateless/lib/control/oidc.ts`,
`api/common/auth.ts`, `api/common/defaults.ts`, `api/stateless/routes/server.ts`,
`app/src/components/util/LoginBox.vue`, `app/src/utils/sso.ts`, `app/src/stores/app.ts`, `cdk/lib/constructs/cloudtak-api.ts`
Upstream added its own OIDC login at v14.20.0, close to what this fork already had (the same `cloudtak-oidc` cookie,
the same `/login/oidc/exchange`), and the two were merged. What upstream owns now: the `oidc::*` settings, the state
and cookie, the code and verifier exchange for web and app (`OIDCControl`), `oidc_sub` and the unlink toggle, the
`end_session_endpoint` logout, the token endpoint auth method, errors that only show text written for the user,
and the order of the enforced password login (the password is checked, and the user must be a System
Administrator, before a Profile or certificate can be created). What stays ours is below. After a sync, each of
these is what to check.
**The settings are upstream's, the values are CDK's.** `oidc::enabled`, `enforced`, `discovery`, `client`, `scopes`
(and the public `name`, `logo`) are back in `FullConfig` and the defaults, and the login reads them. CDK gives the
container `CLOUDTAK_Config_oidc_*` variables, which the API writes to the settings table each time it starts (the
existing `CLOUDTAK_Config_` mechanism, as for the geofence password). `enabled` and `enforced` are always written,
`false` included, or an old `true` would stay. **The client secret is not written to the table** (a System
Administrator could read it back): `OIDCControl.settings()` prefers `OIDC_CLIENT_SECRET` over `oidc::secret`, the one
line in upstream's file that is ours. The admin UI keeps its note that SSO is set in CDK, instead of upstream's
editable fields. What has no setting (roles from groups, `LOCAL_ONLY_ACCOUNTS`, the Authentik API, the identity
re-check) still reads `OIDC_ENABLED` and friends, and `GET /server/oidc` stays for installed builds before v14.20.0,
which have no OTA path and read it to decide what to show.
**The user is named by `preferred_username`, falling back to `email`** (upstream: the verified email only).
`Profile.username` is what SCIM provisions (its `userName` is the Authentik username) and what the password login
names (the TAK Server `sub`), so naming SSO users by email would give a SCIM-provisioned user a second Profile at
the first login. Authentik's default email mapping also sends `email_verified: false`, which upstream's check
would turn into a refusal of every login. The name is lowercased like every Profile (`canonicalUsername`, the
Profile is created with `UserControl.generate`, which also gives the default overlays); Authentik is asked about
the name as it spells it (`identity.login`).
**The `sub` guards the name, it does not replace it.** Upstream finds the user by `sub` first. Ours binds it on the first
login (`oidc_sub`, migration 0243 of upstream) and refuses a different one for the username, and a subject that
belongs to another Profile (`OIDCControl.link`). Why: usernames are fixed in Authentik, so the case is an account
that is deleted and created again under the same name, which should not reach the Profile of the previous person.
An administrator accepts it with the unlink toggle.
**Both verifiers.** The browser's cookie holds a PKCE verifier (S256 challenge to the IdP, `code_verifier` in the token
request, and the hash is in the state), and the client holds its own, whose hash goes to `GET /login/oidc` as `challenge`.
The ID token is not validated and no `nonce` is sent, deliberately: confidential client, code redeemed directly over
TLS. The code is not recorded as used (two minutes, and it needs the client's verifier).
**A login that took longer than 10 minutes starts again.** The `state` that `GET /login/oidc` hands to the IdP
is a JWT valid for `OIDC_STATE_MS` (10 minutes). When a session ends in a tab that is left open, forced SSO sends
the tab to the IdP at once and it waits there, so the person can come back hours later, sign in, and reach the
callback with an expired state. The callback accepts an expired state that carries our signature and `t: 'oidc'`
as a reason to start over, not as an error: it discards the code and redirects to `/api/login/oidc` with the same
`challenge` (and `app`). The IdP session the person has just made answers at once, so there is no second sign-in.
Upstream returns "The login took too long" instead. A state with another signature or kind, or an `error` from
the IdP, still fails as before.
**The Authentik launch URL is the web root.** `/login/oidc` needs a `challenge`, which only the client that begins
the login can make, so nothing outside CloudTAK can link to it. The setup Lambda's `LAUNCH_URL` (Authentik's "Log
back into CloudTAK" link and application tile) is therefore `{API_URL}/`, and the login page starts SSO from there.

**Old app builds.** `GET /login/oidc` also takes `app_challenge` (and ignores `redirect`): builds before v14.20.0
send it, and a build only changes when it is republished. The scheme is `nz.tak.app` (`APP_SCHEME` in `sso.ts`,
`custom_url_scheme`, `CFBundleURLSchemes`), not upstream's `io.cloudtak.app`. The app sends it as `scheme`, which
upstream's does not, so that the server can return to either app: `GET /login/oidc` takes an optional `scheme` that
must be in `MOBILE_APP_SCHEMES` (CDK `cloudtak.mobileAppSchemes`) and is kept in the signed state (claim `s`). With no
`scheme` the login returns to `MOBILE_APP_SCHEME` (CDK `cloudtak.mobileAppScheme`, `nz.tak.app`), and `app_challenge`
always returns to `nz.tak.app`. Touches `sso.ts`, `routes/login.ts`, `lib/oidc.ts` and `lib/control/oidc.ts`.
**Logging in and out.**
- `LoginBox.vue` is upstream's v14.20.0 file with ours on top: forced SSO goes straight to the IdP (not when the page
  was reached with `local=true`, `sso_error` or `signed_out`, or while `hasPendingSSO()`), a rejected password shows
  its reason, a non-admin password under enforced SSO is sent to SSO, and there is no passkey while SSO is on.
  The `/login#sso=` fragment and the `?token=` handling are gone. `Login.vue` still settles `refreshLogin()`
  before navigating (see below).
- Logout is upstream's `getSSO()` / `signedOutUrl`, with the app returning to `/login?signed_out=1` (forced SSO would
  otherwise sign straight back in). It no longer clears the session ahead of the database wipe.
  `ssoLogoutRedirect()` in `sso.ts` is kept for `Session_Logout` (a session that the server ended).
- `GET /api/logout` redirects to the discovery document's `end_session_endpoint`; Authentik asks for an
  `id_token_hint` with a `post_logout_redirect_uri`, which we do not keep, so the person ends on Authentik's page.
**A login without a usable certificate is refused** (`The TAK Server did not issue a certificate`): upstream's
choice, not ours before. A first login, or one whose certificate is expired or revoked, has nothing a session can do
(`Failed to sync groups`). An expiring certificate that works does not block the login.
**The OIDC callback issues its session through the code and `issueSession()`**
(`api/stateless/lib/user/session.ts`), so an SSO login gets the same token pair as `POST /login` - including the
single-use refresh token.
`OIDC_FORCED` still allows system admins to log in locally via `/login?local=true`: the frontend skips the
auto-redirect and shows the form, and the backend returns 403 for non-admins, which the frontend converts into an SSO
redirect.
See [`README-OIDC.md`](README-OIDC.md) and
[`README-OIDC-FORCED.md`](README-OIDC-FORCED.md).
### TAK certificate enrollment, and the concurrency lock

`api/stateless/lib/authentik-provider.ts`, `api/stateless/routes/login.ts`

`enrollUserCertificate(username, takServerUrl)` first tries the bearer-token (M2M)
exchange, then falls back to a short-lived Authentik **app password** for the user
(`withAppPasswordToken`: create a token of intent `app_password`, read its key, log in to
TAK Server with it via `APIAuthPassword`, sign the CSR through `signHumanClientCertificate`, delete it in a
`finally` block). The v13 port dropped certificate provisioning entirely, leaving
every OIDC user with an empty `auth` — restoring it is why this exists.
**The fallback no longer sets an account password.** TAK Server logs in people through an
LDAP bind that accepts app passwords only (auth-infra: "people sign in with app passwords
only"), so a password set on the account was refused and the enrolment failed with a TAK
Server `405`. The M2M path needs `client_credentials` in the provider's `grant_types` and the
CloudTAK and WebTAK providers in `jwt_federation_providers`; the setup Lambda
(`cdk/src/cloudtak-oidc-setup`, `federation.js`) now sets both on every deploy. Authentik 2026.8
rejects a grant that is not in the provider's list ("Invalid grant_type for provider").

**The advisory lock is load-bearing.** It dates from the temporary-password fallback, where the
password was set on the *shared* Authentik account and two concurrent logins for the same user could
interleave (a `499` aborted `/login/oidc` followed 5.6s later by a `302`-completing one, same user,
seen in production logs). An app password is one token per attempt, so the interleaving is gone, but
the lock still stops two logins from enrolling two certificates at once. The sequence is wrapped in
`pg_advisory_xact_lock`, keyed on a hash of the username, so it serialises across ECS tasks.

**Certificate enrollment and attribute sync have separate `try`/`catch` blocks,
deliberately.** They used to share one, so a cert-enrollment failure aborted the
block before the callsign/group/role sync ran at all — the sync was never
reached, let alone failed. Do not recombine them.

**Both enrollment paths sign a person as `<username> (Web)`, through one function.** The
app-password fallback used to call node-tak's `Credentials.generate()`, which hard-codes the
TAK Server client uid `<username> (ETL)`. TAK Server only treats a newer certificate as a
replacement of an older one when the client uid (and user DN) match, so a person enrolled by
the fallback during a token-exchange outage and by the exchange afterwards held two active
certificates, `(ETL)` and `(Web)`. Both paths now call `signHumanClientCertificate` (CSR from
TAK Server's `/tls/config`, `signClient/v2` with `humanCertClientUid(username)`); they differ only
in the `Authorization` header (bearer vs. Basic with the app password). `Credentials.generate()` stays
for service accounts (`renewConnectionCertificate`), where `(ETL)` is correct, and a test fails if a
person-enrolment path calls it again. Certificates issued before this change keep the old uid until
they are revoked or expire.
**Both enrollment paths must resolve the real Authentik `username` before using
it as the certificate CN/clientUid.** The M2M path
(`enrollUserCertificateViaM2M`) now calls `findUserByEmailOrUsername()` up front,
same as the temp-password fallback always has — it previously built the CSR
`commonName` and `clientUid` directly from whatever identifier the OIDC callback
passed in (the `preferred_username`/`email` claim), which is not guaranteed to
equal the Authentik `username` field. Without the lookup, a person's certificate
subject would differ depending on which of the two enrollment paths happened to
succeed for them.

See [`README-CERT-ENROLLMENT-RACE.md`](README-CERT-ENROLLMENT-RACE.md).

### Authentik attribute sync

`api/stateless/routes/login.ts`, `api/stateless/lib/authentik-provider.ts`

Attribute sync is unconditional on first login (`profile.created ===
profile.updated`) so the "Welcome" wizard is suppressed for SSO users; later
logins respect `SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN`.

TAK attributes (`tak::callsign`, `tak::remarks`, `tak::group`, `tak::role`) are
written via `ProfileConfig.commit()`. They were previously passed to
`Profile.commit()`, which silently dropped them because they are not columns on
the `profile` table.

`login()` returns `tak_role` from `attributes.takRole`, applied on first login only (see Custom roles below).

**`tak_group`/`tak_role` are validated against the `TAKGroup`/`TAKRole` enums
before they leave `login()`, not passed through verbatim.** Authentik
attributes (`takColor`, `takRole`) are admin-editable free text with no
enforcement that they match CloudTAK's enum values. An invalid value used to
flow straight through into `ProfileConfig` on every login — `tak_group`/
`tak_role` are stored as free text, so the write always succeeded — and broke
that user's account: `GET /api/profile`'s response schema validates both
fields against the enum, so once a bad value was stored every subsequent
profile fetch failed with a 400, and the map (which depends on a successful
profile fetch during boot) could never load for that user. This happened in
practice from an externally-set `takColor` attribute of the literal string
`"None"`. `asTakGroup()`/`asTakRole()` (exported for the unit tests in
`api/test/authentik-provider.test.ts`) now drop an attribute that isn't a
recognised enum value and log the rejection, rather than writing it — `login.ts`'s
existing "only set if truthy" logic then leaves any previously-synced valid
value untouched instead of overwriting it with garbage.

**On the callsign suffix:** `login()` used to append `" (Web)"` to
`attributes.takCallsign`. That was **removed at v13.70.0** to match upstream. The
`" (Web)"` suffix is deliberately *kept* on the certificate `clientUid`, which is
a different identifier and prevents a browser session's certificate colliding
with the same person's device certificate.

### Authentik service accounts and LDAP

`api/stateless/lib/authentik-provider.ts`, `api/stateless/routes/ldap.ts`,
`api/stateless/routes/connection.ts`, `api/stateless/routes/agency.ts`,
`app/src/components/ETL/Connection/AgencyBadge.vue`

- `deleteMachineUser()` deletes safely behind a `machineUser: true` guard.
- All three LDAP routes fall through to Authentik when CoTAK is not configured.
- On-demand Authentik profile ID lookup when `profile.id` is null.
- Agency changes on a connection are restricted to system admins.
- `AgencyResponse` gains an optional `description` field.

### SCIM token from the environment
`api/stateless/lib/control/scim.ts`, `api/test/scim-env.test.ts`,
`cdk/src/cloudtak-oidc-setup/index.js`, `cdk/lib/constructs/cloudtak-oidc-setup.ts`

- Upstream keeps the SCIM switch and bearer token in the database (`scim::enabled`, `scim::token`), entered
  by a System Administrator. That cannot be automated: the Authentik SCIM provider has to be created with
  the same token, and nothing outside the API can write the setting.
- `ScimControl.settings()` returns `SCIM_ENABLED` / `SCIM_TOKEN` from the environment when
  `SCIM_ENABLED=true`, and never reads the database in that mode. Without the variable the upstream path is
  unchanged. This follows how OIDC is already env-driven (`isOidcEnabled`).
- The CDK stack (`cloudtak.scimEnabled`) generates the token in Secrets Manager, injects it into the API
  container, and the OIDC setup Lambda creates the Authentik `TAK-CloudTAK-SCIM` provider with it. See
  `docs/OIDC_AUTHENTICATION.md`.
- On a future upstream sync, keep the `settings()` method and its single call in `auth()`.
### Session manager token (`/api/session-manager`)
`api/stateless/routes/session-manager.ts`, `api/stateless/lib/control/session-manager.ts`
TAKTeamManager shows a person's CloudTAK login sessions on its My Devices card and lets the person end
them. It has no CloudTAK account, and the routes under `/api/user/:username/session` take a user token
(a person's own, or a System Administrator's). A System Administrator token would give a service every
administrator power, so there are two routes that take a token of their own:
`GET /api/session-manager/user/:username/session` (same list and response as the user route) and
`DELETE /api/session-manager/user/:username/session/:session` (same effect: the login and refresh tokens are
revoked and the WebSocket clients are closed). The token is `SESSION_MANAGER_TOKEN`, a generated Secrets
Manager secret (`cloudtak.sessionManagerEnabled`, on in `cdk.json`); the secret's ARN is exported as
`TAK-<stack>-CloudTAK-SessionManagerTokenSecretArn` for TAKTeamManager to import. Without the variable the
routes answer 403. Any other token, including a System Administrator's, answers 401, and the session manager
token opens nothing else. The routes authenticate themselves, like SCIM (`sessionManagerAuth`). The user
routes and the session manager routes share `SessionControl`, so both answer alike. A session is only ended
when it belongs to the user named in the path (404 otherwise).
Each session carries `last_used`: when it was last refreshed (each time an app starts or its token runs out), or
when it was made if it never was. `sort=last_used` orders by it, newest first with `order=desc`; the default sort
stays `created` (ascending), so a caller that sends no `sort` is not affected. The CloudTAK sessions list asks for
`sort=last_used&order=desc`. TAKTeamManager can do the same.

### Web session lifetime (`login::web::expiry`)
`api/common/session-lifetime.ts`, `api/common/auth.ts`, `api/stateless/lib/user/session.ts`
Hours after which a web browser session must log in again, however often it is refreshed (16 unless set, 0 = no
limit; 16 matches the Authentik session of the SSO login). `login::refresh::expiry` slides forward at every refresh, so without this an active session never has
to log in again. The native apps and scripts are not limited: the apps post their background location with the
stored token, which a shorter lifetime would silently stop.
The deadline is `created + login::web::expiry`, worked out when needed from the stored `user_agent` and the
setting, with no column of its own. It therefore applies to the sessions that exist when the setting is turned
on or lowered, and to every session when this default first deploys: those already older than the limit end at
their next request. What counts as a web session is `isWebSession()`
(the same rules as `sessionClient()` in `app/src/utils/session-client.ts`, keep them in step). The user agent is
set by the client, so this limits a stolen token only as far as the thief logs in with a browser user agent.
`issueSession()` and `refreshSession()` cut the token and the refresh window at the deadline, and `refreshSession()`
refuses and deletes a session past it. The per-request check in `auth.ts` does the same for a token that has not
run out yet and closes the session's WebSocket clients. The setting is kept for 5 seconds per API process.
A token near the deadline lives only until it, so the client refreshes again at each halving of what is left
(about ten refreshes in the last hours); the last one fails and the client goes to the login page.
### Role re-check at refresh
`api/stateless/lib/user/identity-check.ts`, `api/stateless/lib/user/session.ts`,
`AuthentikProvider.lookupUser()` in `api/stateless/lib/authentik-provider.ts`, `rolesFromGroups()` in
`api/stateless/lib/oidc.ts`
System Administrator and agency administrator come from the person's Authentik groups, but were read only at an SSO
login. `refreshSession()` now asks Authentik (`GET /api/v3/core/users/?username=&include_groups=true`, the token
CloudTAK already has: `view_user`) whether the account is active and which groups it is in:
- inactive, or no longer in Authentik: every session of the person is ended (websockets closed) and the refresh
  answers 401 "User is no longer active". The profile is not disabled, so a reactivated account signs in again
- groups changed: `system_admin` and `agency_admin` are rewritten with the same rule the SSO login uses
  (`rolesFromGroups()`), and the new token carries them. The per request check already reads access from the
  profile, so the person's other sessions follow at once
- Authentik not answering, or refusing the token: nothing changes and the refresh goes on, so an outage signs
  nobody out and changes no role. Only an answer that says the account is inactive or missing ends the sessions
Applies when SSO is on (`OIDC_ENABLED`), `AUTHENTIK_URL` and `AUTHENTIK_API_TOKEN_SECRET_ARN` are set, and the account
is not in `LOCAL_ONLY_ACCOUNTS`: the same accounts whose System Administrator flag the identity provider owns
(`isSystemAdminIdpManaged`). A person who was checked in the last 5 minutes is not asked about again.
A role that is taken away, at a refresh or at an SSO login, also closes the WebSockets the person opened with it
(`revokeOnDemotion()` in `session.ts`), except the one of their own profile. Upstream does the same for `PATCH
/api/user/:username` and for its own User Provider.

It only runs at a refresh: the apps refresh at every launch and when their token is about to run out, a browser
when its token is about to run out. A token that is used without refreshing is not looked at until it expires.
Authentik usernames keep their case and CloudTAK's are lowercase, so a miss on the exact filter is retried with a
search and compared without regard to case. The groups are those a user is directly in, which is what the `groups`
scope mapping of the OIDC provider sends at login (`ak_groups`), so login and refresh agree.
### Certificate lifecycle

`api/stateless/lib/cert-health.ts`, `api/stateless/routes/connection.ts`,
`api/stateless/routes/connection-layer.ts`

`needsCertRenewal()` reports missing, invalid, or expiring-within-N-days.
Connection delete revokes the TAK certificate and deletes the Authentik service
account. `POST /connection/:id/cert/renew` and `GET /layer/:id/health` expose
renewal and health. Renewal authenticates by password rather than by the
certificate being replaced, which may already be revoked.

See [`README-CERT-RENEWAL.md`](README-CERT-RENEWAL.md).
**A signed in user's certificate renews itself (v14.18.0 sync).** At login the SSO callback and `AuthProvider.valid()` already
re-enrol an expired, expiring or revoked certificate. A session that outlives its certificate had no such path, and upstream's
answer (a modal that asks for the password, driven by `GET /login/certificate`, the refresh and the passkey login) cannot work for
an SSO user. `certificateStatus()` in `api/stateless/lib/user/session.ts` now decides, for an account that Authentik owns
(`OIDC_ENABLED` and not in `LOCAL_ONLY_ACCOUNTS`; everyone else still gets the password modal):
- **Expired or expiring:** `api/stateless/lib/cert-auto-renew.ts` first asks Authentik, without the 5 minute cache of
  `identity-check.ts`, whether the account exists and is active. A locked or missing account gets nothing: the call ends all of its
  sessions and answers 401. If Authentik cannot be asked nothing is issued either, and the person gets the password modal. Otherwise
  it calls `AuthentikProvider.enrollUserCertificate(username, takServerUrl)` without an access token, which signs with a short-lived
  app password, stores the certificate, drops the hub's open connections (`profileSync`) and checks that TAK Server accepts it.
  Callers at the same moment in one process share one enrolment, and a failed one is not retried for 10 minutes.
- **Rejected by TAK Server (revoked, not trusted):** never renewed silently, because a revocation may be a security decision.
  `GET /login/certificate` and the refresh (the calls with `signInAgain`) end the sessions and answer 401, and
  `appStore.checkCertificate()` then sends the person to the login page. Forced SSO redirects to the identity provider, which
  decides, and only a login it accepts reaches the SSO callback that enrols the new certificate. The passkey login and
  `POST /login/certificate` return the status as before.

### Auth-failure logout

`app/src/utils/events.ts`, `app/src/stores/map.ts`,
`app/src/workers/atlas.ts`, `app/src/stores/app.ts`

A `Session_Logout` event redirects to `/api/logout` from the main thread on
auth or connection error. `appStore.logout()` also redirects there to expire
cookies.

See [`README-AUTO-LOGOUT.md`](README-AUTO-LOGOUT.md).

---

## Configuration and deployment

### Server configuration and admin provisioning

`api/common/config.ts`, `Dockerfile`, `api/nginx.conf.js`

The root `Dockerfile` is upstream's with two changes. First, `npm ci` instead of
`npm install` for both `api/` and `app/`, so a commit always builds against its
committed lockfiles (an `npm install` once floated maplibre-gl to 6.4.1 and broke
vector hillshading with no commit of ours to blame). Second, two build stages: a
`build` stage on `--platform=$BUILDPLATFORM` (native) runs `npm ci`, lint, `vue-tsc`, `vite build` and
the API `tsc`, and the final `linux/arm64` stage runs `npm ci` for the runtime
dependencies of `api/` (native code such as sharp) and copies in `api/dist` and `app/dist`. Built on an
x86 host, the lint, type-check and compile steps used to run under QEMU and took about 20
minutes per code change (eslint + vue-tsc 680 s, `tsc` 500 s); natively the whole
build takes about 2 minutes. `app/` is not in the final image (nginx serves `app/dist`), which
halves its size (2.6 GB to 1.3 GB). When porting an upstream `Dockerfile` change, put it in the stage that
matches: build steps in `build`, system packages and runtime in the final stage.

`CLOUDTAK_Server_*` environment seeding, `MediaSecret` / DynamoDB / VPC config
fields, and admin profile provisioning. Also `tileOriginHostnames`, parsed from
`CLOUDTAK_TILE_ORIGINS`.

`api/nginx.conf.js` generates the Content-Security-Policy header and injects the
trusted tile CDN origins into `connect-src` / `img-src` at container start. It sets
no `frame-ancestors`, so upstream's `X-Frame-Options: DENY` blocks all framing.

The `large_client_header_buffers` increase was **removed** once OIDC moved
in-app — it existed only for large ALB-injected OIDC cookies.

The CDK passes the passphrase of the admin P12 (`CLOUDTAK_Server_auth_password`) as an ECS secret from the TakInfra
export `TakKeystorePassSecretArn` (`cdk/lib/constructs/cloudtak-api.ts`). The context `takLegacyKeystorePass=true`
keeps the old default instead, for a TAK Server with the old PKI; no pipeline sets it.
The client ID and the client secret of the Authentik OIDC provider come from the TakInfra exports `CloudTakOidcClientId` and
`CloudTakOidcClientSecretArn` (`cdk/lib/constructs/cloudtak-oidc-setup.ts`, `cdk/src/cloudtak-oidc-setup/credentials.js`): TakInfra generates
the secret and its TAK Server trusts the application, so nothing is copied by hand. See
[`../OIDC_AUTHENTICATION.md`](../OIDC_AUTHENTICATION.md#infrastructure).

See [`README-ADMIN-ENV-VARS.md`](README-ADMIN-ENV-VARS.md).

### Node.js 26.15.1
`Dockerfile`, `tasks/{events,retention}/Dockerfile`, `tasks/{pmtiles,retention}/Dockerfile.compose`, `.github/workflows/*`,
`.github/actions/setup-cdk/action.yml`, `.nvmrc`
The exact version is pinned where upstream writes `node:26`, so a cached base image on a developer machine cannot be
older than what CI uses, and CI tests on the version the images run. Patch releases have to be taken by hand: raise all
of these together. The Dockerfiles under `tasks/` are upstream's, so keep the pin on a sync. The Lambda runtimes
(`nodejs26.x`, and the `lambda/nodejs:26` base of the tile server) are patched by AWS.

### Graviton (linux/arm64)
`cdk/lib/cloudtak-stack.ts`, `cdk/lib/constructs/{cloudtak-api,cloudtak-stateful,events-service,retention-service,lambda-functions}.ts`,
`tasks/events/Dockerfile`, `.github/workflows/{demo,production}-build.yml`
The API, stateful, events and retention Fargate tasks and the pmtiles Lambda run on ARM64. The four
docker assets set `platform: LINUX_ARM64`, and CI builds with `--platform linux/arm64` on the native
`ubuntu-24.04-arm` runner (QEMU would be far too slow for `npm ci`, tippecanoe and the Vue build).
The workflows fold `PLATFORM=linux/arm64` into the content hash, so a tag built for another
architecture is never reused.
`tasks/events/Dockerfile` picks the go-pmtiles release asset (`Linux_x86_64` or `Linux_arm64`) from
`TARGETARCH`; this is the only Dockerfile change. The root `Dockerfile` and the other task Dockerfiles
are unchanged: their base images are multi-arch, and `api/package-lock.json` already carries the arm64 musl
builds of sharp, oxlint and esbuild (the x64 sharp `optionalDependencies` pin in `api/package.json`
is skipped by npm on arm64).
ETL Lambdas stay x86_64. `api/stateless/lib/aws/lambda.ts` sets no `Architectures`, and the ETL images
come from the separate etl-* repos, which build for amd64. Do not add `Architectures` there.
A local `cdk deploy` without `usePreBuiltImages` builds for arm64 and needs arm64 emulation
(binfmt/QEMU) on an x86 host.
### Constrained links: compression, preflight cache and satellite push flags
`api/nginx.conf.js`, `api/stateless/lib/server/api.ts`, `api/common/paging.ts`, `api/stateful/lib/server/hub.ts`,
`api/stateless/lib/sprite-optimize.ts`, `api/stateless/routes/icons.ts`
Part of making the mobile apps work on a slow, high-latency link such as Starlink Direct to Cell
(tracking issue TAK-NZ/CloudTAK#345). Small server changes that help installed apps without a new app build.
Upstream took the gzip, preflight cache, FCM flag and WebSocket compression changes in v14.22.0, so those four are no
longer a difference to keep:
- **gzip** (`nginx.conf.js`, TAK-NZ/CloudTAK#346). The API returned uncompressed JSON even when the client
  asked for gzip: the overlay list is 134 KB raw and about 16 KB gzipped. nginx now compresses JSON, GeoJSON,
  JavaScript, CSS, SVG, XML and plain text over 256 bytes, for proxied responses as well. Tiles, images,
  archives and WebSocket traffic are not in `gzip_types`.
- **CORS preflight cache** (`api.ts`, TAK-NZ/CloudTAK#347). The native apps call the server cross-origin, so
  every request with an `Authorization` header is preceded by an `OPTIONS` preflight. Without
  `Access-Control-Max-Age` Chromium caches the answer for 5 seconds, per full URL. `maxAge: 7200` is the most
  Chromium honours (Safari caps it at 10 minutes).
- **FCM satellite flags** (`paging.ts`, TAK-NZ/CloudTAK#348). Android only delivers an FCM message over a
  bandwidth-constrained or restricted satellite network when the message sets `bandwidth_constrained_ok` or
  `restricted_satellite_ok`. Both are set on every Android push. The pushes are short text notifications. The
  second flag is documented as depending on carrier settings and device model, so which of the two matters on a
  given phone is to be confirmed in the real-device test (TAK-NZ/CloudTAK#356). iOS payloads are unchanged.
- **WebSocket compression** (`hub.ts`, TAK-NZ/CloudTAK#349). The hub's `WebSocketServer` now enables
  `permessage-deflate` with `threshold: 256`. `ws` leaves it off on the server and skips messages under 1 KB,
  which is where a CoT (about 0.8 KB of JSON with the same keys every time) sits. With the default context
  takeover a stream of CoTs shrinks to roughly 35 to 40 bytes per message after the first (200 messages:
  164 KB of payload, 6.9 KB on the wire). Clients that do not offer the extension are served uncompressed.
  Each open connection keeps a zlib context of about 250 KB, so budget roughly 250 MB per 1,000 clients on
  the stateful task. nginx forwards the extension negotiation unchanged. The window size is left at the default
  rather than negotiating `server_max_window_bits`, to avoid depending on every WebView accepting that parameter.
- **Default sprite sheet re-compressed** (`sprite-optimize.ts`, `icons.ts`, TAK-NZ/CloudTAK#350).
  `icons/generator.png` (3,280 icons, 1856 x 1824) is written by spritesmith with weak compression and is
  5.2 MB, and every app downloads it on a first launch. `icons.ts` now passes it through
  `optimizeSpriteImage()` once at start-up, which re-encodes it with maximum deflate compression: about
  2.0 MB (a 61% cut, about 0.3 s of CPU) with every RGBA value identical, so `generator.json` stays valid.
  A 256-colour palette PNG would be 0.7 MB but changes pixels (mean about 1 level in 255, worst icon 14% of
  its pixels along anti-aliased edges), and it was rejected to keep the icons exactly as generated. The file
  in the repository is untouched, so regenerating it with `icons/generator.ts` still works, and a failed
  re-encode falls back to the original. Per-iconset sprites (stored in the database) are not changed. The app
  caches the sheet in its local database and only downloads it on a first launch or after a sign-out wipes
  that database.
- **WebSocket heartbeat** (`app/src/workers/atlas-connection.ts` `startHeartbeat`, TAK-NZ/CloudTAK#353; upstream issue
  dfpc-coe/CloudTAK#2182). The app had no ping of its own, so a socket that was black-holed (a satellite or
  tunnel dropout, with no close frame) was not noticed until the link returned. While the socket is open and the
  app is in the foreground it now sends `{ "type": "ping" }` every 25 s; if nothing at all arrives within 15 s of a ping
  the socket is treated as closed and the existing reconnect path runs. The server already answers `pong`
  (`connection-web.ts`). The heartbeat pauses while the app is in the background and pings at once on resume. Any
  message counts as proof of life, so a busy stream never trips it. Tests: `app/src/test/atlas-connection-heartbeat.spec.ts`.
- **Start on a slow link, step 1: the login logo** (`app/src/base/config.ts`, `stores/app.ts`, `stores/map.ts`, `Loading.vue`,
  `NavHeader.vue`, `MapLoading.vue`; TAK-NZ/CloudTAK#351, #391). `login::logo` is a base64 PNG of about 176 KB, 130 KB on the wire
  (base64 of a PNG does not compress). Three places asked for it at every start, each in a config request with a fixed 10 s
  limit, so at 80 kbps (13 s alone) none could succeed, they were repeated (10 requests of 130 KB in the first minute), and
  they sat in front of the requests the boot needs: `Map boot attempt 1, 2 and 3 failed`, then the splash stayed up for good
  (an empty app on 80/30 kbps never started in 25 minutes). Now:
  - `Config.refresh` does not ask again for a key that is already on its way (merges identical in-flight requests, and asks
    only for the missing keys of an overlapping one).
  - Images (`LARGE_CONFIG_KEYS`: `login::logo`, `oidc::logo`) are requested on their own with a 120 s limit. A failed image
    request leaves the default logo and does not fail the other keys of the call.
  - `Config.peek` reads the stored copy with no request. The splash, the header and the map loading screen use it, and
    `appStore` no longer asks for the logo with the branding keys. The map store fetches the logo once, after the map is up,
    unless data saver is on (the default logo stays then). The login page still gets it with its own keys.
  - The daily `Config.sync` leaves the images out while data saver is on (`skipLarge`).
  Tests: `app/src/base/config.spec.ts`.
- **Start on a slow link, step 2: sprite sheets of other hosts after the start** (`app/src/utils/deferred-sprites.ts`,
  `stores/map.ts`; #350, #391). The map style names nine sprite sheets: ours (2 MB) and eight of other basemap hosts (Open
  Waters 1.8 MB, Amazon Location 2 MB in six sheets, LINZ 0.3 MB). MapLibre's `idle`, which the start waits for, does not fire
  until all are loaded: with the phone's own background traffic blocked, an empty app was ready after 246 s at 250/100 kbps
  and 745 s at 80/30 kbps, with the sheets (6 of 10 MB) as the longest requests. With data saver on, only ours is in the
  style at creation. `idle` then no longer waits for them, so the app is usable long before the sheets are in (measured on
  #391). The features are drawn with our sheet, and one that is drawn before it is in gets the
  placeholder pin (`IconManager.resolveImage`), so the overlays (basemap and features) wait for our sheet
  (`Sprite.get('default')`, the same download the map's own request joins, 30 minutes at most), and only then are the others
  added with `map.addSprite`, one at a time, each after the map has gone idle from the one before (120 s at most per
  sheet). Their images are skipped by the icon resolver (`NAMED_SPRITE_PREFIXES`), so MapLibre draws them once they
  arrive. With data saver off nothing changes. Tests: `utils/deferred-sprites.spec.ts`.
- **Start on a slow link, step 3: keep trying** (`app/src/utils/boot-retry.ts`, `components/CloudTAK/Map.vue`; #391). The map
  start was tried three times, then "Website Error: The request timed out" with an OK button stayed on top of the splash,
  and nothing was tried again. A failure that is a timeout (`/timed out/i` in the message: the app's request timeout, the
  config timeout, the status check) is now tried up to 12 times with a pause that doubles from 2 s to 30 s (about 8 minutes
  in all) and the loading screen says "The connection is slow - trying again…". Any other failure keeps its 3 attempts and
  "Load failed - retrying…". A storage stall on native still reloads once as before. Tests: `utils/boot-retry.spec.ts`.
### Data saver (low-data mode): position reports and the status chip
`app/src/utils/low-data.ts`, `app/src/stores/device/network.ts`, `app/src/workers/atlas.ts` (`setLowData`),
`app/src/workers/atlas-profile.ts`, `app/src/stores/map.ts`, `app/src/plugins/settings/MenuSettingsDataUse.vue`,
`app/src/components/CloudTAK/LowDataChip.vue` (in `Map.vue` and `MainMenuContents.vue`),
`api/stateless/lib/profile-location.ts`, `api/stateless/routes/profile-location.ts`,
`app/src/utils/low-data-state.ts`, `app/src/stores/modules/deferred-downloads.ts`, `app/src/stores/modules/sprite-cache.ts`,
`app/src/stores/modules/offline-packs.ts`, `app/src/base/icon.ts` (`Icon.hydrate`), `app/src/workers/atlas-sync.ts` (`syncIcons`),
`app/src/plugins/basemaps/MenuOfflinePacks.vue`, `app/src/plugins/basemaps/OfflinePackConfirmDialog.vue`
TAK-NZ/CloudTAK#354, part of #345. One place decides whether this device should use less data:
- **The decision** (`low-data.ts`, `NetworkStatus.isLowData`). The user sees it as "Data saver" ("Low data" reads as running out of data on a per-GB plan; the code keeps the name
  low-data, and the `cloudtak-low-data` key). A per-device setting (Settings, Data Use:
  Automatic, Always on, Always off; kept in `localStorage` as `cloudtak-low-data`, not in the profile). Automatic is
  on when `isUltraConstrained` or `isConstrained` is true. `isExpensive` is not used, or every phone on mobile
  data would be in low-data mode. The main thread works it out, because the plugin signals only exist there, and
  tells the worker with `Network_Change` (new optional `lowData` field) and, before the worker starts,
  `Atlas.setLowData()`.
- **What it changes.** The position is reported no more often than every 30 s, whatever `tak_loc_freq` is (a
  slower choice stays). That covers the WebSocket timer (`AtlasProfile.reportIntervalMs()`) and the native location
  layer's `minIntervalMs` (`startLocationWatch`, restarted when the mode changes). A position stays valid for
  3 intervals, at least 60 s (`selfStaleMs`), so one lost report does not stale the user out: 90 s at 30 s.
  Before this the stale time was a fixed 60 s, which also meant a user who chose an interval over 60 s went
  stale between reports.
- **Status chip** (`LowDataChip.vue`). A "Data saver" pill above the logo on the phone layout, and under it in the main
  menu, shown while the mode is on. Tapping it opens Settings, Data Use. The icon says why: a satellite for the
  ultra-constrained signal, a cell-signal icon for Data Saver, Low Data Mode or the user's own setting. The words stay
  because `isUltraConstrained` is not proof of a satellite (on Android it is also true for a network the system calls
  bandwidth-constrained). The reason (`ultra`, `constrained`, `setting`) travels with `Network_Change`
  (`lowDataReason`) and is in the tooltip and the status dot's tooltip.
- **Native route.** The plugin's POST body is fixed, so the app sends its interval in an `X-Location-Interval`
  header and `POST/PUT /api/profile/location` uses it for the stale time (`selfStaleMs`, capped at 10 minutes of
  interval; a missing or invalid header means 60 s). Older apps send no header and behave as before.
- **Not done here.** Native POSTs are still sent while the app is open, where the server discards them
  (`location-arbiter.ts`). Android's plugin code ends each POST with `disconnect()`, so each one probably opens a new
  TLS connection. Measured on a phone (#391): yes, about 7.5 KB per POST (1.35 KB up, 6.1 KB down) for a body of a few hundred
  bytes, almost all of it the TLS handshake.
- **Deferred downloads** (`shouldDeferTransfer` in `low-data.ts`). With the mode on, work nobody asked for waits:
  - *Icon sets.* `AtlasSync.syncIcons()` lists the stale iconsets (`Icon.hydrate({ defer: true })`) and fetches none, so the
    big `/api/icon?limit=0` requests do not run. The worker tells the main thread how many wait (`Deferred_Change`).
    The map still fetches single icons as it needs them (`IconManager.fetchRemoteImage`). The built-in `default` sprite is
    still fetched on a first launch, because the map cannot draw without it.
  - *Sprite refresh.* `sprite-cache.ts` keeps serving the stored sheet and holds the background refresh. A sheet that was
    never stored is still fetched, for the same reason. Mission templates are one small metadata list and are not held.
  - *Fetching them.* `stores/modules/deferred-downloads.ts` does it, from "Update now" (Settings, Data Use) or when the
    mode turns off. `syncIcons({ force: true })` skips the hold, and the `IconManager` refresh uses it because the user asked.
  - *Offline maps* are only ever started by the user. With the mode on, the pack screen shows a banner and asks first, with
    the size (`OfflinePackConfirmDialog.vue`): Download now, or Wait for Wi-Fi. A pack whose file fails its check is not
    downloaded a second time on its own; it is marked failed with the reason, and Download tries again.
  - `utils/low-data-state.ts` holds the current decision for modules that cannot import the store (sprite cache, pack
    downloader). The map store sets it.
- **Repeats on the WebSocket** (`api/stateful/lib/stream-filter.ts`, `connection-web.ts`, `connection-pool.ts` `cots()`).
  Feeds re-send entities that do not move (moored ships, weather stations, cameras) every 5 to 15 s with a new `time`, `start`
  and `stale`. On one account that was 72% of the WebSocket messages, and 10 KB/s on the wire, the whole downlink of a slow
  link (#391). A client in low-data mode gets the first message of every entity at once and a repeat of it only when half
  of its lifetime (stale minus start, at most 60 s) has passed, so the copy on the phone never goes stale. Anything that
  differs in more than `time`, `start`, `stale` and `flow` is sent at once. Tasks, file transfers, alerts, casualty requests
  and chat are never held back. The client says so with `lowdata=true` on the WebSocket URL, or `{type:'low-data', on}`
  when the mode changes (`atlas.ts` `setLowData`). `{type:'stream:reset'}` empties the server's memory for that client; the
  worker sends it after a channel change (`atlas-profile.ts` `updateChannels`), because switching a channel off clears the
  non-archived features on the device and nothing re-sends the ones of channels that stay on. A reconnect starts from nothing
  sent. The server remembers at most 20,000 entities per client. Replaying the captured stream through the rule gives
  about 60% fewer messages in 2 minutes (more in steady state).
- **Measured in the lab** (HTTP/2 + TLS, fixed manual location, WebSocket compression on): reports 30 s apart with a
  90 s stale time in low-data mode, 2 s apart (the profile's own setting) with 60 s when switched off, and back to
  30 s when switched on again, without reloading the app. A stationary user is 0.08 kbps over the WebSocket with
  compression (1.4 kbps without). A moving user was not measured.
### Quick Pic photo size with Data saver on
`app/src/utils/photo-size.ts`, `app/src/components/CloudTAK/Inputs/QuickPicInput.vue`
TAK-NZ/CloudTAK#355 (first stage), part of #354 item 6. With Data saver on, Quick Pic asks the camera for a smaller picture
(1024 px wide, JPEG quality 60) instead of 1600 px at quality 80, so it sends faster on a slow link.
- **The choice.** Data saver off: nothing changes, and the camera opens as soon as the pane does. Data saver on: the pane first
  shows "Photo size" (Data saver size, or Full size) and waits for the Take Photo button. Full size is remembered on this device
  (`localStorage` key `cloudtak-quick-pic-full-size`), like the Data saver setting itself, and applies only while Data saver is on.
- **Browser.** The `<input capture>` of the web app has no size control, so with Data saver on `shrinkPhoto()` scales the
  file on a canvas. A picture that is already small enough, cannot be decoded, or comes out larger is sent as it was.
- **Not measured.** The size of a real photo at these settings, and the upload time on a slow link. Check on a phone (#356).
### Resumable uploads (upload sessions)
`api/stateless/routes/upload.ts`, `api/stateless/lib/control/upload.ts`, `api/common/aws/s3.ts` (`listAll`, `delMany`, `putIfAbsent`),
`api/test/upload.srv.test.ts`, `cdk/lib/constructs/s3-resources.ts` (`s3.uploadRetentionDays` in `cdk.json`)
TAK-NZ/CloudTAK#355 (stage 2). New routes, nothing upstream is edited except the helper additions in `s3.ts`.
- **Why.** The single-request upload routes restart from zero when the link drops. A session takes the file in chunks and says where
  it is, so a phone on a slow link carries on from the last chunk. `PUT /api/attachment`, `POST /api/marti/missions/:guid/upload` and
  `PUT /api/import` stay as they are for older apps.
- **Calls.** `POST /api/upload` (kind `attachment`, `mission-file` or `import`; name, size, sha256, optional Data Sync) starts a session or
  finds the one that is there, and answers `done` at once when the attachment is stored. `PATCH /api/upload/:id` takes a chunk
  (`Upload-Offset` header, `application/octet-stream` body; a wrong offset is 409, ask `GET /api/upload/:id`).
  `POST /api/upload/:id/finish` repeats the last step when every byte is in but the TAK Server failed. `DELETE` cancels.
- **State is in the asset bucket**, under `upload/<id>/`: `meta.json`, one object per chunk named by its byte offset, a `lock`, and
  `done.json` with the result (so a repeat of the last chunk answers the same). The API runs as several tasks, so nothing is kept in
  memory or on local disk between requests. The id is a hash of (user, kind, Data Sync, sha256): the same file sent to the same place is
  the same session. Chunks are expired by the lifecycle rule (`s3.uploadRetentionDays`, 7 in `cdk.json`; unset keeps them).
- **Finishing.** The last chunk puts the file together, checks the SHA-256 against the announced one (422 and the session is dropped on a
  mismatch) and delivers it like the single-request route: `attachment/<sha>/<name>` in S3 (and the Data Sync, when one is given),
  a Data Sync through `Files.upload` and `attachContents`, an import through the same rows as `PUT /api/import`.
- **The TAK Server hop.** It has no resumable upload, and a repeated `POST /Marti/sync/upload` of the same bytes makes another row
  (checked on 5.9.39). So the hash is looked up first (`GET /Marti/sync/content?hash=`) and a file the TAK Server already holds is only
  attached. The TAK Server's own size limit (`GET /Marti/api/files/config`) is checked when the session starts. node-tak's `Files.config()`
  uses another path and does not work on a real server.
- **Limits.** 100 MB a file (`MAX_UPLOAD_BYTES`), chunks 16 KiB to 2 MiB.
### Upload queue: photos are kept on the device and sent in the background
`app/src/base/upload-outbox.ts`, `app/src/utils/upload-queue.ts`, `app/src/utils/use-uploads.ts`, `app/src/database.ts` (tables `upload`
and `upload_block`, db version 11), `app/src/workers/atlas-sync.ts` (`pushUploads`, `resumeUploads`, `retryUpload`, `removeUpload`),
`app/src/components/CloudTAK/Inputs/QuickPicInput.vue`, `app/src/plugins/cot/PropertyAttachments.vue`,
`app/src/components/CloudTAK/UploadStatusRow.vue`, `app/src/components/CloudTAK/UploadsChip.vue` (in `Map.vue` and `MainMenuContents.vue`),
`app/src/plugins/taknz/` (menu entry and `MenuUploads.vue`), `app/src/std.ts` (`getServer` takes a timeout)
TAK-NZ/CloudTAK#355 (stage 3). Uses the upload sessions above.
- **Quick Pic.** The photo is written to `upload`/`upload_block` and hashed (SHA-256, the same as the server's), the marker is added at once
  with that hash as its attachment, and the worker sends the bytes. The hash is final before anything is sent, so the marker never has to be
  changed afterwards. With no connection nothing is lost: the marker is on the map, the Uploads chip says "1 upload waiting", and the
  photo goes when the link returns.
- **Storage.** Bytes are kept in 256 KiB blocks (`upload_block`, key `[id+seq]`), as ArrayBuffers and not Blobs (the WebKit finding for icons), so a
  large file is never one buffer. Dexie db version 10 is the offline packs above. Upstream's last version is 9.
- **Sending** (`UploadOutbox`, same shape as `FeatureOutbox`). One pass at a time, one upload after another. Chunks are sized from how fast the
  last ones went (`nextChunkBytes`: about 8 seconds of data, 16 KiB to 512 KiB, 32 KiB to begin with) and the offset always comes from the
  server, so a chunk that arrived but was not acknowledged is not sent twice (409, then `GET`). A refusal the server will keep making (4xx other
  than 401, 408, 409, 425, 429) leaves the row `failed` with the reason; anything else retries after 30 s, doubling to 5 min, and at once when
  the connection comes back (`Sync_Trigger`) or the app starts. A session the server lost starts again from byte 0 (twice at most).
- **Screens.** Settings is untouched. Menu, Uploads lists every upload with its state; the chip sits under the Data saver chip on the map and in
  the main menu; a marker's Attachments section keeps a photo that is not sent yet (without this it would drop the hash, because the list
  follows what the server returns), shows it from the device, and says where it is. Remove on a photo also takes it off its marker.
- **A marker keeps a hash the server does not have yet.** Upstream's `PropertyAttachments.vue` wrote the list back whenever it differed from what the
  server returned, which took a hash off a marker the moment its photo was missing. The point of someone else's photo is on the map before the photo
  (it is sent from a phone on a slow link), so a viewer's copy lost the hash for good. Now only additions and removals the person made are written
  back, and the section says how many files are not on the server yet and looks again every 30 s while that is so.
- **The queue runs in the worker only.** The screens ask it through `worker.sync`. Two places sending the same row would send it twice.
- **Data Sync files** (`components/util/QueuedUpload.vue`, used by `plugins/missions/MissionContents.vue` in place of `Upload.vue`). The picker keeps
  the file on the device and answers when it is queued, not when it is sent. The Data Sync's own token (`MissionAuthorization`) is stored with the
  row and sent with each request, as the Data Sync's own screen did. The file list reads the Data Sync again when one of its files has been sent, and
  shows the files that are still waiting above it.
- **Large files on a constrained link** (`UploadConfirmDialog.vue`). With Data saver on, a file of 1 MB or more asks first: Send now, or Wait for Wi-Fi,
  with the size and the time it would take at the speed the queue last measured (`kv` key `upload::rate`; no time is given when none is known).
  A file left for Wi-Fi is `held` and `stores/modules/held-uploads.ts` lets it go when the device is on Wi-Fi or a cable. Files over 100 MB are
  refused in the picker. Imports (`PUT /api/import`) are not on the queue: the screens after them need the import's id at once.
- **Not done here.** Sending while the app is closed (needs native work and a feasibility study).
### Sibling-stack export names (webhooks and inbound email)

`api/stateless/lib/aws/lambda.ts` (`Lambda.siblingExport`),
`api/test/lambda-sibling-export.test.ts`, `api/test/connection-layer-email.srv.test.ts`,
`cdk/lib/constructs/mail.ts`, `cdk/lib/constructs/webhooks.ts`

Each layer's CloudFormation stack imports values exported by the stack that owns
webhooks and inbound email (`ApiId`, invoke role, SSM layer prefix). Upstream
derives the export name with
`config.StackName.replace(/^tak-cloudtak-/, 'tak-cloudtak-webhooks-')`.
TAK-NZ's stack is `TAK-<env>-CloudTAK`, which that lowercase prefix never matches,
so the replace was a no-op and the import named an export nothing publishes
(`TAK-Dev-CloudTAK-api`): **layer stacks with webhooks or email enabled could not be
created**. This affected the webhook imports too, not just mail.

`Lambda.siblingExport(StackName, 'webhooks' | 'mail', suffix)` keeps upstream's
derivation for `tak-cloudtak-*` names and otherwise returns
`<StackName>-<sibling>-<suffix>`, which is what the CDK exports:
`TAK-<Env>-CloudTAK-webhooks-api`, `-webhooks-role`, `-mail-layer-prefix`.
The email srv test now expects `test-mail-layer-prefix`.

**On sync:** re-apply if `git diff vendor/upstream...HEAD -- api/stateless/lib/aws/lambda.ts`
shows the five `importValue(...)` calls back in the `.replace(...)` form.

### Inbound email infrastructure (CDK only)

`cdk/lib/constructs/mail.ts`, `cdk/lib/lambda/mail-router.cjs`,
`cdk/lib/constructs/cloudtak-api.ts`, `cdk/lib/cloudtak-stack.ts`

Port of upstream `cloudformation/mail.template.js` (v13.102.4): SES Mail Manager
ingress point, rule set, archive and traffic policy, a mail bucket, the router
Lambda and its alarms, plus the `MAIL_DOMAIN` env var, the API task role's SSM
statement and the ETL role's `s3:GetObject` on the bucket. The router code is a
verbatim copy of upstream `cloudformation/lib/mail-lambda.cjs`; **diff it against
upstream on each sync**. Differences from upstream are all naming: the router may
invoke `TAK-<Env>-CloudTAK-layer-*` (not `tak-cloudtak-<env>-layer-*`), the layer
prefix is `/TAK-<Env>-CloudTAK/mail/layer/`, and the ETL grant is attached to
`TAK-<Env>-CloudTAK-etl` from the stack. It creates DNS records
`MX mail.<hostname>.<zone>`, `TXT mail.<hostname>.<zone>` (SPF) and `TXT _dmarc.mail.<hostname>.<zone>`. See
[`../EMAIL.md`](../EMAIL.md) for the flow and security notes (the ingress point is
a public, OPEN SMTP endpoint).
The Mail Manager archive has no fixed name and uses `RETAIN_ON_UPDATE_OR_DELETE`
(issue #244). A fixed name made every deploy after a failed first one fail with
"Archive already exists", because a deleted archive stays in `PENDING_DELETION` and keeps
its name reserved. The archive is still kept when the stack is deleted or the archive is
replaced, and removed only when its own first create rolls back. On a stack deployed
before this change, the first deploy replaces the archive: the old one stays behind with its mail,
unused, and can be deleted by hand.

### CloudTAK web plugins (WEB_PLUGINS)

`app/package.json`, `app/package-lock.json`, `cdk/cdk.json`, `cdk/lib/utils/web-plugins.ts`,
`cdk/lib/cloudtak-stack.ts`, `Dockerfile`, `.github/workflows/demo-build.yml`,
`.github/workflows/production-build.yml`

The root `Dockerfile` already accepts a `WEB_PLUGINS` build arg and `api/bin/plugin.ts`
(unchanged from upstream) clones each listed repository into `app/plugins/<name>` after
`COPY app/` and before `npm run lint && npm run check && npm run build`. TAK-NZ only
adds the plumbing to set that arg and the dependency the first plugin needs.

- **`pdfjs-dist` 4.10.38 (exact pin) in `app/package.json` and the lockfile.** Required
  by the `cloudtak-plugin-rubbersheet` plugin (TAK-NZ fork of
  `AdventureSeeker423/cloudtak-plugin-rubbersheet`). `npm ci` runs before plugins are
  cloned, so a plugin cannot add its own dependencies; they must already be in the app
  lockfile. The lockfile diff is `pdfjs-dist` plus its optional `@napi-rs/canvas*`
  packages only. **On sync:** if `app/package.json` or the lockfile conflicts, keep
  upstream's, re-add `pdfjs-dist@4.10.38` with `npm install --save-exact`, and check
  `git diff` shows no unrelated lockfile changes.
- **`cloudtak.webPlugins` in `cdk/cdk.json`** (TAK-NZ only, per environment). `dev-test`
  lists the rubbersheet fork, `cloudtak-plugin-weather`, `cloudtak-plugin-sar`, `cloudtak-plugin-wasp`, `cloudtak-plugin-floodhub`, `cloudtak-plugin-avalanche`, `cloudtak-plugin-capnz` and `cloudtak-plugin-excheck`, and so does `prod`. The stack resolves the effective value
  as `--context WebPlugins` (or `webPlugins`), then the `WEB_PLUGINS` env var, then
  `cdk.json`, validates it (https GitHub URLs only) and adds it to the main
  `CloudTAKDockerAsset` build args only when non-empty, so images without plugins keep
  the same asset hash.
- **Build workflows.** `demo-build.yml` reads the `dev-test` value and
  `production-build.yml` the `prod` value, validates it with the same regex, folds it
  into the image tag hash only when non-empty and passes `--build-arg WEB_PLUGINS`
  to the main image build. Demo Deployment runs on every push to main, including `cdk/cdk.json` changes.
- **The commits of the plugins are part of the image identity (`WEB_PLUGINS_REV`).** The plugins are cloned
  while the image builds, so a commit in a plugin repository changed neither CDK's hash of the build
  context, nor the tag of the CI images (a hash of `api/`, `app/`, `tasks/` and the plugin URLs), nor Docker's
  cache of the plugin layer: a deploy reused the old image and the new plugin never arrived. The stack
  now asks each plugin repository for its HEAD commit with `git ls-remote` (only for local builds, not for
  pre-built images) and passes the commits as `--build-arg WEB_PLUGINS_REV`. `demo-build.yml` and
  `production-build.yml` do the same and fold the commits into the tag hash. A new plugin commit therefore
  builds a new image on the next deploy. It does not start a deploy by itself: that still needs a push to
  CloudTAK or a manual run of Demo Deployment. `--context WebPluginsRev=<value>` (or the `WEB_PLUGINS_REV`
  env var) replaces the look-up, for an offline synth.
- **Change in the `Dockerfile` (TAK-NZ).** `ARG WEB_PLUGINS_REV` and the same value in the environment of the
  `RUN ... node bin/plugin.ts` line, which is what makes Docker rebuild that layer when a plugin has moved on.
  `api/bin/plugin.ts` is unchanged from upstream: it clones the plugin's default branch tip with
  `--depth 1`; there is no ref pinning. **On sync:** keep the `WEB_PLUGINS_REV` lines in the `RUN` command.

See [`../DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md#installing-cloudtak-plugins-web_plugins)
for how to use it.

Plugins that put controls at the bottom of the map share one convention so their bars do not cover each other (yield, minimize, selector dot). See [`PLUGIN-PANELS.md`](PLUGIN-PANELS.md).

### Weather plugin relay (`/api/weather`)
`api/stateless/routes/weather.ts`, `api/stateless/lib/weather/relay-*.ts`,
`api/test/weather-relay-lib.test.ts`, `api/test/weather.srv.test.ts`, `api/test/weather-images.ts`,
`api/test/fixtures/get_schema.json`, `cdk/cdk.json`, `cloudtak-config.env.example`,
`scripts/set-weather-proxy-config.sh`

New files only, except the schema fixture and the `cdk.json` edits (plus `cloudtak-config.env.example`
and the docs). The relay serves `GET /api/weather/status`
and `GET /api/weather/tile/:z/:x/:y.png` for the `cloudtak-plugin-weather` plugin and
fetches tiles from the weather-proxy with a server-side key.

- **Tile image type.** The relay serves PNG or WebP tiles. Rainbow `clouds` tiles are WebP, but
  the weather-proxy labels every tile `image/png`, so the relay checks the image bytes (PNG or
  WebP), sends the detected `Content-Type` (the route path keeps `.png`) and answers 502 for
  anything else.
- **Snapshots.** `relay-snapshot.ts` (new) asks the proxy's `GET /snapshot?layer=` for the newest
  snapshot of each layer (Rainbow publishes `clouds` later than rain). `GET /api/weather/status`
  keeps its five fields and adds `latest` (`{snapshot, source: 'rainbow' | 'computed'}` per layer,
  omitted when the relay is disabled), `stepSeconds: 600` and `windowSeconds: 7200`. The lookup is
  cached 30 s per layer, shared by concurrent callers, skipped while the upstream is paused, and
  waits at most 2.5 s; any failure (older proxy answering 404, 400, 5xx, bad JSON, timeout) gives
  `source: 'computed'` and the status still answers 200. The tile route accepts a snapshot from
  `latest - 7200` up to any newer value: a newer one is served as the layer's latest, an older one
  is `400 snapshot out of range`. The cache key holds the effective snapshot, so a client clock
  that runs ahead of a lagging layer shares one cache entry and one upstream call.
- **Cache policy.** A tile is immutable only when the request named its snapshot (a 10-digit
  `snapshot` equal to the effective one, so not absent, not `latest`, not clamped to a lagging
  layer) and the upstream `X-Weather-Snapshot` equals it (and the answer is not a fallback, error
  or `no-store`): relay TTL 7200 s and `Cache-Control: private, max-age=3600`. A cache hit gives
  `max-age=3600` only to a pinned request; an unpinned request on the same entry gets
  `max-age=600`, and an entry filled by an unpinned request keeps a 600 s TTL. Without the header
  (older proxy) or with a different value the TTL stays 600 s with `max-age=600`; fallback tiles are not cached at the relay and get
  `max-age=30`. An upstream `400` is now answered as `400` (was `502`). The audit log line also
  has `snapshot` and `immutable`. Upstream-owned files are untouched; the schema fixture does not
  change because the new status fields are optional response fields.
- **Schema fixture.** `api/test/fixtures/get_schema.json` gained the two weather keys,
  because `schema.srv.test.ts` deep-equals it against `GET /api/schema`. **On sync:**
  re-run that test with `UPDATE=1` and keep upstream's keys.
- **Env vars.** `WEATHER_PROXY_URL`, `WEATHER_PROXY_KEY`, `WEATHER_RATE_LIMIT`, read from
  the environment (S3 config file). There are no `FullConfig` keys, so `types.ts`,
  `defaults.ts`, `config.ts` and `AdminConfig.vue` stay identical to upstream and cannot
  conflict on sync.
- **`cdk.json`.** `dev-test` `webPlugins` also lists
  `https://github.com/TAK-NZ/cloudtak-plugin-weather.git`.
- **Licence.** The plugin repo is AGPL-3.0-only because its `lib/host.ts` imports
  `app/src/std.ts`.
- **Upstream pressure.** The weather-proxy allows 600 requests per minute per client IP and
  re-arms its counter TTL on every allowed hit. The relay caps upstream fetches at 500 per
  minute per API task. When the proxy answers 429, or that cap is hit, the task stops calling
  the proxy for 5 to 120 s (the proxy's `Retry-After`, default 30 s). In that time cache hits
  are still served and cache misses get `429` with `Retry-After` and `Cache-Control: no-store`.
  The pause is in memory and per process. `WEATHER_RATE_LIMIT` (per user) is unchanged.
- **Session token in URLs and access logs.** The plugin loads tiles through MapLibre, which
  cannot send an `Authorization` header, so tile URLs carry `?token=<session token>`. The
  platform access log (`morgan 'combined'` in `@openaddresses/batch-schema`, which skips only
  2xx and 3xx responses) writes the full URL of every other response, so a 401, 403, 429 or
  502 tile response would log a valid session token. Other CloudTAK tile routes already work
  this way. The upstream-owned logger is not edited. Instead `weather.ts` has a `/weather`
  middleware that hands the access log a copy of `req.originalUrl` with `token=***` and keeps
  the real URL in `res.locals.weatherUrl` for the handler (covered by `weather.srv.test.ts`
  test 19). Tokens are session tokens, so short sessions limit the exposure of anything logged
  elsewhere, for example by a proxy in front of the API. A tile loader that sends an
  `Authorization` header would remove the query token.
- **Operator script.** `scripts/set-weather-proxy-config.sh` (new file, TAK-NZ only; `scripts/**`
  is not in the CDK image asset) writes the three variables into the live `cloudtak-config.env`
  in the BaseInfra config bucket, with a local backup, and never prints the key.

See [`../DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md#weather-plugin-cloudtak-plugin-weather)
for setup.
### SAR plugin relay (`/api/sar`)
`api/stateless/routes/sar.ts`, `api/stateless/lib/sar/relay-*.ts`,
`api/test/sar-relay-lib.test.ts`, `api/test/sar.srv.test.ts`,
`api/test/fixtures/get_schema.json`, `cloudtak-config.env.example`
New files only, except the schema fixture, `app/plugin.ts` (the `feature.add` / `feature.remove`
entry below), `cloudtak-config.env.example` and the docs. The
relay serves `GET /api/sar/status`, `POST /api/sar/travel-time` and `POST /api/sar/tarr` for the
`cloudtak-plugin-sar` plugin and calls the SAR engine (`POST {SAR_SERVICE_URL}/travel-time` or
`/tarr`) with a server-side key in
the `x-api-key` header. It follows the weather relay: same config parsing, the weather
`FixedWindowLimiter` (imported, not copied), `@tak-ps/node-safeurl` for the upstream call, and an
audit line. Apart from `app/plugin.ts`, upstream-owned files are untouched.
- **Endpoints.** `GET /api/sar/status` returns `{apiVersion: 1, enabled, modes}` (`modes` is
  `['travel-time', 'tarr']` whatever the configuration; a plugin that gets no `modes` treats the
  relay as travel-time only) and never calls the engine (60 calls per user and minute). `POST /api/sar/travel-time` takes
  `{ipp: {lat, lng}, speed_kmh, intervals_hours, radius_km?}`. Bounds: latitude -48 to -33.5,
  longitude 165.5 to 179.5, speed 0.1 to 10 km/h, 1 to 8 bands of 0.25 to 24 hours, radius 1 to
  30 km. Both need a user session. The platform validator coerces number strings and drops
  unknown keys; the relay rebuilds the engine request from the parsed values (bands sorted and
  unique), so nothing else is forwarded.
- **TARR.** `POST /api/sar/tarr` takes `{ipp: {lat, lng}, profile, ecoregion?, terrain?}` with the
  same `ipp` bounds. `profile` is 1 to 40 characters from `A-Za-z0-9 ()-`; `ecoregion` and
  `terrain` are 1 to 20 letters. The relay does not know the profile list (it would drift); the
  engine checks membership and answers 400, which the relay reports as
  `The SAR service rejected the request`. The request has no radius, speed or interval: the
  engine derives them. The relay rebuilds `{ipp, profile, ecoregion?, terrain?}` from the parsed
  values and calls `{SAR_SERVICE_URL}/tarr`. It uses the same 8 KB cap, error shape and mapping
  as travel-time. A 200 is accepted only with `mode: 'tarr'`; a travel-time answer on the TARR
  route (or the reverse) is a 502.
- **Order in the POST handlers.** Session, configuration (502 when disabled), per-user rate limit
  (`SAR_RATE_LIMIT`, default 6 a minute, `429` with `Retry-After`), engine call. Travel-time and
  TARR share one limiter, so one call of each uses two of the allowed calls.
- **Answers.** Every response carries `Cache-Control: no-store`. The engine's answer is mapped as
  follows and engine messages are never forwarded, except the 422 message:

  | Engine | Relay |
  |---|---|
  | 200 with `status: 'ok'`, `mode: 'travel-time'` and a `FeatureCollection` | 200 with only `status, mode, contours, parameters, bbox, warnings, data, attribution, disclaimer, timings_s` |
  | TARR: 200 with `status: 'ok'`, `mode: 'tarr'` and a `FeatureCollection` | 200 with the same keys plus `calibration` |
  | 200 with invalid JSON or another shape | 502 `SAR service unavailable` |
  | 422 with a string `message` | 422 with the message (control characters removed, at most 300 characters) plus `code` (lowercase token, for example `area_too_dense` for dense city requests), `suggested_radius_km` (finite, 1 to 30) and `suggested_max_hours` (finite, 0.25 to 24), each only when valid. Other upstream fields are dropped. A 422 without `code` (sea, lake, out of range) passes through the same way |
  | 422 not parseable | 502 |
  | 400 | 400 `The SAR service rejected the request` |
  | 413 | 413 `Request too large` |
  | 401, 403, 404, 405, other 4xx, redirect, network error, blocked address, relay disabled | 502 `SAR service unavailable` (401 and 403 also log that the key was rejected, at most once a minute) |
  | 500 | 500 `Analysis failed. Try again, or try a smaller area.` |
  | 502, 503, 504, timeout, HTML error page | 504 `SAR service timed out` with `Retry-After: 30` |
  | relay rate limit | 429 `Too many SAR requests` with `Retry-After` |

- **Timeout.** The relay waits 70 s for the engine (a cold calculation takes up to about a
  minute). The ALB idle timeout is 4000 s, so no CDK change is needed.
- **Body cap.** A `/sar` router middleware answers `413` when `Content-Length` or the re-serialised
  body is over 8192 bytes. The platform body parser in `stateless/lib/server/api.ts`
  (upstream-owned, `limit: 50`) still reads up to 50 MB before this runs. **Known limitation:**
  the cap protects the engine, not the API's memory.
- **Audit line.** `console.info(JSON.stringify({type: 'sar', username, status, ms, speed_kmh,
  intervals, radius_km, upstream}))`. `intervals` is the number of bands and `radius_km` the
  requested radius (or null). The TARR line is
  `{type: 'sar', mode: 'tarr', username, status, ms, profile, upstream}`. Neither contains the
  coordinates, the key, a session token or an engine body. Strings that are logged pass through a redaction that removes the key, `x-api-key`
  values and bearer tokens.
- **Schema fixture.** `api/test/fixtures/get_schema.json` gained the three SAR keys by hand
  (`schema.srv.test.ts` deep-equals it against `GET /api/schema`). The fixture is already stale on
  `main` (basemap sprite and certificate renew routes), so that test fails before and after this
  change; the failing diff contains no `/sar/` line. **On sync:** re-run that test with
  `UPDATE=1` and keep upstream's keys.
- **Env vars.** `SAR_SERVICE_URL`, `SAR_SERVICE_KEY`, `SAR_RATE_LIMIT`, read from the environment
  (S3 config file) on every call. No `FullConfig` keys, so `types.ts`, `defaults.ts`, `config.ts`
  and `AdminConfig.vue` stay identical to upstream. There is no operator script.
- **`cdk.json`.** `dev-test` `webPlugins` also lists
  `https://github.com/TAK-NZ/cloudtak-plugin-sar.git`. The image build clones the default branch of
  the plugin repo, so the plugin must be merged there before the image is built.
See [`../DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md#sar-travel-time-plugin-cloudtak-plugin-sar)
for setup.
### ExCheck relay (`/api/marti/excheck`)
`api/stateless/routes/marti-excheck.ts`, `api/stateless/lib/excheck/{types,xml,progress,client}.ts`,
`api/test/excheck.test.ts`, `api/test/marti-excheck.srv.test.ts`, `api/test/fixtures/excheck/`,
`api/test/fixtures/get_schema.json`
New files only, except the schema fixture and the docs. The relay serves TAK Server's ExCheck API
(`/Marti/api/excheck`, the one the ExCheck plugins of ATAK and WinTAK use) as JSON, for the
`cloudtak-plugin-excheck` plugin. node-tak has no ExCheck client
(dfpc-coe/node-tak#43), so `lib/excheck/client.ts` calls `TAKAPI.fetch` directly. Its methods are the ones such a
client would have, so it can move into node-tak. Tracked in TAK-NZ/CloudTAK#319.
- **Identity.** A request goes out on the signed-in user's TAK connection (their certificate), so what a user
  sees follows their channels. `clientUid` is `profileUid(username)` and the callsign is the profile's; both are
  set on the server and never read from the request. A checklist or template created through the relay carries the
  user as its creator whatever the body says. Only users can call these routes, not Layer or Connection tokens. Responses
  carry `Cache-Control: no-store`.
- **Checklists.** `GET /marti/excheck/checklist` (details of the active ones), `POST` (create from a full
  definition, or update an existing one), `GET /marti/excheck/checklist/:checklist`, `.../progress`
  (`{uid, name, total, done, overdue, read}`), `DELETE` (stop), `PUT`, `GET` and `DELETE`
  `.../task/:task`, `PUT` and `DELETE` `.../mission/:mission` (link and unlink a Data Sync), and `GET` and `PUT`
  `.../channels` (the channels that can see a checklist). `GET /marti/excheck/datasync/:name` gives a Data Sync's GUID and the UIDs of
  the checklists linked to it (its external data), and `progress` also carries the Data Syncs the checklist says it is linked to.
- **A checklist's Mission is looked up by name, not through `Mission.get`.** The Mission of a checklist is named with the checklist's UID, and
  node-tak takes any name that looks like a UUID for a GUID and asks for `/Marti/api/missions/guid/<name>`, which is never found. The client
  asks `/Marti/api/missions/<name>` itself and gives `Mission.update` the Mission's real GUID. (Reading or changing a checklist's channels
  failed with a 404 until this.)
- **Channels.** The ExCheck API takes the channels of the request, which are all of the user's, and has no parameter to choose.
  `POST .../template/:template/start` takes `channels` (1 to 50 names): the checklist is started and then narrowed with
  `Mission.update(guid, { group })`, and stopped again when that fails, so it is never left visible to all of the user's channels.
  `PUT .../channels` does the same later. **Checked on a TAK Server 5.9 (Dev, five non-admin users in channels a, b and c):**
  - A change of a Mission's channels needs the owner role, which the TAK Server takes from the token of the owner's own subscription
    (`GET /Marti/api/missions/<uid>/subscription?uid=<clientUid>`, sent as `MissionAuthorization: Bearer <token>`). Without it the server
    answers **200 and changes nothing**, so the client sends the token and reads the channels back, and answers 403 when they did not
    change. The creator of a checklist has such a subscription (ExCheck's start makes it); a member has none, so a member cannot change them.
  - With the token the Mission and its linked documents move to the new channels, a channel the owner is not in is refused with 403, and
    afterwards only people in the new channels list, open or complete the checklist (the others get 403 or 404).
  - A task that someone saves is stored with **that person's** channels, not the checklist's. With a checklist in a and b, a task ticked by
    a user in only a is not seen as ticked by a user in only b, and the reverse: each sees the other's tick as Pending. Someone in a, b and c
    stores a task in a, b and c. The `MissionUseGroupsForContents` setting (default false) would make saved tasks take the Mission's channels,
    for every Mission.
  - The Mission of a checklist is named with its UID, which node-tak takes for a GUID (`/missions/guid/<uid>` answers 404), so the client asks
    for it by name and updates it by its GUID.
- **Template channels.** The templates sit in one Mission, `exchecktemplates` (open to all channels, the Mission is not what separates
  them), and each template file carries the channels of its creator. `POST /marti/excheck/template` takes `channels`: the template is then
  not created through the ExCheck API but stored with the TAK Server's file upload (`POST /Marti/sync/upload` with `Groups`, which the server
  checks against the user's own channels, and the metadata the ExCheck API gives its templates: `Tool=ExCheck`, `UID`, `Name`, `DownloadPath`,
  `MIMEType`, `Keywords` = name, description, callsign) and added to `exchecktemplates` with `PUT /Marti/api/missions/exchecktemplates/contents`.
  The file is removed again (`/Marti/sync/delete?hash=`) when it cannot be added. Checked on a TAK Server 5.9 with users who are not admins: the
  upload stores the template in the chosen channels, adding it to the list is allowed (a user who is not subscribed to `exchecktemplates` has
  the global default role `MISSION_SUBSCRIBER` there, which can write), and a channel the uploader is not in is refused (500). The file upload
  hashes with `pgcrypto`, which the TAK Server 5.9 migrations no longer create, so the TAK database needs that extension. The upload checks name, description, callsign and channels against `MartiSafeString`, so
  an apostrophe, semicolon, percent sign, question mark, quote or angle bracket is refused; the relay says so before asking, which the
  ExCheck API does not. **The TAK Server does not say which channels a file is in** (not in the list of templates, the file search or the Mission's contents, and
  there is no endpoint to read or change them), so the relay keeps what it set in the table `excheck_template_channel` (fork migration `0001_excheck_template_channel`) when it stores a
  template, returns it with the list of templates and from `GET /marti/excheck/template/:template/channels` (only for a template the TAK Server opens
  for the user), and forgets it when the template is deleted. A template made in ATAK or WinTAK, or before this, has none listed. The CSV upload
  with `channels` is made through the ExCheck API first, because only that reads the CSV, then read back, stored again in the chosen channels under a
  new UID and deleted from the first place: for a moment it is in all of the user's channels.
  **The list of templates is not filtered by channel.** The Mission that lists them names every template to every user (checked on a TAK Server 5.9: a user
  in none of a template's channels sees its name, description and callsign in the list, gets a 500 when opening it and a 404 when starting
  from it). The relay therefore asks for each listed template and leaves out the ones the server refuses (404 or 500).
- **The list of active checklists is behind on Data Syncs.** The TAK Server builds it from the newest header document of each checklist
  that is linked to the checklist's Mission, and the newer header it saves when a Data Sync is added is stored but not linked (the same
  defect as a new task). A full read of the checklist takes the newest header by UID and has the Data Sync, so the plugin takes the Data
  Syncs of a checklist from `progress`, and the checklists of a Data Sync from `datasync/:name`.
- **Templates.** `GET /marti/excheck/template`, `POST` (full definition), `POST .../template/csv`, `GET` and `DELETE
  .../template/:template`, `POST .../template/:template/start`, and `PUT` and `DELETE`
  `.../template/:template/task/:task`.
- **Model.** The JSON is the XML of the server's `com.bbn.marti.excheck.checklist` classes with the `checklist` and
  `column` prefixes dropped (`columnName` is `name`, a task's `value` list is `values`). Statuses are the strings the
  clients use: `Pending`, `Complete`, `Complete (late)`, `Late`. `xml.ts` writes elements in the server's
  `propOrder`, escapes text, drops control characters and writes a blank value as a single space, as the server
  does. A document that is cut off or is not XML is a 502. Input limits: 2000 tasks, 50 columns, 50 values per task,
  2 MB of CSV.
- **Answers.** TAK Server's answer is mapped and its body is never forwarded (it can be an HTML error page):
  | TAK Server | Relay |
  |---|---|
  | 2xx | the parsed answer |
  | 404 | 404 `<thing> was not found on the TAK Server` |
  | 400 | 400 `The TAK Server did not accept <thing>` |
  | 401, 403 | 403 `The TAK Server refused <thing>` |
  | anything else, or an answer that cannot be read | 502 |
- **Behaviour of the TAK Server that callers must allow for.** Read from the 5.7 source and the 5.9 build:
  a task `PUT` replaces the whole task and the last write wins, so a client re-reads the task and sends it all back.
  Stopping a checklist deletes its documents and subscriptions and keeps no archive, and a Data Sync it was linked to
  keeps its entry. A checklist is registered with one Data Sync at a time: linking it to a second moves it. A template
  that exists cannot be created again, and its name, description and columns cannot be changed in place, only its
  tasks. Templates have no list endpoint: they are the contents of the `exchecktemplates` mission, which is what
  `client.templates()` reads. Access to a checklist follows the user's channels. A task `PUT` with a UID the checklist
  does not have is stored by the TAK Server but not linked to the checklist, so it is never listed: a running
  checklist keeps the tasks it started with, and tasks and phases belong in the template.
- **Progress.** `done` counts `Complete` and `Complete (late)`. A task is overdue when it is not done and is `Late`
  or its `dueDTG` has passed. `dueRelativeTime` is not used: how the clients write it has not been checked against a
  real client. The TAK Server answers a checklist with one lookup per task, so ask for progress when a board or list is
  shown, not on a timer.
- **Not verified.** The fixtures are built from the server source and bytecode. No ATAK or WinTAK request has been
  captured yet.
- **Schema fixture.** `api/test/fixtures/get_schema.json` gained the ExCheck routes (regenerated with
  `UPDATE=1 StackName=test npx tsx --test --test-force-exit test/schema.srv.test.ts`; the diff is additions only).
  **On sync:** re-run that and keep upstream's keys.
### Plugin API: `feature.add` and `feature.remove`
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
`PluginAPI.feature` had only the read side (`list`, `stream`). The SAR plugin turns its result
into map features that users can move into a Data Sync or a data package, so it needs a write
side. An additive block in `get feature()` (plus two imports and `export type { InputFeature }`)
adds:
- `add(features, {mission?})`: deep-copies the features, sets `origin = {mode: 'Mission', mode_id}`
  on each copy when `mission` is given (the user must be subscribed to that Data Sync, otherwise
  the store rejects), calls `mapStore.worker.db.addAll(copies, {authored: true})`, then
  `mapStore.refresh()`. `authored` is what the draw tool uses: the features are saved to the
  profile and, in a Data Sync, pushed to the TAK Server.
- `remove(ids, { mission? })`: `mapStore.worker.db.remove(id)` for every id; if any fails, the first failure is
  thrown after all were tried. `mission: true` passes the option the radial menu's delete uses, so a feature
  filed in a Data Sync is found and deleted from it. Without it `db.remove` looks only at features received live,
  finds nothing for a Data Sync feature, and returns without error.
- **Rejected alternative.** Importing `useMapStore` by relative path from the plugin, as Rubber
  Sheet imports host files. It needs no host change, but the plugin would depend on the shape of
  the Comlink worker and on an initialised Pinia, and every plugin test would have to mock both.
- **On sync:** keep the block; if upstream adds its own write API, switch to it.

---

## Basemaps, tiles and terrain

### TileJSON, sprites and CSP

`api/common/types.ts`, `api/stateless/routes/basemap.ts`,
`api/stateless/lib/interface-basemap.ts`, `app/src/base/overlay-class.ts`,
`app/src/stores/map.ts`

Adds `sprite` / `glyphs` to the `TileJSON` schema and merges the `tilejson` blob
into PMTiles and non-URL TileJSON responses. Upstream's `sprite` / `glyphs` are
stripped to prevent CSP leakage.

The LINZ topographic sprite is loaded **directly** from
`basemaps.linz.govt.nz`, which serves `Access-Control-Allow-Origin: *`, rather
than proxied through the API. The tile proxy is bypassed in the TileJSON endpoint
when the basemap hostname is in the trusted set. An earlier design proxied the
sprite through `GET /api/basemap/sprite/:name.json|.png` and registered sprites
per overlay reactively; that caused timing races and was replaced by loading the
sprite unconditionally in the map init style.

The Open Waters chart sprite (`freenauticalchart`, from `tiles.openwaters.io`) is loaded the
same way, and `IconManager` skips `freenauticalchart:` image ids like it does
`linz-topographic:` ones. The matching style layers are CloudTAK `styles` arrays in
`config/Seamap_Vector_Map_Styles/`: `Seamap_Overlay_CDN.migrated.json` (the `seamap` source,
55 layers) and `Seascape_Overlay_CDN.migrated.json` (the Seascape layers from Seamap's own
`style.json`, 4 layers, which is what the Open Waters viewer draws). Both are zxy/mvt/vector
overlays that must be set to Tile Size 512, because at the form default of 256 MapLibre
evaluates zoom one level deeper. `tiles.openwaters.io` must be in `CLOUDTAK_TILE_ORIGINS`, or the
browser blocks the sprite. Labels use `Open Sans Bold`, the only face declared in `font-faces`.
The depth shading and hillshade layers are omitted, because the shared `__terrain__` source
would apply them to the land DEM. Setup is in
[`OPEN-WATERS-OVERLAYS.md`](../OPEN-WATERS-OVERLAYS.md).

Every sprite sheet the map loads from another host is kept in the local database
(`app/src/stores/modules/sprite-cache.ts`, TAK-NZ/CloudTAK#272). The map's `transformRequest` calls
`cacheSpriteRequest()` for each `SpriteJSON` and `SpriteImage` request and points public https sprite files
at a fork-only `cloudtak-sprite-cache://` protocol, so nothing is listed per sprite: the LINZ and Open Waters
sheets, the Amazon Location sheets, a sprite an admin sets on a basemap, and one a future style brings are
all covered. Requests with a query string or credentials, plain http, and our own server's sprites are left
alone (our own sheets carry tokens, and the `default` sheet has its own cache). The first request for a sheet
fetches the JSON and PNG as a pair (one request per file), checks that the JSON has icons and that the PNG has
the PNG signature and decodes, and stores the pair in the Dexie `sprite` table under
`sprite-cache:<url without extension>`. Every later request is served from there: no network, so the sheets
work offline, and Open Waters (`max-age=0, must-revalidate`, so it was revalidated on every launch) stops
costing a request. A sheet older than 3 days is served at once and refreshed in the background with a
conditional request (`cache: 'no-cache'`, so an unchanged sheet is a 304), at most once an hour, and a failed
or invalid refresh keeps the stored pair. Requests use a 30 s idle timeout (headers or any body chunk), so a
2 MB sheet can finish on a slow link. At most 30 sheets are kept, oldest dropped first. When a sheet has never
been fetched and cannot be now, the handler returns an empty sheet and stores nothing, because MapLibre waits
for every sprite of a style: on `main`, one unreachable sheet left the map with no sprite images at all (0,
against 3,280 with the stand-in). `UNCACHED_SPRITE_HOSTS` lists hosts that must never be stored. It is empty on
purpose: the sheets are public icon images, not tiles, and the AWS Service Terms (section 82.4) bar caching
Location Data such as map tiles, geocodes and routes, not style assets. Add a host there if a provider's terms
ever say otherwise.
`vector_layers` is emitted **only when actually known**. Upstream's
`[{id:'out'}]` default is CloudTAK's ETL convention and is wrong for proxied LINZ
tiles; there is no `vector_layers` column, so it always fired. v13.26.0 emitted
none. Cosmetic — MapLibre warns and still renders — but the ~285 console errors
masked a real hillshade bug.

See [`README-SPRITE-DUPLICATE.md`](README-SPRITE-DUPLICATE.md).

### Sprite and terrain per basemap

`api/stateless/lib/basemap-sprite.ts`, `api/stateless/routes/{basemap,config,profile-overlays}.ts`,
`app/src/utils/{basemap-config,overlay-sprite}.ts`, `app/src/base/overlay-class.ts`,
`app/src/stores/map.ts`, `app/src/stores/modules/icons.ts`

A basemap can carry its own sprite (`sprite` and `spriteId` in its `tilejson` column) and name the
raster-dem basemap that 3D terrain and hillshade use while it is shown (setting
`map::terrain::by-basemap`). No migration. `Overlay.init()` registers the sprite with
`map.addSprite()`, and `mapStore.syncTerrain()` swaps the terrain source when the visible basemap
changes. The API's `OverlayTileJSON` response schema had to list `sprite` and `spriteId`, because it
strips unlisted keys. `Setting.typed()` now also parses object-valued settings. Setup and rules are in
[`BASEMAP-SPRITE-TERRAIN.md`](../BASEMAP-SPRITE-TERRAIN.md).

### Overlay slots
`app/src/utils/overlay-slot.ts`, `app/src/base/overlay.ts`,
`app/src/components/CloudTAK/Menu/MenuOverlays.vue`, `scripts/migrate-aws-style.mjs`
A basemap tags a layer as a slot (`metadata["cloudtak:slot"]`) and an overlay asks for it
(`metadata["cloudtak:place"]`). `OverlayManager.applySlots()` then draws the overlay inside the basemap, beside
the tagged layer, instead of above the whole basemap. Used by Seascape, to replace the ocean. A slotted
overlay ranks just above the basemap in `compareStack()`, is pinned in the overlay list, and is left out of
`applyStackOrder()`'s block packing. No migration and no new setting. Details in
[`OVERLAY-SLOTS.md`](../OVERLAY-SLOTS.md).
### Hillshade and terrain sources

`api/stateless/lib/interface-basemap.ts`, `app/src/base/overlay-class.ts`

`ensureTerrainSource()` and the `__terrain__` sentinel let a hillshade layer
reference a raster-dem source that may not exist yet; `OverlayManager` re-attempts
deferred hillshade layers when the source arrives, and
`BasemapProtocol.isValidStyle()` accepts hillshade layers using either.

**The source must be added by passing the TileJSON `url` to `addSource()`, not a
spread TileJSON object.** MapLibre 6.4.1 rejects unknown properties
(`tilejson`, `version`, `name`, `description`, `scheme`, `center`, `actions`), and
`Style.addSource()` returns early when it does — so `__terrain__` never existed
and relief shading silently vanished.

Related: `initOverlays()` calls `this.updateBackground()` after
`OverlayManager.appendLoaded(...)`, because `visibleBasemaps()` reads `loaded`,
which was still empty when `addLayers()` ran — that was the missing ocean fill.

Layer-id prefixing is done server-side since v13.113.0, by
`ProfileOverlayControl.normalizeStyles()` in `api/common/control/profile-overlay.ts`
(upstream removed the client `Overlay.replace()` / `create()` save path, and with it
our `namespaceStyles()` helper). It is idempotent, so re-selecting a basemap cannot
grow ids like `23-23-23-Background`. **TAK-NZ change:** upstream rewrites `source`
on every non-`background` layer; we also skip `hillshade`, because those layers
point at the shared `__terrain__` raster-dem source rather than the overlay's own.
Without that exemption a stored hillshade layer is re-pointed at a source it cannot
use. Drop it if upstream ever supports a shared terrain source.

### Server-side elevation

`api/stateless/lib/terrain.ts`, `api/stateless/routes/search.ts`,
`app/src/plugins/query/Elevation.vue`, test `api/test/terrain.test.ts`

`Elevation.vue` used MapLibre's `queryTerrainElevation()`, which only returns a
value once 3D terrain rendering is active — a GPU-heavy mode not otherwise needed
for a one-off lookup, and reported to crash some hardware.

`getElevation()` resolves the `map::terrain` basemap and asks the tile server for the elevation
(`POST /tiles/basemap/:id/elevation`, `BASEMAP_TILES_URL`). The tile server fetches the tile through
its own proxy route, decodes it according to the basemap's encoding (Mapbox Terrain-RGB or
Terrarium) and reads the pixel the point falls in. It is wired into
`GET /search/reverse/:longitude/:latitude/elevation`, which falls back to the client-supplied
`elevation` param when no value comes back.

- The request carries the token of the user that asked, so the tile server applies the same access
  rules as for that user's own tile requests.
- The endpoint samples along a line, so the API sends a line from the point to a point 0.000001
  degrees away and reads the first sample (distance 0), which is the point itself. The same point
  twice finds no tile to read.
- The zoom is `min(basemap.maxzoom, 15)`. The tile server would otherwise use the basemap's maxzoom.
- Any failure (no terrain basemap, 4xx or 5xx, timeout, no data at the point) gives `null`.
- Before v14.0.0 the API decoded the tile itself (`tileBuffer()` on the basemap protocols,
  `tilebelt.ts` and `sharp`). Upstream removed the API tile code in v14.0.0, so we moved to the
  tile server instead of keeping a copy of it. The tile server skips fully transparent pixels,
  which the old code decoded as an elevation.

See [`README-SERVER-SIDE-ELEVATION.md`](README-SERVER-SIDE-ELEVATION.md) for the original problem.

### Query Mode tides
`api/stateless/lib/{tides,coast,coastline-data}.ts`, `api/stateless/routes/search.ts`,
`scripts/build-coastline.mjs`,
`api/derived-types.d.ts`, `api/test/fixtures/get_schema.json`,
`app/src/plugins/query/{Tides.vue,index.ts,QueryView.vue}`, `app/src/types.ts`
Tides is a Query panel registered by the `query` core plugin (order 250, between weather and sun).
`QueryView.vue` also wraps the longitude of the coordinates in the URL.
Query Mode shows predicted tides for the tapped point: the nearest station, the
next high and low, the current level and trend, and a chart with a table of
highs and lows. Predictions come from the Open Waters tides API
(`https://api.openwaters.io/tides`, harmonic constituents via Slackwater; for NZ
the data is LINZ, CC BY 4.0, so the station's `attribution` text is shown).
- **Server side, not browser direct.** `GET /search/reverse/:longitude/:latitude/tides`
  fetches upstream, so the CSP `connect-src` needs no new origin and the result is
  cached in-process (30 minutes, keyed by 0.01 degree coordinates, units and the
  hour-truncated window start, at most 500 entries).
- **Distance cutoff.** The upstream API always returns the nearest station, even
  2000 km away. `MAX_STATION_DISTANCE_KM` (200) in `tides.ts` turns a farther
  station into `tides: null`, which the panel shows as "No Tide Station Nearby".
  Stations between `NEAR_STATION_KM` (50, in `Tides.vue`) and 200 km are shown
  with a "Distant station" warning, because on a sparse open coast (the NZ West
  Coast has a station every 150 km or more) a far station beats no answer.
  Upstream failures are a 502, not `null`.
- **Units.** The client passes the user's `display_elevation` (`meter` or `feet`)
  as `units`; the server maps it to the upstream `meters` or `feet`. Station
  distance follows `display_distance`.
- **Window.** 12 hours before to 36 hours after now (about 290 ten-minute points).
  The 24 hour chart view is a slice of that.
- **Times** are shown in the station's IANA time zone by default, with a toggle to
  the device zone. A missing or invalid zone falls back to UTC, as in the Sun
  Phase section.
- The chart uses the existing `chart.js` dependency with a linear time axis (there
  is no date adapter) and a small inline plugin for the now line and the
  high/low labels.
- **Inland points have no Tides section.** The station distance cannot tell a point in the
  middle of an island from one far out at sea, so `coast.ts` measures the distance to the
  sea instead. A point on land more than `INLAND_KM` (10) from the coast gets
  `{ tides: null, inland: true }` without calling the tide service, and `Tides.vue` renders
  nothing. The section is also held back for 400 ms while it loads, so a quick inland
  answer does not flash a spinner. Coastal or offshore points without a station still show
  "No Tide Station Nearby".
- **Coastline data.** `coastline-data.ts` is generated by `scripts/build-coastline.mjs` from
  Natural Earth 1:10m land (public domain): the polygons that lie wholly inside the
  south-west Pacific and Australia, simplified to about 100 m (about 1 MB; the whole layer is
  10 MB). It is a TypeScript module because `tsc` does not copy a JSON file into `dist/`.
  **It fails open:** a point not inside a kept polygon (open water, harbours, Antarctica,
  Europe...) is never inland, so the tides still show. Tapping a harbour or the sea gives a
  distance of 0. The generalised coastline reads small estuaries as land, so Christchurch's
  centre measures 9.8 km from the sea, just under the threshold.
- **Same card as the weather area.** The tide card is a `TablerSlidedown` with click anywhere
  to expand and collapse, as `Weather.vue` is, instead of its own button, chevron and box.
  The slidedown keeps the expanded content in the DOM, so the chart renders whenever it has
  data rather than waiting for an expand flag.
- **Short footer.** The visible note is "Predictions only. Not for navigation." The licence
  text the service returns (it differs by source: LINZ stations carry LINZ's wording) is
  required by the data licences, so it is kept behind a "Data sources" toggle, not rewritten.

### PMTiles task

`tasks/pmtiles/**`

Elevation and profile route additions with their test suites, plus
`tasks/pmtiles/lib/auth.ts`. Note the LINZ vector style JSON files in
`LINZ_Vector_Map_Styles/` prefix every `fill-pattern`, `line-pattern` and
`icon-image` with `linz-topographic:` to match the sprite id MapLibre assigns to
non-default named sprites. `scripts/migrate-linz-style.mjs` regenerates them from the LINZ style JSON.

### Offline basemap packs (server side)
`api/stateless/routes/basemap-offline.ts`, `api/stateless/lib/pmtiles-info.ts`,
`api/common/aws/s3.ts` (`headOrNull`, `range`, `presign`), `api/common/schema.ts` (`BasemapOffline`),
`api/migrations-fork/0002_basemap_offline.sql`, `api/package.json` (`@aws-sdk/s3-request-presigner`).
Tests: `api/test/basemap-offline.srv.test.ts`, `api/test/pmtiles-info.test.ts`, `api/test/pmtiles-fixture.ts`.
Design and measurements: TAK-NZ/CloudTAK#318.

An admin can make a basemap downloadable for offline use. A **pack** is a PMTiles file in the Hosted Tilesets directory
(`public/<tileset>.pmtiles` in the assets bucket) that holds a region of the basemap's tiles. The table `basemap_offline`
(one row per basemap, removed with it) keeps the on/off switch and the list `{ tileset, label, group }`. Nothing else about a pack is
stored: size, area, zoom range, vector layers, source date and sha256 are read from the file's first bytes and its S3 user metadata
(`source-date`, `sha256`, set by `scripts/linz-vector-packs/build-packs.sh` in utils-infra) when asked for, and cached for a minute.

- `GET /api/basemap/:id/offline` is the pack list (a user sees it only while the switch is on, an admin always).
  `PUT` replaces it and is for System Administrators. It refuses a tileset that does not exist, a name that is a path, a kind of tile that
  does not fit the basemap type, and packs that do not fit together: the same tile type, zoom range, source date and vector layers
  (otherwise gaps or seams appear where two packs meet). A terrain (raster-dem) basemap can have packs too, see "Terrain packs" below.
- `GET /api/offline/tileset/:tileset` (admin) is what one hosted tileset says about itself. The admin form shows it before a tileset is added as a pack.
- `GET /api/offline/basemap` lists the basemaps the user can see that have packs, with the packs. It is what the packs screen reads.
- `GET /api/basemap/:id/offline/pack/:tileset/download` answers 302 with a presigned S3 link valid for an hour, so a 1.5 GB file never
  streams through the API. It takes the `token` query parameter, so the Android downloader can use a plain URL. A resumed download asks
  again and gets a fresh link.
- The tileset name is one path segment because the hosted tileset route (`tasks/pmtiles/routes/public.ts`) only serves one.
- Raster packs pass the validation, but nothing builds them yet.

**Admin form** (system administrators, server basemaps that are not overlays or terrain):
`app/src/plugins/basemaps/OfflinePacksSection.vue`, `OfflinePackAddDialog.vue`, `offline-hooks.ts`, `app/src/utils/offline-packs.ts`
(placed in `TypeSelectorBase.vue`, saved from `EditModal.vue`). The "Offline Packs" section of the basemap editor has the on/off switch and
the pack list. The "Add Offline Pack" dialog lists the hosted tilesets (from the tile server), reads each picked one with
`GET /api/offline/tileset/:tileset`, shows what the file says, and refuses a pack that does not fit the packs already listed. Several can be
added at once, with labels taken from the names without the words they share. The list is saved with the basemap: the editor provides a
set of save hooks (`SAVE_HOOKS`) that it runs after the basemap itself is saved, so the section keeps its own API calls. Both editors that show the basemap form (the Basemaps menu, `EditModal.vue`, and the Admin page, `AdminOverlaysEdit.vue`) call `provideSaveHooks()` and take
the hooks when Save is pressed, because the spinner that replaces the form while saving unmounts the section and removes its hook from the set. The section
logs an error when no editor provides the hooks. The Add dialog keeps each file read when several tilesets are picked in quick succession. The server
repeats every check, so the form is only the early warning.

**Client core (Android and iOS)**: `app/src/stores/modules/offline-packs.ts`, `basemap-packs.ts`, `app/src/utils/offline-pack-files.ts`,
`app/src/utils/sha256.ts`, `app/src/database.ts` (table `offline_pack`, db version 10), `app/src/stores/modules/tilejson.ts` (the hook),
`app/src/stores/map.ts` (`initOfflinePacks`), `app/src/stores/modules/offline-tiles.ts` (skips downloader ids that start with `pack-`).
Tests: the `*.spec.ts` next to them and `app/src/test/pmtiles-fixture.ts` (a small valid PMTiles archive).
- Packs are offered on Android and iOS (`supportsOfflinePacks()`). **iOS has not been run on a device.** It is enabled from reading the plugin and
  Capacitor sources: `Filesystem.readFile` takes an offset and length on iOS; Capacitor's iOS file handler (`WebViewAssetHandler.swift`) answers a
  Range request with a 206 and only that range, but a plain GET loads the whole file into memory, so a pack is hashed in 4 MiB ranges
  (`sha256Ranged`) instead of one stream (`hashPackFile`); the downloader (`@capgo/capacitor-downloader` 9) resolves a relative destination in Documents, honours
  `network: "wifi-only"` with a separate background session that allows no cellular access, and keeps going with the app closed. The packs folder
  `Documents/OfflinePacks` is excluded from backups in `AppDelegate.swift`, like `Overlays`.
- `installOfflinePack` copies the pack's `bounds` and `layers` into plain arrays (the pack arrives as Vue state and IndexedDB cannot store a proxy; a failure to record
  the pack shows on its row). It hands the file to `CapacitorDownloader` with the login token in the URL (a signed storage link refuses an
  Authorization header as well) and `wifi-only` or `cellular`. The `offline_pack` row is the only record: `pending`, then `complete`.
- **Downloads survive sleep and restarts (`stores/modules/offline-packs.ts`).** The system keeps downloading when the app closes or the phone sleeps, but the
  Android plugin keeps its downloads in memory only, so after a restart `checkStatus` says "Download not found" for a download that is still running.
  That is never taken as a failure and nothing is deleted for it. What is true is told by the file: it has its full size and has not changed for 20 s
  (a file the system reserved at its full size is not a finished one). A download with no sign of movement for 3 min says it may have stopped and
  offers Cancel; only the person cancels, or a day passes. `reconcileOfflinePacks` (start, resume, and every 2 s while something is pending) looks at every pending row.
- **Every attempt has its own file and downloader id** (`pack-<id>.<token>.pmtiles`, `pack-<id>~<token>`, kept on the row). A retry can therefore never write into a file
  that a lost download is still filling, which is what produced "does not match its checksum" after "interrupted". Rows from before have no `file` and use
  `<id>.pmtiles`. Files in the packs folder that no row names, and are older than 10 min, are deleted at start.
- **A sign-out deletes the packs.** `clearOfflinePacks()` stops the downloads and deletes every file in the packs folder; `destroySession()` calls it
  next to upstream's `clearOfflineTiles()`. A download the Android plugin has forgotten after a restart cannot be stopped from here.
- **Checking a finished file.** Size, then the PMTiles header (`utils/pmtiles-structure.ts`: magic, version, tile type and zoom range as the catalog said, sections inside the file), then the sha256,
  in a worker (`workers/sha256.ts`; the page does it when the worker cannot start, dies or cannot read the file). A file that cannot be read at all is kept, tried again up to three times a minute apart, and then left with a note to cancel: it is never deleted for that. When the system said the download was done and the file still fails, it is deleted and downloaded once more
  into a new file; a second failure stops with the reason. When the system never said so, a mismatch may mean the file is unfinished: it is checked again after a minute, up to three times, and nothing is deleted.
  Cancelling during a check is respected: the result of a check is ignored if the pack is no longer the one recorded.
- Progress on the page changes at most four times a second, and the check of a file no longer writes it once per chunk, which made the screen too busy to take a tap.
  The row shows the speed and, from it, the time left.
- A pack is read with `Filesystem.readFile({ offset, length })`, not through the WebView file URL: Capacitor's Android file server
  answers a Range request with the rest of the file (ionic-team/capacitor#8418). On Android a pack is hashed by one plain GET of the whole file.
- A basemap with packs on the device gets its tile URL replaced by `cloudtak-basemap://<id>/{z}/{x}/{y}` in the `cloudtak-tilejson`
  protocol. Per tile, the packs that cover it are asked, the newest source date first. A tile no pack holds goes to the basemap's own URL,
  except inside a pack's area while offline, where it is empty at once. Offline, `maxzoom` is lowered to the packs' so MapLibre overzooms,
  and a basemap whose TileJSON cannot be fetched is described from its packs.

**Offline Maps screen (Android and iOS)**: `app/src/plugins/basemaps/MenuOfflinePacks.vue`, `OfflinePackRow.vue`, `offline-screen.ts`
(route `/menu/basemaps/offline` in `plugins/basemaps/index.ts`), `MenuBasemaps.vue` (cloud button in the header, shown on a device that keeps
packs when some basemap offers them), `components/CloudTAK/util/StandardItemBasemap.vue` (`offline` prop: the "Offline" badge under the
name), `utils/offline-packs.ts` (`readCatalog`, `packBytes`), `stores/map.ts` (`watchOfflinePacks`), `stores/modules/tilejson.ts` (`refreshPackSources`).
- The screen reads `GET /api/offline/basemap`. Without a connection to the server it shows the packs on the device (`catalogFromDevice`), so they can still be deleted.
- The Basemap dropdown is sorted by name (`sortByName`: numbers read as numbers, capitals alike), whatever order the server or the device list gives.
- Packs by group (Islands, Regions). A pack that is not on the device and lies entirely within one that is folds into a "Covered by <pack> (n)" row at the end of its group.
- The "Download on Wi-Fi only" switch is kept per device (`cloudtak-offline-packs-wifi-only`, on by default) and goes to the downloader as `wifi-only`;
  a download that cannot start yet shows "Waiting for Wi-Fi". The time left comes from the progress since this screen first saw the download.
- On a slow link (`ultraConstrained` or a satellite connection, assumed 250 kbit/s; otherwise `navigator.connection.downlink` below 2 Mbit/s) every row shows
  how long it would take, and a notice says to download the small regions first.
- The map reloads the basemap's TileJSON (`source.setUrl`) when a pack is added or removed and when the device goes online or offline, so a new pack
  takes effect without restarting the app.
- There is no free-space figure: Capacitor has no API for it.

**Pack updates (Android and iOS)**: `utils/offline-pack-files.ts` (`packSlots`), `stores/modules/offline-packs.ts` (`installOfflinePack`, `finish`),
`utils/offline-packs.ts` (`isNewer`), `OfflinePackRow.vue`, `MenuOfflinePacks.vue`.
- The admin's packs are rebuilt each month with a new `source-date`. When the catalog's date for a pack is later than the one on the device, the row says
  "Update from <month> available" and shows an update button.
- A pack has two places on the device: `pack-t-<tileset>` and `pack-u-<tileset>`. An update downloads to the one the pack in use is not in. The pack in use
  stays, and is read, until the new file has the right size and sha256; then the old file and its record are deleted. A failed or cancelled update leaves the old pack as it was.
- While both are on the device the newer source date is asked first (`basemap-packs.ts`), so the switch has no gap.
**Packs shared between basemaps**: `utils/offline-pack-files.ts` (`packId`, `packSlots`, `packBasemaps`), `stores/modules/offline-packs.ts` (`installOfflinePack`, `syncPackBasemaps`),
`stores/modules/basemap-packs.ts`, `MenuOfflinePacks.vue`, `MenuBasemaps.vue`.
- A pack belongs to a tileset, not to a basemap: its id is `pack-t-<tileset>` (`pack-u-<tileset>` for an update). The `t-` and `u-` keep ids apart: a tileset name may contain dots and start with digits, so a plain `pack-<tileset>` or `<id>.update` could equal another pack's id, and an id from before sharing always has a basemap number straight after `pack-`. Two basemaps that list the same tileset (two styles on one source) share the file, which is downloaded
  and stored once. The row's `basemaps` lists every basemap it serves and `basemap` is the one it was downloaded through, which its download address names.
- `installOfflinePack` finds an installed pack by tileset, so a second basemap's download button finds the pack already there. The screen reads the catalog and calls
  `syncPackBasemaps`, which sets `basemaps` from it: a tileset an admin attaches to another basemap later serves that basemap with no new download, and one taken off a basemap stops serving it.
  When the basemap the pack was downloaded through no longer lists it, `basemap` moves to one that does, because a retry or update is asked of the server through it.
- There is no migration. A row saved before this (`pack-<basemap>-<tileset>`, no `basemaps`) keeps working for the basemap it was downloaded for, and is replaced under the new id,
  with its old file and row deleted, when the pack is next updated. Until then the screen shows it as installed and Delete removes it.
- The `basemap_name` of a shared pack is that of the basemap it was downloaded through. It is only used to describe the pack when the basemap's own TileJSON cannot be fetched.
- Offline sprites need no change: sprite sheets from other hosts are already kept in the local database (`sprite-cache.ts`) and the built-in sheet has its own cache.

**Terrain packs (Android and iOS)**: `api/stateless/routes/basemap-offline.ts`, `app/src/plugins/basemaps/TypeSelectorBase.vue`, `app/src/stores/modules/basemap-packs.ts`, `app/src/stores/modules/tilejson.ts` (`refreshPackSources`), `app/src/utils/basemap-config.ts` (`terrainBasemapOfTileJSONId`).
- The elevation behind hillshade (`__terrain__` layers) and 3D terrain is a `raster-dem` basemap. It can have offline packs like any other basemap: the admin form shows the Offline Packs section for it,
  and the Offline Maps screen lists it by name with the other basemaps. The pack is `linz-elevation-nz.pmtiles`, one file for the whole of NZ at zoom 0 to 12 (about 690 MB), built by utils-infra `offline-maps/build-elevation.sh`.
- The tile source needed no new path: both the elevation overlay and the bare terrain sources (`addTerrainSource`) read their tiles through the `cloudtak-tilejson` protocol on a `/api/basemap/<id>/tiles` entry, which already swaps in the packs.
  What changed is around it. The server accepts `png` and `webp` packs for a terrain basemap, not `jpeg` or `avif` (a lossy format changes the heights), and only for the `mapbox` encoding.
  `refreshPackSources` also asks the bare terrain sources again when a pack is added or removed, since they are not profile overlays (their entry ids are `terrainTileJSONId(basemap)`).
- A tile no pack holds, inside the pack area while offline or with Offline maps only on, is a flat 256 x 256 Terrain-RGB tile of height 0 (the same as LINZ's own tile for the sea and for places without data),
  not the transparent pixel that raster packs get: a transparent pixel would read as -10 km. The row records the type of the basemap it was downloaded for (`basemap_type`) so the lookup knows.
- There is no elevation for the Chatham Islands in the LINZ data, so they stay flat. The elevation readout of a point (`/api/search/reverse/.../elevation`) still asks the server and does not work offline.
**Offline maps only (Android and iOS)**: `app/src/stores/modules/offline-only.ts`, `basemap-packs.ts`, `tilejson.ts`, `app/src/stores/map.ts` (`watchOfflinePacks`),
`app/src/plugins/basemaps/MenuOfflinePacks.vue` (the control), `app/src/components/CloudTAK/OfflineOnlyChip.vue` and `Map.vue` (the chip).
- A per-device setting kept in `localStorage` (`cloudtak-offline-maps-only`): **Off** (default), **On mobile data**, **Always**. It only affects a basemap that has packs on the device.
- On mobile data follows the link (`@capawesome/capacitor-network`): mobile data, satellite, or a link the system calls metered (`expensive`) or ultra-constrained turns it on; Wi-Fi turns it off.
  A link that cannot be told is not taken for metered.
- While it is active: a tile no pack holds is answered empty and the network is not asked, even online; the basemap's own TileJSON is not fetched (the cached copy, or one built from the packs, is used);
  `maxzoom` is lowered to the packs' so the map overzooms. It covers the basemap only: terrain and hillshade, other overlays, sprites, and the TAK traffic still use data.
- When it turns on or off, by choice or with the link, `watchOfflinePacks` asks the basemap sources for their TileJSON again (`refreshPackSources`).
- The Offline Maps screen has the control (greyed out until a pack is on the device) with an "Active now" badge. While active, and the basemap on the map has packs, a small
  "Offline maps only" chip sits under the top bar and opens that screen.
- `watchOfflinePacks` checks `_map`, not the `map` getter: the getter throws until the map exists, so the check before it never guarded anything and a link or pack change before the map was ready threw.
- Mockups: `docs/mockups/issue-318/offline-only/` on the `docs/issue-318-mockups` branch.

### Basemap tile proxy: upstream User-Agent, Referer and errors

`tasks/pmtiles/routes/basemap.ts`, `tasks/pmtiles/lib/basemap.ts`,
`tasks/pmtiles/lib/basemap/protocol.ts`

Some tile servers answer a browser User-Agent with no Referer with a 403
(`tiles.openrailwaymap.org` does). The proxy used to forward the end user's
User-Agent and relay that 403, which looked like a CloudTAK auth failure.

- The upstream request carries `User-Agent: CloudTAK (+<API_URL>)` and
  `Referer: <API_URL>/` instead of the client's User-Agent. The API appends its
  package version to the User-Agent. The tile server does not, as its own
  `package.json` is `0.0.0`.
- An upstream status of 400 or above, other than 404, becomes a 502 naming the
  upstream host. The upstream body is never relayed.

**The API copy is gone (v14.0.0 sync).** Upstream removed the `/api/basemap/:id/tiles` and
`/api/basemap/:id/tiles/:z/:x/:y` routes and the tile code of the protocols, and we dropped our
copy of it as well (`zxy.ts`, `hosted.ts` and `interface-basemap.ts` are upstream's again). Only
the tile server proxies tiles now, so the fix lives there: the headers come from
`Basemap.upstreamHeaders()` and the 502 mapping from `BasemapProtocol.pipe()`. Check both after a
sync, as upstream has not fixed the bug itself. The LINZ sprite routes in
`api/stateless/routes/basemap.ts` are ours and stay.

Tests: `tasks/pmtiles/test/basemap-proxy.test.ts` and the two header and 502 cases in
`tasks/pmtiles/test/basemap-tiles.srv.test.ts`.

---

## Icons, sprites and styling

`api/stateless/routes/icons.ts`, `api/stateless/lib/logos.ts`,
`api/common/style.ts`, `app/src/stores/modules/icons.ts`,
`app/public/logos/**`

- An iconset with no spritesheet data returns an empty sprite rather than a 400.
- The sprite-key regex handles icon filenames containing dots.
- `GET /api/icon` sends `ETag` and `Cache-Control: private, no-cache` when
  filtered to a single iconset, so browsers revalidate and get a 304 instead of
  re-downloading up to 10 MB of base64 icon data after an IndexedDB clear.
  Unfiltered requests get `no-store`. It was `public, max-age=3600` before: the
  URL does not change when an iconset is re-imported or edited, so the browser
  kept serving the old icon list for up to an hour (a hard refresh was needed),
  and `public` allowed shared caches to store a per-user response.
- Large raster icons are scaled to 32px max via canvas, so an oversized icon
  cannot fill the screen.
- 113 logo and app-icon assets are TAK.NZ branding.

See [`README-EMPTY-ICONSET-FIX.md`](README-EMPTY-ICONSET-FIX.md) and
[`README-SPRITE-ICON-DOTS.md`](README-SPRITE-ICON-DOTS.md).

### Direction of travel in 3D (course arrow)
`app/src/utils/styles.ts` (`-course-flat`, `iconRotation()`, `courseFilter()`), `app/src/utils/course-arrow.ts`,
`app/src/stores/modules/icons.ts` (`course-flat` image), `updateIconRotation()` in `app/src/stores/map.ts`
- A unit icon stands upright facing the camera, so rotating it by its course, or drawing the screen-aligned
  arrow beside it, shows the wrong direction on a pitched map. While the `3d` global state is on, the icons
  are not rotated, the screen-aligned `-course` arrow is hidden and a map-aligned `-course-flat` arrow lies
  on the map plane beside every unit with a course (`icon-rotation-alignment` and `icon-pitch-alignment`
  `map`), below its icon. Elevated units get it at the symbol height through `withElevation()`.
- The `-course` arrow is also map-aligned, so it follows the map rotation. The unit icons are not: a
  map-aligned icon turns with the map and ends up sideways. The cost is that with "Rotate Icons with Course"
  on, a rotated icon is turned by its course relative to the screen, not the map. Fixing that needs separate
  layers for icons that turn with the map and icons that stay upright, and a rule for when a course means
  movement (a track element does not).
- The arrow image is drawn on demand by the missing style image resolver, so there is no sprite change.
- Sent upstream as dfpc-coe/CloudTAK#2188 (issues #2186 and #2187). Drop this entry when it is merged.
### ATAK icon set

`app/src/stores/modules/menu.ts`,
`app/src/components/CloudTAK/DrawTools.vue`,
`app/src/components/CloudTAK/util/DrawOverlay.vue`,
`app/src/components/CloudTAK/Inputs/{RangeInput,RangeRingsInput,GeoJSONInput}.vue`

ATAK-CIV icons for the navigation menu (16 of 18) and drawing tools (12 of 13),
supplied by two TAK-NZ-only modules under `app/src/base/` that upstream will
never create, so they cannot conflict. Each consuming file changes in exactly two
places — one import and one `.map()` — leaving upstream's arrays byte-identical.
Since upstream v14.5 the menu entries are registered by the plugins in
`app/src/plugins/*/index.ts`, so the nav icons are swapped in `MenuManager.addMenuItem()`
(`stores/modules/menu.ts`) by menu key instead of in an array.
Selection and provenance are in `branding/atak-icons/`; attribution is in
`NOTICE` at the repo root.

`DrawOverlay.vue` binds the ATAK icons to upstream's Tabler import names so its
template stays byte-identical. The sector icon's mask id is made unique per
component instance, because the palette and this pane can both render it at once.

---

## Overlays and profile

`api/common/control/profile-overlay.ts`, `api/stateless/routes/profile-overlays.ts`,
`api/stateless/routes/profile.ts`, `api/stateless/lib/control/profile.ts`,
`app/src/components/CloudTAK/Menu/MenuOverlays.vue`

Upstream (v13.102) moved overlay rules into `ProfileOverlayControl`. A duplicate
overlay POST now patches the existing overlay in place; TAK-NZ additionally
**unhides** it unless the caller passes `visible` (`upsert()`, non-mission
overlays), and `delete()` also deletes the overlay's associated iconset.
Pinned-overlay stacking (Map Features on top, basemap on bottom) is now upstream's
own (`OverlayManager.compareStack` / `isPinned` / `loadedAnchorOverlayFrom`); the
TAK-NZ `byPosInternalLast`, `OverlayCard` component split and touch long-press
handler were dropped in its favour. What `MenuOverlays.vue` still carries: the
auto-provisioned hidden `raster-dem` terrain overlay is not listed as a card.

**Stale styles after a type change.** Upstream v13.113 removed the client
`Overlay.replace()`, which used to reset an overlay's styles when a basemap went from
vector to raster. A raster overlay that kept vector style layers rendered blank
(`layer "..." requires a vector source`), and the hillshade layer, whose source is the
shared `__terrain__`, still drew on every map. Two TAK-NZ guards:
`ProfileOverlayControl.staleStyles()` (used by `patch()` and `upsert()`) clears the
stored styles when `type` changes and the request carries none, and
`Overlay.init()` falls back to the default raster style when a raster overlay holds
any layer other than `raster` or `background`. Keep both through syncs.

**Stacking over layers CloudTAK does not manage.** Upstream's
`OverlayManager.applyOrder()` repacked every overlay's layers directly below Map
Features, which carried a re-added basemap over plugin layers such as the weather
radar (kept directly below Map Features by the plugin's `markerAnchor()`). TAK-NZ
`applyOrder()` moves only overlays that are out of order, and a basemap goes to the
bottom of the map via `Overlay.moveToBottom()`. A newly added ordinary overlay still
lands directly under Map Features, above the radar. `overlay-order.spec.ts` covers
this; on a sync, re-check that file's `applyOrder` tests first.

See [`README-IDEMPOTENT-OVERLAY.md`](README-IDEMPOTENT-OVERLAY.md).

---

## Channels folder tree

`app/src/components/CloudTAK/Menu/MenuChannels.vue`,
`app/src/components/CloudTAK/util/{ChannelTreeItem,StandardItemChannel}.vue`,
`app/src/utils/channel-tree.ts`, `app/src/workers/atlas-profile.ts`,
`api/common/channel-folder-separator.ts`, `api/common/config.ts`,
`api/stateless/routes/config.ts`, `api/test/fixtures/get_schema.json`

TAK-NZ channel names encode a hierarchy with `" - "` (`BCH - Alerts - MetService`),
and a name can be both a channel and a folder (`Teams - AWS` and
`Teams - AWS - Test`). Upstream's Channels panel is a flat list, so the panel
builds a tree instead. The same approach drives the TAKTeamManager dashboard.

- `channel-tree.ts` splits names on a separator that defaults to `" - "`. One node per path can carry a channel and children, which is how
  `Teams - AWS` stays a single row. Names with an empty segment stay flat at the
  root, and a second name that trims to an existing path is kept as a flat
  channel, so no channel is dropped.
- `MenuChannels.vue` keeps the full channel name for all state changes and uses
  the last segment only as the label. Filters match the full name and open every
  folder while a filter is active.
- `setChannels(names, active)` is new in `atlas-profile.ts`. A folder toggle sends
  one channel-list update instead of one PUT per channel; `setChannel` now calls it.
- `StandardItemChannel.vue` gained an optional `label` prop.
- **Configurable separator.** `CHANNEL_FOLDER_SEPARATOR` (the same variable TAK Team
  Manager reads) comes from the S3 `cloudtak-config.env`. `Config` resolves it once at
  start (`channelFolderSeparator`, read from the environment like
  `tileOriginHostnames`, so `ConfigInit` stays untouched) and `GET /api/config/channels`
  returns `{ separator }` to any signed-in user. `MenuChannels.vue` falls back to
  `" - "` if the request fails. `channel-folder-separator.ts` strips one matched pair of
  quotes, because ECS passes the quotes of `KEY="value"` through, and falls back to the
  default for an empty or whitespace-only value.
- **Types and schema fixture.** The new route is in `api/derived-types.d.ts` and in
  `api/test/fixtures/get_schema.json`. The derived-types entry was first written by hand;
  the file was then regenerated from `map.test.tak.nz` and the entry came out identical.

Other channel pickers (`GroupSelect`, `GroupSelectDropdown`,
`PropertyCoreEntityChannels`, `Subscriptions`) are still flat lists.

---

## Chat

`api/common/chat/tak.ts`

Upstream v14.1.0 replaced the chat implementation: Chatrooms are stored by
CloudTAK and shared by their members, sent over `POST /api/chatroom/:chatroom/message`
and received as `chatroom:message` events. The sync to v14.1.0 took that code as it is,
and most of what this section used to carry is no longer needed:

- The `from.uid` in the WebSocket echo, the merge-instead-of-replace `refresh()`, the local
  delete after `deleteChats()`, the `chatroom.updated` timestamp, the `/new` route showing an
  empty chat and the `skipNextRefresh` race were all fixes to code that upstream removed.
  The new code stores messages by id and only moves a delivery status forward.
- The debug `console.log` of Data Sync chat payloads is gone upstream.
- The worker no longer calls `Chatroom.load()`. `Chatroom.from()` still fetches a Chatroom it
  does not know yet, which works because `std.ts` reads the token from `db.config` in a worker.

**Still carried: the callsign dest on a direct chat.** `directChat()` in
`api/common/chat/tak.ts` adds `chat.addDest({ callsign })` next to the UID dest that
`DirectChat` sets. TAK Server plugins such as tak-gpt route by callsign, searching the whole
`xmlDetail` string for `dest callsign="..."`, and `<marti>` is passed through into `xmlDetail`
unmodified (checked against TAK Server's `StreamingProtoBufHelper.cot2protoBuf()`).

The UID dest must stay: it is what TAK Server's explicit brokering delivers a directed chat by
and client UIDs are unique. Callsigns are user-editable and not unique (every new CloudTAK
profile defaults to "CloudTAK User"), and TAK Server resolves them through one global
callsign to subscription map, so a callsign-only dest can misroute a message to another user.
No callsign dest is added when the callsign is only the UID. Test: `api/test/chat-tak.test.ts`.

The earlier fixes are described in [`README-CHAT-FUNCTIONALITY.md`](README-CHAT-FUNCTIONALITY.md),
[`README-CHAT-ECHO-SENDER-UID.md`](README-CHAT-ECHO-SENDER-UID.md) and
[`README-CHAT-DELETE-LOCAL-SYNC.md`](README-CHAT-DELETE-LOCAL-SYNC.md), kept as a record.

---

## WebSocket lifecycle and the login race

`app/src/workers/atlas-connection.ts`, `app/src/workers/atlas.ts`,
`app/src/workers/atlas-database.ts`, `app/src/workers/atlas-profile.ts`,
`app/src/stores/map.ts`, `app/src/components/Login.vue`,
`app/src/components/CloudTAK/Map.vue`

Exponential-backoff reconnect, capped at 5 attempts over 1s → 10s, with
auth-failure detection.

**The mount/unmount guards in `mapStore` are not defensive padding.** `Login.vue`
used to signal completion with `emit('login')`, which `App.vue` routed to the
async `appStore.refreshLogin()` while discarding its promise, then navigated
immediately. `refreshLogin()` sets `appStore.loading = true` synchronously, and
`App.vue` gates `<router-view>` on that flag — so any interleaving where the route
reached `/` while it was still set tore down the just-mounted `Map.vue` and
remounted it a tick later, running `mapStore.destroy()` and `mapStore.init()`
concurrently against the same singleton.

That overlap is unrecoverable: `startWorker()` early-returns while `_rawWorker` is
still set, so the new `init()` binds to a worker the teardown is about to
`terminate()`, and Comlink RPCs against a terminated worker never settle. The
result was a permanent loading spinner with no timeout anywhere in the chain.

The fix has three parts, all of which need to stay together:

1. `Login.vue` (`navigateAfterLogin()`) and `LoginBox.vue` (`settleSession()`, for the SSO paths that route by themselves) await `appStore.refreshLogin()` before
   navigating, and bails out if the session did not verify. Auth state settles
   while still on `/login`, where App.vue's gate is exempt, so `Map.vue` mounts
   exactly once.
2. `mapStore` gains **module-level** `destroyPromise` and `lifecycle` handles —
   deliberately not state-resident, since `$reset()` would roll them back.
   `destroy()` coalesces concurrent teardowns and bumps the counter; `init()`
   waits for any in-flight teardown, then re-checks at each await whether it has
   been superseded, returning `false` and disposing any orphaned MapLibre
   instance. The graceful worker-shutdown RPC is bounded at 2s before
   `terminate()`, because `init()` waits on it.
3. `Map.vue` honours `init()`'s boolean return and stops wiring up a superseded
   mount.
4. **The Atlas worker handles are not Pinia state either.** The Comlink remote
   (`atlasWorker`, a plain module-level variable since upstream v14.5 fixed the same bug, with the
   reactive `workerStarted` state flag), the raw `Worker` and the ready
   promise live outside the store; `workerStarted` is the reactive check components
   use. A Comlink proxy answers every property read — including Vue's internal
   `__v_raw` — with another proxy, so when `$reset()` wrote `undefined` over a
   state-resident remote, the reactive `set` trap's `toRaw(oldValue)` recursed
   until `RangeError: Maximum call stack size exceeded`. That aborted the reset
   half way (leaving a closed `BroadcastChannel` and stale flags) and, because
   `Map.vue`'s teardown calls did not catch it, surfaced as the "Website Error"
   dialog on `/login` after a rejected session. `Map.vue` now catches teardown
   failures in both `onBeforeUnmount` and the boot-retry loop, so a failed
   teardown can never replace the original boot error. Regression test:
   `app/src/test/map-store-destroy.spec.ts`. Upstream fixed it the same way
   in v14.5+ (worker kept out of state), so the fork now carries upstream's version
   ([dfpc-coe/CloudTAK#2014](https://github.com/dfpc-coe/CloudTAK/issues/2014)).

**Full sync after a gap** (`app/src/workers/sync-policy.ts`, TAK-NZ/CloudTAK#273). Upstream starts a full sync
of ten data types every time the socket reopens and every time the app returns to the foreground. On a link that
keeps dropping (satellite, a weak cell edge) that repeats the same downloads and competes with the position
traffic. `atlas-connection.ts` (reopen) and `atlas.ts` (resume) now call `syncAfterGap()` instead of
`sync.fullSync()`:
- A **full sync** runs only when the last *successful* one (no entry in `lastErrors`) is at least 10 minutes old
  or there never was one, and none was started in the last 2 minutes. A sync that finished with errors does not
  count as a success, so it does not hold the next one back, only the 2-minute throttle does.
- Otherwise a **light sync** runs: the channel list and the chat room list. Both change on the server, are
  announced only over the WebSocket and are not replayed to a client that was away, and together they are a few
  KB. The feature outbox push and the Data Sync refresh still run, because the sync trigger fired when the socket
  opens does them (`AtlasSync.onTrigger`).
- Not decided here: the first full sync after the app starts (`AtlasSync.start()` always runs it), and
  `resumeSharing()` (it sets `hasConnected`, so it follows the same rule, measured from the last successful sync).
- What can now be up to 10 minutes stale after a reconnect: the overlay list, saved features changed from another
  session, contacts, iconsets, mission templates, profile, server status. Each is also delivered by `sync` events
  while connected.
- `atlas-sync.ts` is untouched by this policy (it reads `lastSync` and `lastErrors`); the Data Sync refresh below changes it.
- Measured with four forced reconnects on an emulated 250/100 kbps link: 5 full syncs on `main` (850 KB, 55
  requests) against 1 full and 4 light syncs here (246 KB, 27 requests), with the same 5 socket opens and the same
  position messages. A Data Sync refresh is still done on every reconnect and is not measured: it re-downloads each
  subscribed mission (details, role, features, layers, log, changes), so it is the next thing to look at.

**Data Sync refresh asks first** (`app/src/workers/mission-refresh.ts`, TAK-NZ/CloudTAK#365). The sync trigger
that fires every time the socket opens refreshes each subscribed Data Sync (`AtlasSync.runMissionSync`). Upstream
downloads all of it each time: six requests, about 1.6 KB per feature (159 KB for a Data Sync of 82 point features,
21 KB gzipped). `runMissionSync` now calls `refreshSubscribedMission()`, which is the only change in
`atlas-sync.ts` (two lines and an import):
- Pending local edits are pushed first, as before.
- If this Data Sync was fully refreshed less than 6 hours ago, and was last checked less than 7 days ago, it asks
  `GET /api/marti/missions/{guid}/changes?secago=<gap + 60 s>&squashed=true`. That answer is about 100 bytes when
  nothing changed. The feed lists feature additions, edits and removals, not only files.
- If the list is empty, only the role is refreshed (a few bytes, because role changes are announced only over the
  WebSocket) and the download is skipped.
- Otherwise, and whenever the question fails or has never been asked, the full refresh runs as before, and
  `Mission_Change_Feature` repaints the overlay as before. `adoptMissionFeatures()` always runs.
- The two timestamps are kept in the `cache` table (`datasync-checked:<guid>`, `datasync-full:<guid>`), so a
  sign-out, which deletes the database, also resets them.
- What can now be up to 6 hours stale: Data Sync metadata that the changes feed does not report (description,
  keywords, groups). Everything the feed reports is picked up at the next reconnect.
- Measured on the emulated link with a Data Sync of 82 features and four forced reconnects: 24 requests and 81 KB
  of Data Sync responses on `main`, 12 requests and 21 KB here (one full refresh, three probes). When the feed
  lists a change, each probe is followed by the full refresh, as before.
See [`README-WEBSOCKET-RECONNECTION.md`](README-WEBSOCKET-RECONNECTION.md) and
[`README-OIDC-WEBSOCKET-FIXES.md`](README-OIDC-WEBSOCKET-FIXES.md).

---

## Self-location rendering

`app/src/base/cot.ts`, `app/src/workers/atlas-profile.ts`

`COT.styleProperties()` applied group-based `marker-color` / `icon-opacity` to
every Point feature carrying a `group`, including the user's own self-location.
Because `marker-opacity` was never set alongside it, node-cot's `from_geojson()`
defaulted alpha to ~50% — emitting a semi-transparent `<color argb>` that native
ATAK and WinTAK never send for team members, and the suspected cause of team
markers rendering faded or invisible on ATAK 5.7.

`isSelf` is its own **top-level** branch, not an `else if`. An earlier attempt
excluded self only from the first branch, so self with no pre-existing icon fell
through to the generic fallback, got `properties.icon` set, and rendered a second
icon on top of the GeolocateControl puck. The branch also explicitly `delete`s
`marker-color`, `marker-opacity`, `icon-opacity` and `icon` on both the fresh
properties and the long-lived `COT#_properties`, because `Object.assign` never
clears keys a payload omits — so stale values self-heal on the next update.

`COT.selfUid` is set in `AtlasProfile.uid()` rather than relying solely on
`AtlasDatabase.init()`, closing a race where the first self-location update could
fire before it was populated.

---

## One location broadcaster per user

`api/stateful/lib/location-arbiter.ts`, `api/stateful/lib/hub/local.ts`,
`api/stateful/lib/connection-web.ts`, `api/stateful/lib/connection-pool.ts`,
`api/stateless/routes/profile-location.ts`, `app/src/workers/atlas-profile.ts`,
`app/src/workers/atlas-connection.ts`, `app/src/stores/sharing.ts`,
`app/src/components/CloudTAK/GPSPanel/`

Every session of a user (browser, iOS app, Android app) builds the same self uid,
`ANDROID-CloudTAK-<username>`, and each one sent a position every 5 seconds. With
two sessions the marker jumped between them. A session with no GPS and no manual
location also sent 0,0, which is what usually fought a phone's real fix.

**This is now upstream's design (v14.4.0, dfpc-coe/CloudTAK#2073), which grew out of ours.** The
arbiter, its tests, the wiring in `hub/local.ts`, `connection-web.ts`, `connection-pool.ts` and
`server/hub.ts`, the `selfLocation` field of `submitCots` and the follow camera are upstream's and
are taken as they come. What stays ours is listed under "Kept on top of upstream" below.
The earlier design is in [README-MULTI-SESSION-HANDOVER.md](README-MULTI-SESSION-HANDOVER.md).

In short: one uid and one TAK Server connection are kept (chat, missions and packages
all key on that uid), and the server picks one session as the broadcaster. A fix from
any other session is not written as the user: `toSecondary()` turns it into a plain marker of
its own, named `Callsign (device)`. Sessions are identified by the JWT
`s` claim, which both the WebSocket and the native location POST carry.

Where the check lives matters. The native plugin POSTs `/api/profile/location` itself
because iOS suspends the WebView, so that route bypasses the WebSocket handler. Both
paths therefore call the same `LocationArbiter` in the stateful hub (`submitCots`
takes an optional `selfLocation`, so the other callers of `submitCots` are untouched).
The arbiter is in memory because the stateful service is fixed at one task.

It fails open: no session, a sole session and a restart all forward. There is no mode
switch any more: the `CLOUDTAK_Location_Arbitration` variable and the CDK
`cloudtak.locationArbitration` option were removed in the v14.4.0 sync, as upstream always
enforces and both `dev-test` and `prod` already did.
Client side, a session on standby keeps reporting a position (the server needs fresh
fixes to promote it when the broadcaster goes quiet) but does not write it into its own
self marker, which comes from the server's relay. A session with neither GPS nor a manual
location sends 0,0, because TAK Server needs an SA to register the connection. The server
drops that 0,0 while another session holds a fresh position. Status changes reach the clients
at once (`ConnectionPool.sendStatus()`), and Take over sends a fix right away.
Native Pause is unchanged and separate: Standby keeps the connection, push registration,
wake lock and location watch, and is never persisted.

**Kept on top of upstream** (what a sync has to preserve):
- The Paused state: `stores/sharing.ts`, `utils/broadcast-chip.ts`, `BroadcastChip.vue` (Paused and
  Standby in one banner, Resume claims the role, a spinner while a Take over is pending) and the
  `Broadcast_State` message body `{ active, by }`, which feeds the sharing store. Upstream's chip
  reads `mapStore.standbyFor` instead, so take ours on conflict.
- `pendingClaim` in `atlas-connection.ts`: a claim made while the socket is closed is sent once it
  opens. Upstream drops it.
- `utils/connection-state.ts` and `ServerStatus.vue` with the `paused` state. Upstream's version has
  three states and no Pause.
- The session label for the app is "TAK.NZ app" (`utils/session-label.ts`), upstream says "CloudTAK app".
- **The map stays north up when the follow is armed.** Upstream's `armSelfFollow()` (`stores/map.ts`) also turns compass
  orientation on, and it runs at launch, on resume and on every tap of the locator button, so the map spins with the
  phone. Upstream v14.10 dropped that behaviour itself, so the fork's `SELF_FOLLOW_ROTATES_MAP` guard is gone.
  Compass rotation still works when the user presses the compass button. `stores/map-self-follow.spec.ts` covers it.
  If upstream brings auto-orientation back, add a guard again.

The Android foreground-service notification text is fixed when the watch starts, so it
no longer claims the team can see you.


**Room for the banner above the GPS panel.** The Paused / Shared from another device banner
(`BroadcastChip.vue`) is absolutely positioned 6px above the GPS panel, so it takes no layout room.
Windows anchored from `--map-gps-panel-size` used to be covered by it: the Selected Features window
lost its buttons behind it, and on phones the plugin pane (`PluginPane.vue`) sat on top of both.

- `Map.vue` sets `--map-gps-chip-size` (42px = the 36px banner plus a 6px gap) on `.map-shell` while the
  banner is shown, and `--map-plugin-pane-size` (58px = 50px plus 8px, only on screens 600px or
  narrower, where the pane is above the GPS panel) while the plugin pane is shown. Both are 0
  otherwise.
- `GPSPanel.vue` and `PluginPane.vue` report whether they are shown (`chip-shown`, `shown`), so the
  rule for when the banner is on screen (not paused or standby, and the panel not hidden under a
  bottom pane on a small screen) lives in one place. `utils/broadcast-chip.ts` holds the mode rule
  that the banner and the panel share.
- Every offset that starts from `--map-gps-panel-size` has to add `--map-gps-chip-size`: the Selected
  Features anchor (`.selected-features-anchor`, which also adds the plugin pane), the plugin pane on
  small screens and `.maplibregl-ctrl-bottom-left`. `map-layout.spec.ts` fails when one is added
  without it.
- If the banner height changes (a longer text that wraps, a bigger button), change the 42px.

---

## Own position arrow and position card

`app/src/lib/geolocate/{main.ts,self-arrow.ts}`, `app/src/stores/map.ts` (`syncGeolocateControl`),
`app/src/components/CloudTAK/GPSPanel/GPSPanel.vue`, `app/src/components/CloudTAK/{Map.vue,util/FloatingVideo.vue}`
TAK-NZ/CloudTAK#449.

- Your own position is a light blue arrow whatever your team colour is, where upstream draws a dot in the team colour,
  which reads as another user. The accuracy circle and heading cone keep the team colour.
- The marker is aligned to the map and turned to the heading, so it stays right when the map is turned or tilted.
  Upstream turns only the cone, by `heading - bearing`. Without a heading the arrow points north.
- A location set by hand ignores the compass: the arrow points north and there is no cone
  (`setLocation(..., manual)`).
- The card is 240px wide, not 220px, with a 13px callsign, so that names like `DMO-A.Responder` are not cut off. The
  attribution offset (`--map-gps-panel-right` in `Map.vue`) and the landscape video bar (`FloatingVideo.vue`) are
  measured from its width.
- Your team colour and role are shown beside the coordinates (`GPSPanel/OwnRoleBadge.vue`), drawn like your dot on
  others' maps: `roleLabel()` letters, a plain dot for a Team Member. The arrow carries neither. The coordinates sit in
  a flex cell and make their own text smaller when a format is too long for it.

---

## Web compass heading

`app/src/stores/device/{orientation,web-compass,heading,declination,heading-reference}.ts`
(+ `*.spec.ts`), `app/src/stores/map.ts`, `app/src/lib/geolocate/main.ts` (comment only),
`app/src/components/CloudTAK/GPSPanel/GPSPanel.vue`,
`app/src/components/CloudTAK/Menu/MenuSettingsDisplay.vue`

Chrome 151+ on Android added `DeviceOrientationEvent.requestPermission`. Upstream's
web branch treated that as "this is iOS" and listened to the **relative**
`deviceorientation` event (`absolute === false`, Android game rotation vector). Its yaw
has an arbitrary reference that resets whenever the sensor restarts (page start and
every resume), so the heading showed a round value such as 90 or 0, offset from the
real one. Separately, `360 - alpha` is wrong when the phone is held upright (Euler
ill-conditioning, up to 90°) and ignores `screen.orientation.angle`.

- `web-compass.ts` holds the new web branch; `OrientationPermission.addListener()`
  only delegates to it. It never shows a relative event as a compass: it accepts
  `deviceorientationabsolute`, events with `absolute === true`, or numeric iOS
  `webkitCompassHeading`, chosen by what the events carry, not by whether
  `requestPermission` exists. It drops the first samples after resume
  (`visibilitychange` / bfcache `pageshow`) and emits `null` with one warning if no
  usable event arrives within 3 s. The native Capacitor branch is unchanged.
- `heading.ts` computes the heading from the device axes (tilt and screen-angle
  compensated) instead of `360 - alpha`.
- **True north by default.** Android Chrome reports magnetic north, iOS
  `webkitCompassHeading` is already true. `declination.ts` applies the World Magnetic
  Model (`geomagnetism`, Apache-2.0, already a dependency) using
  `mapStore.gpsCoordinates`; without a location the heading stays magnetic. The
  "Heading Reference" setting (Settings > Display) switches to magnetic. It is stored in
  `localStorage` (`heading-reference.ts`) so it needs no API or database change. The
  puck cone and map rotation use the same value, so they change by the declination
  (about 23° in Wellington).
- `map.ts` passes the callback value through `finiteOrNull` and a location getter.
- `GPSPanel.vue` labels a GPS course fallback `COG`, and with no heading at all shows
  `--°` as a button that requests the orientation permission from the tap (needed
  when Chrome moves the sensor permission to "ask").
- `OrientationPermission.refreshStatus()` no longer reports `prompt` for Chromium just
  because `requestPermission` exists.
- The Android app's compass plugin reports magnetic north, so `orientation.ts` applies the same declination and
  "Heading Reference" setting to it (TAK-NZ/CloudTAK#449). The iOS plugin reports true north already.

Drop the `orientation.ts` / `web-compass.ts` / `heading.ts` part when upstream adopts
an equivalent fix (reject relative events, choose the source by behaviour,
tilt-compensated heading). The true-north setting and the `COG` label are TAK-NZ
additions that would need to be proposed upstream separately.

---

## Data Sync users, default role and password

`api/stateless/lib/control/mission.ts`, `api/stateless/routes/marti-mission.ts`,
`app/src/base/subscription.ts`,
`app/src/components/CloudTAK/Menu/Mission/{MissionUsers,MissionInfo}.vue`,
`app/src/components/CloudTAK/Menu/MenuMission.vue`,
`app/src/plugins/missions/UserClientSelect.vue`,
`app/src/workers/{atlas-connection,atlas-database,atlas-profile}.ts`

- **Removing a user.** The unsubscribe call TAK Server exposes is the "leave this mission"
  call of a client: it only drops the live connection and filters on the caller's username,
  so it never removed anyone else. `DELETE .../user` now calls node-tak's
  `Mission.removeUser()` (a role-less `PUT .../role`, what ATAK does). It needs
  `MISSION_SET_ROLE`, so the button follows `canManageRoles`.
- **Role changes.** TAK Server refuses a role below the mission's default role unless the
  mission has a password (`validateRoleAssignment`, hardcoded). `MissionUsers.vue` greys
  those roles out, and `serverMessage()` in `subscription.ts` unwraps TAK Server's JSON
  error text so the reason is shown.
- **Default role and password.** `PATCH /marti/missions/:guid` accepts `defaultRole` and
  `password` (a string sets or replaces it, `null` removes it), using node-tak 12.36's
  `Mission.update()`, `setPassword()` and `removePassword()`. The password calls pass the
  acting user's UID as `creatorUid`. This follows upstream PR #2020; our earlier
  `MissionControl` helpers and the `PUT`/`DELETE .../password` routes were removed.
  Since v13.122 upstream's own "Advanced" section of `MissionInfo.vue` edits both, and our
  "Access" section was dropped in that sync.
- **Chat and role fetches.** The Data Sync chat box needs `MISSION_WRITE` (TAK Server drops
  chat from read-only subscribers). `Subscription.load` and `Subscription.update` no longer
  fetch the caller's role more than once per subscribe.
- **Subscriber list.** TAK Server stores one subscription per client UID, so a person using
  CloudTAK, ATAK and WinTAK appears several times under the same username. `MissionUsers.vue`
  groups rows by username (callsigns are neither unique nor stable). Roles are changed per
  user: `PUT .../role` with a `username` makes TAK Server update every subscription of that
  username (`setRoleByUsername`), without one only the given client UID
  (`setRoleByClientUid`). Chatting with a client and removing it act on one client UID, so
  users with several clients get an indented row per client for those two actions.
- **Last owner.** TAK Server lets the last owner demote or remove themselves, and a CloudTAK
  admin has no access to a Data Sync they are not subscribed to (only a TAK Server admin is
  treated as owner). `MissionControl.assertOwnerRemains()` refuses with a 409 when a role
  change or removal would leave no owner subscription, matching what TAK Server would touch
  (username-wide for a role change with a username, one client UID otherwise). The UI greys
  out the same actions. It only knows about owners that have a saved subscription.
- **Stale local copy.** `Subscription.fetch()` now persists what it fetched, and
  `MenuMission.vue` refreshes in the background after opening from the local copy.
  Otherwise fields added later (`defaultRole`) stayed empty for missions opened before.
- **Invites.** `UserClientSelect.vue` hides current members and pending invitees (upstream has
  carried this itself since v13.122, `MissionUsers.vue` just passes the lists). TAK Server
  answers a duplicate invite with a bare 500.
- **ATAK's role-change warning.** ATAK shows "running an older version of the TAK platform"
  unless the `takv` platform starts with `ATAK` (tested: `ATAK-CIV` and `ATAK-CloudTAK`
  clear it, `CloudTAK` does not; the version number does not matter). CloudTAK announces
  `ATAK-CloudTAK` (`atlas-profile.ts`) and now handles `t-x-m-r`, the role-change push, by
  refreshing the role (`atlas-connection.ts`, `atlas-database.ts`). Nothing reads the
  platform value, and TAK Team Manager classifies CloudTAK from the Client UID alone.
  Revert the platform line to restore the honest name at the cost of ATAK's warning.
- **Listing Data Syncs.** `GET /marti/mission` with `passwordProtected=true` uses TAK Server's
  paged list (`MissionControl.list`). TAK Server's unpaged list takes each Data Sync from its shared
  cache, copies it shallowly (`Mission(Mission other)` shares the collections) and calls `clear()`
  on the copy when the Data Sync has a password, so every list call emptied the items, layers and
  files of every password protected Data Sync until the cache entry was rebuilt. `/cot` then
  returned nothing. ATAK and WinTAK still trigger it when they list Data Syncs. Falls back to the
  unpaged list if the paged endpoint fails. TAK Server 5.9 fixes the cache bug (dfpc-coe/CloudTAK#2038,
  upstream chose not to patch CloudTAK). TAK-NZ runs 5.9, so this is redundant there; it is kept
  because the fallback makes it harmless. Remove it when no TAK-NZ server older than 5.9 is left.
- **Creating a password protected Data Sync.** `POST /marti/mission` sets the keywords itself
  instead of leaving it to `Mission.create()`. node-tak (12.36.3 and earlier) replaces the created
  Mission with the response of its keywords call, and that response has no `token`; TAK Server
  returns the creator's token only on creation. Without it, subscribing to the new Data Sync
  failed with "No token role provided" and the New Data Sync dialog stayed open. node-tak 12.40.0
  fixed it (dfpc-coe/node-CoT#147; the lockfile resolves 12.41.0 as of v14.14.0), so this is redundant.
  It is kept because it works on any node-tak version. Remove it together with its test when convenient.
- **Certificate probe on login (v14.14.0 sync).** Upstream's `AuthProvider.probe()` handles a TAK Server
  that answers a rejected certificate with an unclassifiable 5xx (checked against the Admin certificate).
  Ours handles TLS 1.3 servers that close the socket (`TAKServerControl.probeCertificate()`). Both are
  kept: `AuthProvider.probe()` calls `probeCertificate()` for its first attempt and falls back to
  upstream's 5xx logic. The OIDC callback in `login.ts` still calls `probeCertificate()` directly.
- **Push tokens (v14.14.0 sync).** Upstream stores the FCM token on the login session
  (`PATCH /api/user/:username/session/:session`, dropped when the session ends) instead of per-device
  paging records, so the old `forgetPushToken`/paging bookkeeping is gone. We add `unregisterPushToken()`
  in `app/src/base/push.ts` (PATCH with `push_token: null`) for Pause sharing, and the push-token
  listener in `stores/map.ts` skips registration while sharing is paused.
- **Admin config pages (v14.14.0 sync).** Upstream rebuilt `ConfigLogin.vue` and `ConfigDisplay.vue` on
  `ConfigPage`/`ConfigField`. Re-applied on top: the Single Sign-On group is a note that OIDC is set in
  CDK (no `oidc::*` keys), and the display coordinate format uses `CoordinateFormatSelect` with
  `loadCoordinateSystems()` instead of the plain enum.
- **Invite QR code.** Upstream v14.1.0 fixed the same bug the same way (a normal request
  with the `MissionAuthorization` header, shown from a blob URL, and no login token in the
  URL), so the sync took upstream's script. What we keep is the presentation in
  `MissionInfo.vue`: the code sits on a white frame with 2.5rem padding in both themes.
  Upstream still inverts it in dark mode, which no QR reader can decode, and the code has less
  than the 4 modules of quiet zone it needs. On a later sync keep our `invite-qr-frame` markup
  and styles and take the rest from upstream.
- `api/derived-types.d.ts` was edited by hand for the consolidated `PATCH` (the password
  routes removed, `password` added to the body). Upstream's regenerated copy now has these
  fields. Regenerate it from Test after deploying.

Upstream now has the removal and the default role/password controls. What remains ours is
the role-change guard in `MissionUsers.vue`, the stale-copy refresh, `t-x-m-r` handling and
the `ATAK-CloudTAK` platform.

---

## Breadcrumb trail actions

`app/src/base/trail.ts`, `app/src/components/CloudTAK/util/{TrailActions,TrailPointBanner,Breadcrumb}.vue`,
`app/src/components/CloudTAK/{CoTView,Menu/MenuFeatView,Menu/MenuHistory}.vue`,
`app/src/stores/modules/history.ts`, `app/src/components/CloudTAK/Map.vue`,
`app/src/components/CloudTAK/RadialMenu/RadialMenu.vue`, `app/src/utils/radial-fork.ts`

- Upstream v13.115 turned a trail into `feature_history` points drawn by the HistoryLayer.
  It is no longer a selectable `<uid>.track` feature, so it cannot be selected or deleted
  where it is seen, and the only removal is the trash button in the History menu, which
  nothing links to. Deleting the CoT removes its trail as well.
- The Breadcrumb dropdown of a CoT has a Trail section (point count and span, Zoom,
  History, Clear Trail) and the Breadcrumb button shows a dot whenever a trail exists, not
  only while it records. Clear opens the usual deletion confirmation (`TrailClearDialog.vue`,
  laid out like `TablerDelete`'s). It is its own component, owned by the host of the dropdown
  (`CoTView.vue`) or by the viewer banner, because the dropdown closes on any click outside
  its menu and the dialog is teleported to the body, so a `TablerDelete` inside the
  dropdown would be unmounted before the click on its confirm button is handled. The
  host closes the dropdown (a new `key`) when Clear is pressed, because the dropdown floats
  above the modals (z-index 9999) and would otherwise cover the confirmation on a phone. The
  Clear and Clear All buttons of the History menu use `TablerDelete`; the radial menu's
  trail clear still asks for nothing, like the radial delete of a CoT.
- Clicking within 8px of the trail line opens the radial menu in a new `trail` mode
  (`HistoryLayer.onMapClick` calls `mapStore.radialClick`) with only the items that make
  sense for a trail: open the CoT, zoom, History and clear (no confirmation, like the
  radial delete of a CoT). Clicking one of the dots opens the same menu centred on the
  dot instead of upstream's jump to the feature viewer, with an extra "Point details" item
  that opens that viewer (`HistoryLayer.open`), so what the CoT reported at that moment is
  still reachable. `RadialMenu.vue` gained the `trail` items (Tabler icons `IconZoomPan`, `IconHistory`, `IconMapPin`, ported onto upstream's `RadialRing` rebuild at v14.18.0) and three icons
  (`radial-zoom`, `radial-history`, `radial-point`), which since v14.25.0 are
  built by `trailActions()` in `utils/radial-fork.ts`; the radial's key also includes `properties.radialKey`, so clicking
  another dot of the same trail re-centres it. The viewer shows the trail actions in a
  banner (`TrailPointBanner.vue`). `/menu/history?uid=` lists a single trail.
- Touch: the dots are 5px circles and a layer-bound MapLibre click only hits the exact
  pixel, so a fingertip almost never selected a dot or the line. One map-level click
  (`HistoryLayer.onMapClick`) now looks for the nearest dot, then the line, within 8px
  with a mouse and 24px when `(pointer: coarse)` matches. The hover popup is still mouse
  only, since there is no hover on a touch screen.
- The new UI is in new TAK-NZ-only files (`trail.ts`, `TrailActions.vue`,
  `TrailPointBanner.vue`); the synced files carry small edits so a sync conflicts as
  little as possible.

Drop this when upstream gives the trail its own entry points from the CoT and the map.

---

## Routing: NZTA road events
`api/stateless/lib/routing/nzta-events.ts` (new), `api/stateless/lib/routing/agol.ts`,
`api/stateless/lib/interface-route.ts`, `api/stateless/routes/search.ts`,
`app/src/components/CloudTAK/Menu/MenuRoutesNew.vue`
- **Why:** an ArcGIS route knows nothing about NZTA closures. `/search/route?nzta=true`
  (the checkbox on `/menu/routes/new`, on by default) makes the route go round active
  full closures and lists NZTA delays on the route. Off, outside New Zealand, or for a
  walking mode, the route is exactly what upstream returns.
- **Closures:** the NZTA feed (`journeys.nzta.govt.nz/assets/map-data-cache/delays.json`,
  cached for a minute) is read while ArcGIS solves. If a closure that is in force
  during the trip lies within 0.3 km of the route, one second solve is made with every
  such closure as a restriction barrier (points in `barriers`, lines in
  `polylineBarriers`, at most 100 features, nearest first). The detour is reported as
  extra km and minutes. If no route exists, or ArcGIS refuses the barriers, the direct
  route is returned with a note.
- **Delays are reported, not routed.** The feed gives delay length only as free text
  ("expect up to 10 minute delays"), and ArcGIS's own traffic may already reflect some
  of it, so delays never change the route or its time. The remarks list the events
  within 1 km of the route (worst first, at most 8) and a total "up to N min", counting
  an event only if the trip overlaps the hours its comment states ("between 7am and
  7pm"). Wording that does not parse is listed but adds no minutes.
- **Fails soft:** if the feed cannot be read the route is still returned, with a line
  saying events are unknown.
- **Where it shows:** the NZTA text is placed first in the route's `remarks`, ahead of the
  turn-by-turn directions.
- Logic follows the `TAK-NZ/tak-infra` `lambda/arcgis-geocode` reference implementation.
  Only "depart now" is supported, and `startTime` is not sent, so ArcGIS time is whatever
  the travel mode gives.
- `api/derived-types.d.ts` was edited by hand for the new `nzta` query parameter;
  regenerating it from a live API produces the same entry.
**Not done:** delay minutes as ArcGIS added-cost barriers. See the risks (an "up to"
upper bound, hours limits, possible double counting with ArcGIS traffic).
---
## Coordinate formats
`api/common/coordinate-systems.ts`, `api/config/coordinate-systems.json`,
`api/stateless/routes/config.ts` (`GET /api/config/coordinate-systems`),
`app/src/utils/{coordinateFormat,coordinateSystems}.ts`,
`app/src/components/util/CoordinateFormatSelect.vue`
- The GPS panel's coordinates have their line to themselves, as upstream's do (the fork's "GPS location" label is
  gone), and a format too long for the panel is set smaller rather than cut off (`fit()` in
  `GPSPanelCoordinates.vue`, with the styles that keep its dropdown inside the panel).
- The format dropdowns in user display settings and `/admin/config` show the full
  names ("Degrees & Decimal Minutes (DM)"). The same names are the hover text on
  the DD/DM/DMS/MGRS/UTM tabs. The names live in `COORD_MODES`.
- Projected coordinate systems are offered next to the built-in formats from a JSON
  file, bundled as `api/config/coordinate-systems.json` (NZTM). Point
  `CLOUDTAK_COORDINATE_SYSTEMS_FILE` at another file to replace it; it is read once
  at start, so restart the API after changing it. The field names follow the
  `coordinateReferenceSystems` XML used by other TAK tooling:
  `{ "crs": [{ "name", "title", "epsg", "proj4", "bounds": { minLongitude, minLatitude, maxLongitude, maxLatitude } }] }`.
  Each entry needs a `proj4` definition or an `epsg` code the server knows
  (`KNOWN_EPSG`, currently 2193). A `maxLongitude` below `minLongitude` means the area
  crosses the antimeridian. Invalid entries (duplicate or built-in name, no
  definition, definition that fails to project) are logged and skipped.
- **British National Grid is deliberately not taken.** Upstream v13.125.0 added `bng` to
  `COORD_MODES`, with the grid maths in `coordinateFormat.ts`. We keep our own versions of
  `app/src/utils/coordinateFormat.{ts,spec.ts}`, `Coordinate.vue`, `Coordinate.spec.ts`,
  `GPSPanelCoordinates.vue` and `api/test/config-default-units.srv.test.ts`, and remove `BNG`
  from `Profile_Coordinate` in `api/common/enums.ts`. Our tests use `BNG` as the example of an
  unknown coordinate format (`config-coordinate-systems.srv.test.ts`, `coordinate-systems.test.ts`),
  so they fail if it is added back. On a sync keep BNG out and drop `bng` from `api/derived-types.d.ts`,
  but **take upstream's other fixes to these files**: v14.23.0 fixed MGRS, UTM, DD, DM and DMS in
  `coordinateFormat.ts`. Its BNG code also declares things the rest uses, so run `npm run check`
  (the `CoordBounds` type is declared here for that reason). Leave the BNG cases out of its new tests.
- The system's `name` is what a profile stores in `display_coordinate`
  (`display::coordinate`), so the API validates against the built-in modes plus the
  loaded names instead of an enum. Removing a system from the file leaves existing
  profiles on it, and those users see decimal degrees.
- Positions show as `E 1748500  N 5427000`. Outside the system's `bounds` the
  position shows as `--`. Input accepts `E 1748500 N 5427000`,
  `1748500E 5427000N`, `1748500, 5427000` and the same with northing first.
- Projected systems only (metres). A geographic system cannot be added this way.
- The app loads the list after login (`loadCoordinateSystems()`), so offline
  starts show the built-in formats only.

## Terminology and UI

`app/src/components/CloudTAK/MainMenuContents.vue`,
`app/src/components/CloudTAK/util/{ChannelInfo,EmptyInfo,ShareToMission,Share,SelectFeats,SettingsCallsign,NotificationIcon}.vue`,
`app/src/components/CloudTAK/Menu/{MenuContacts,MenuVideos,MenuSettings,MenuFilesRow}.vue`,
`app/src/components/CloudTAK/Map.vue`,
`app/src/components/PageFooter.vue`,
`app/{index,admin,connection,docs,video}.html`, `app/vite.config.ts`

- The Application Switcher dropdown is removed; logout redirects to
  `/api/logout`.
- Creator/author rows show the username without a `mailto:` link
  (`Property/PropertyAuthor.vue`, used by `CoTView.vue` and `CoreEntityView.vue`).
  Authentik usernames need not be email addresses. `PropertyEmail.vue` is left
  as upstream ships it so it cannot conflict.
- Upstream's "Missions" are presented as "Data Syncs" where they face the user
  (route paths, store/prop names and DB fields stay `mission`/`missions`), and
  the `EmptyInfo` type check was corrected to match. Not yet applied
  everywhere - some menu titles under `Menu/Mission/` still say "Mission".
- The contacts badge counts contacts that have a live marker, not every stored contact. Upstream reads
  `ContactManager.liveCount()` from the database instead (`plugins/contacts/index.ts` uses
  `countBadge(...)`). We use `onlineContactsBadge` and the module-level `onlineContactsCount` ref in
  `stores/modules/menu.ts`, which `stores/map.ts` fills from `worker.db.onlineContactCount()` at startup and
  from `Contact_Online_Change` afterwards. The worker (`atlas-database.ts`) keeps the count,
  `trackContacts()` posts `Contact_Online_Change` when the set changes, and also prunes contacts that are
  neither online nor seen within an hour. `diff()` must call `trackContacts()` on every refresh: it was
  written without a caller, so the badge never updated and pruning never ran until this was fixed.
  `workers/atlas-database-contacts.spec.ts` covers it. A manual refresh was added to the Contacts menu.
- The video menu is hidden when no media server is configured (`requiresMedia` on the menu item, resolved from
  `media::url` in `MenuManager.init()`).
- The Video Wall and Event Board are menu entries (`plugins/taknz/index.ts`, a TAK.NZ-only plugin), because the
  Application Switcher that linked to them is removed.
- Upstream's `.maplibregl-ctrl-scale` CSS overrides are removed to keep MapLibre's
  default styling; only `margin: 0` is re-added, because dropping the whole block
  also dropped the positioning.

See [`README-HIDE-LOGIN-FORM.md`](README-HIDE-LOGIN-FORM.md).

---

## Tests

- `api/test/flush-results.mjs`, preloaded by the `test` and `coverage` scripts of `api/package.json`. With
  `--test-force-exit`, Node can drop the last results of a test file and still pass the run
  ([nodejs/node#64833](https://github.com/nodejs/node/issues/64833)), which happened here once: 8 tests fewer, exit 0.
  Sent upstream as dfpc-coe/CloudTAK#2267. Node 26.15.1, which CI tests on, did not lose results; Node 24 does.

`api/test/login-oidc.srv.test.ts`, `api/test/manifest.srv.test.ts`,
`tasks/pmtiles/test/**`

The OIDC login suite and the PMTiles elevation/profile suites are TAK-NZ
additions. Note the OIDC suite was one of the files the old patch set did not
cover at all.

**Known gap:** nothing covers `AuthentikProvider.login()`'s `takCallsign` →
`tak_callsign` mapping.

---

## Video streaming protocols
`api/stateless/lib/control/video-service.ts`, `api/derived-types.d.ts`,
`app/src/plugins/videos/VideoLeaseModal.vue`,
`app/src/components/CloudTAK/util/CopyField.vue`,
`cdk/lib/constructs/cloudtak-api.ts`, `cdk/lib/stack-config.ts`, `cdk/cdk.json`
- media-infra terminates TLS at its load balancer: RTMPS on 1936 and RTSPS on 8555 forward
  to MediaMTX's plain RTMP and RTSP. MediaMTX has its own encryption off and only reports
  the plain ports, so the Video Streaming Protocols list only ever had `rtsp://` and
  `rtmp://`, and where the plain ports are off (`enableInsecurePorts: false`) it offered
  URLs that cannot work.
- `VideoService.protocols()` now also returns `rtsps` and `rtmps`, when the API has
  `MEDIA_RTSPS_PORT` and `MEDIA_RTMPS_PORT`, and hides `rtsp` and `rtmp` when
  `MEDIA_INSECURE_PORTS` is `false`. The CDK sets them from `mediainfra.enableInsecurePorts`
  in `cdk.json` (`dev-test` true, `prod` false) and fixed ports 8555 and 1936. Unset, nothing
  changes, which keeps other MediaMTX setups as they were.
- Since v14.25.0 upstream also lists `rtsps` and `rtmps`, from MediaMTX's own `rtspEncryption` and `rtmpEncryption`.
  Both are kept: the `MEDIA_*` ports win where set, otherwise upstream's rule applies. SRT stays marked encrypted with
  our passphrase, where upstream says it is not (`api/test/video-protocols.test.ts` differs there).
- **Share links can be turned off.** Upstream v14.25.0 lets a user create a link which plays a secure lease without an
  account for up to 7 days. `mediainfra.enableShareLinks` in `cdk.json` (`-c enableShareLinks=true|false`; `dev-test`
  true, `prod` false, unset off) sets `MEDIA_SHARE_LINKS`. When it is `false`, `share()` refuses, `shared()` rejects
  links made earlier, and the WebRTC protocol carries `shareable: false`, which hides the button (`shareTarget()` in
  `components/util/video/protocol.ts`). Someone already watching stays connected. The variable unset means on, as
  upstream has it; the CDK always sets it.
- Each protocol has an `encrypted` flag and the lease modal shows a closed lock for an
  encrypted one and an open lock for the others. RTSPS and RTMPS are encrypted, RTSP and
  RTMP are not, HLS and WebRTC follow the scheme of the media URL. `CopyField.vue` has a
  `label` slot for the lock.
- SRT is encrypted with a passphrase per lease. SRT only encrypts when both ends use one, and
  nothing set one, so SRT ran in the clear. media-infra sets `srtReadPassphrase` and
  `srtPublishPassphrase` on every MediaMTX path and rejects a client that sends none; the value is
  derived from the signing secret both services share (`api/stateless/lib/srt-passphrase.ts`,
  identical to media-infra's `docker-container/lib/srt-passphrase.ts`, a value pinned in both
  test suites), and `protocols()` adds `&passphrase=` to the SRT URL (also in the TAK Server feed
  URL) and marks SRT encrypted. The two must be deployed together.
- A lease the media server refuses to create a path for is deleted again (`discard()` in
  `video-service.ts`), with its TAK Server video feed. Upstream keeps it, and media-infra's path
  sync then retries it until it expires.
- A path that pulls from an outside source has no `srtPublishPassphrase`: MediaMTX refuses such a
  path as a whole. media-infra sends an empty one.
- A lease whose source is an HLS URL has no MediaMTX path (media-infra serves it through its HLS
  proxy), so `protocols()` returns only HLS for it and `feedUrl()` falls back to HLS.
- ATAK takes the passphrase from `passphrase=` in an SRT URL (separate Passphrase field in the
  alias dialog). It crashes on a stream with an Opus audio track, which Go Live publishes: not
  fixed here. `shareUrl()` prefers RTSP, which upstream says all TAK clients play natively.
- `api/derived-types.d.ts` was edited by hand for the new protocol fields; regenerate it from
  Test after deploying.
- The Go Live page (`plugins/videos/MenuVideosLive.vue`) no longer shows a "Stream URL" field: it was
  the link attached to the position report for other TAK clients, which means nothing on its own.
  A "Stream details" button opens the lease dialog (`VideoLeaseModal.vue`, new `readOnly` prop that
  hides Edit and Delete, which would change or end the running stream). The position report link
  (`shareUrl()` in `components/util/video/protocol.ts`) is RTSPS where the media server offers it,
  then RTSP, HLS and WebRTC; upstream prefers RTSP.
- **Expired login sessions are removed.** Upstream never deletes a `profile_sessions` row once
  it can no longer be used (only logout, an admin revoke or deleting the profile does), so
  Settings > Sessions listed every login ever made. The retention job has a `session` action
  (`api/stateless/lib/retention/session.ts`, `tasks/retention/src/tasks.ts`) that deletes sessions
  whose `refresh_expires` is more than 7 days in the past. A session with no `refresh_expires`
  (from before refresh tokens) counts as expired after its access token lifetime, or a refresh
  lifetime if longer. It has no `retention::session::enabled` toggle, because nothing in an expired
  session can be used again; `retention::enabled` still switches the whole job off. The cutoff is
  `SESSION_GRACE_DAYS` in that file. Both files are upstream's retention framework, so on a sync
  keep our `session` entries.
- **Android chat notifications clear when the chat is read.** The system draws a push while the app
  is in the background, and nothing removed it when the user read the chat inside the app. The chat
  push now carries the Chatroom id as the FCM `android.notification.tag` (`PushNotification.thread`
  in `api/common/paging.ts`), so a newer message replaces the older one of that room. `MenuChat.vue`
  calls `removeDeliveredNotifications(room.id)` (device store, `removeDelivered()` in
  `stores/device/notification.ts`) when it marks the room read, which removes the delivered
  notifications with that tag. Android only: iOS reports no tag. Reading the chat on another device
  does not clear the phone's notification.
---
## Video leases: renewing and the lease dialog
`api/stateless/routes/video-lease.ts`, `api/derived-types.d.ts`,
`app/src/plugins/videos/{VideoLeaseModal,MenuVideos}.vue`, `app/src/plugins/videos/lease-address.ts`,
`app/src/timediff.ts`

- **A lease update changes only what it is given.** `PATCH /api/video/lease/:lease` keeps the expiry
  when `duration` and `permanent` are left out, and keeps the Channel when `channel` is left out
  (`null` or `''` takes it out of the Channel). Upstream defaults `duration` to one hour and reads a
  missing `channel` as none, so an edit reset the expiry and the renewal in `VideoPlayer.vue` dropped
  the Channel. Keep ours on a sync.
- The dialog shows the time left at the top with a **Renew** button (**Set end time** on a permanent
  lease, for system admins only). Duration is chosen only when a lease is made. Saving an edit sends neither `duration` nor `permanent`.
- The address picker (Send or Watch video, one address at a time, encryption switch, login apart, Live
  badge) is upstream's, taken from dfpc-coe/CloudTAK#2254 (commit `a4200a289`) before a release had it.
  `lease-address.ts` is unchanged. On the sync which brings it, keep our dialog and check upstream's
  later changes to it.
- Changes to upstream's picker: sending starts on SRT and lists it first; WebRTC sends to the WHIP
  address with a bearer token and a link to MediaMTX's publishing page (upstream shows the viewing
  page, which can't be sent to); the full list has HLS only while watching; the badge sits under the
  name, is asked for again every 10 seconds and is left out for outside sources which have none to
  give; the expiry is our bar at the top instead of upstream's footer.
- The fork has no UAS Tool Wizard.
- New hosted leases have Read/Write Security on.
- **Record Stream is hidden.** It records only while a lease is watched or published and there is no
  way to play or download a recording. The `recording` field and the API are unchanged, and an edit
  sends the stored value back.
- "Publish to TAK Server" is labelled "Show in Streams".
- Times go through `useFormatTime()`. `timediff.ts` says "in 1 hour", not "in 1 hours".

---

## Data Sync writes: CoTs go on the TAK stream, not in a Mission Package
`api/stateless/lib/mission-package.ts`, `api/stateless/lib/control/mission.ts`,
`api/stateless/routes/marti-mission.ts`, `api/stateless/routes/marti-package.ts`,
`api/test/marti-mission-cot.srv.test.ts`, `api/test/marti-package.srv.test.ts`
Upstream sends the CoTs of `PUT /api/marti/missions/:guid/cot` and `PUT /api/marti/package` (with a
Data Sync destination) to the TAK Server as a Mission Package. On TAK Server 5.9-RELEASE-24 that
stores the CoT and delivers it to the subscribers, but never adds its uid to the Data Sync: the
messaging service marks a message that came from the API with a `cluster` key, and
`StreamingEndpointRewriteFilter` only calls `addMissionContentAtTime` for a message without it.
`PUT /Marti/api/missions/:name/contents` with `{uids}` ends in the same place (it is brokered
through messaging), so it is no way round. The result is the 502 "TAK Server did not confirm CoT".
The public 5.7-RELEASE-14 source has no such check. Found and reproduced on a 5.9 Dev server with a
Mission Package, which added nothing, and a CoT with `<marti><dest mission=".."/></marti>` on the TLS
stream, which did.
- `MissionPackage.upload(api, guid, opts, {hub, connection})` still uploads the attachments and
  attaches them to the Data Sync first, and still uploads a Mission Package, but only when the caller
  put files in it (basemaps and assets of `PUT /api/marti/package`). The CoTs are no longer in the
  package. They are copied (XML round trip), given `addDest({mission: <name>})` and written with
  `hub.submitCots({connection, ensureProfile, confirm: true})`, so they go out on the user's own TAK
  connection as an ATAK does. A connection that is not ready is a 503.
- TAK Server checks `MISSION_WRITE` for a Mission Package but not for a CoT on the stream, so
  `upload` reads the caller's role (`GET /missions/guid/:guid/role`) and refuses with 403 without it.
- `confirm` waits up to 4 s longer (six reads, 7.75 s in all) before the 502.
- `MissionScopedContext.connection` is the profile username, or the Connection id for a Layer token.
- Tests: the mission and package tests stub `hub.submitCots` and the role read in place of the
  package upload.
- Not changed: the delete, the feature read and the Data Sync list.
- On a sync: if upstream changes `mission-package.ts` or the two routes, keep the stream write. Drop
  this entry when the TAK Server adds Mission Package CoTs to the Data Sync again.

## Detail extensions (WASP)
`api/common/detail-extensions.ts`, `api/common/wasp-icons.ts`, `api/stateful/lib/connection-pool.ts`,
`api/stateful/lib/connection-web.ts`, `api/stateless/routes/profile-features.ts`,
`api/stateless/routes/marti-mission.ts`, `api/stateless/routes/connection-layer-cot.ts`,
`api/stateless/routes/connection-submit.ts`, `api/stateless/lib/mission-package.ts`,
`api/test/detail-extensions.test.ts`
- node-cot 14.64.0 ([node-cot#144](https://github.com/dfpc-coe/node-cot/issues/144), PR #149) carries `<detail>`
  elements it has no handler for through GeoJSON as `properties.extensions`, in the compact shape of
  `cot.raw.event.detail` (`_attributes`, child elements, `_text`; `true` and `false` are booleans, the rest strings).
  `to_geojson(cot, { extensions: [names] })` reads them. `from_geojson` writes them back with no option, rejects a
  malformed element with a 400 and never replaces an element node-cot models itself. Its `Feature.Properties` and
  `Feature.InputProperties` schemas have `extensions`, so request and response validation no longer strips it.
  `@tak-ps/node-cot` is `^14.64.0` in `api/` (the app and `tasks/events` do not use it).
- What the fork still adds is policy and WASP specifics, in `detail-extensions.ts`:
  - node-cot has no allow-list or size limit, and writes whatever a client sends. `EXTENSION_ELEMENTS` (`wasp`, `floodhub`, `avalanche` and `cap`) is
    applied in both directions, and an element is carried only if it is a plain object, at most `EXTENSION_MAX_LENGTH`
    characters when serialized (128 KB, enough for a structure with several hundred victims; 16 KB dropped one with 30) and `EXTENSION_MAX_DEPTH` deep.
  - Three functions replace direct `CoTParser` calls: `cotToFeature` (live conversion in `ConnectionPool.encode`, so
    once per CoT), `featureToCot` (the browser WebSocket path, saving a profile feature, submitting features to a Data
    Sync or through an ETL layer or connection) and `missionFeatures` (a copy of node-tak's `Mission.latestFeats`, which
    converts without options so it cannot pass `extensions`; the test compares the two, so a change in node-tak shows up).
    A call that bypasses `featureToCot` and passes client features to `CoTParser.from_geojson` skips the allow-list. The
    callers that do so now (`connection-config.ts` for Cesium entities, `profile-location.ts`) build the feature on the
    server.
  - The live conversion (`normalize2525`) replaces the CoT type with a 2525 symbol, so a feature sent
    back has type `a-f-G` and ATAK's WASP importer, which selects objects by type, ignores it (seen on
    Test: `a-f-G-wasp-struct` became `10031000000000000000`). `featureToCot` rebuilds the type from the
    `<wasp>` child (`structure` is `a-f-G-wasp-struct`, `other` is `a-f-G-wasp-other-<yamlCotType>`, and
    so on, in `COT_TYPES` and `WASP_TYPES`). An element it does not recognise leaves the type alone.
  - ATAK's WASP plugin draws the icon of an `other` marker itself and writes no icon path for it, and CloudTAK finds an icon
    only through that path (it does not use an iconset's `type2525b`). `cotToFeature` gives such a marker the icon of its
    `yamlCotType` in the WASP iconset (`WASP_OTHER_ICONS` in `wasp-icons.ts`, 133 types, named `<folder>/<icon>` as the
    iconset import names them). The icons have to be in the iconset imported on the server. `featureToCot` does not send that
    icon back, so ATAK's own choice is not changed.
  - `featureToCot` converts a copy of a feature that carries extensions, so the icon removal does not change the caller's.
- Before 14.64.0 the fork did the carrying itself and added `FeatureWithExtensions` and `InputFeatureWithExtensions` to
  `common/types.ts` so Ajv (`removeAdditional: 'all'`) kept the property. Both are gone, and `marti-mission.ts` and
  `FeatureResponse` use `Feature.Feature` and `Feature.InputFeature` again, as upstream does.
- Routes that return `Feature.Feature` now return `extensions` where a stored feature has it.
- Features archived from an ETL connection (`archiveCots`) and ETL layers' own conversions (`etl-events.ts`) carry every
  element, through upstream's `extensions: true` (merged at v14.16.0), without the size and depth limits.
- Not covered: exports to KML or other formats.
- `api/derived-types.d.ts` was not regenerated for the new optional `extensions` property.
- **Merged at v14.16.0: upstream [#2143](https://github.com/dfpc-coe/CloudTAK/pull/2143) (14.16.0, from [#2142](https://github.com/dfpc-coe/CloudTAK/issues/2142)).**
  Upstream took the simplest route: `@tak-ps/node-cot` `^14.64.0` and `{ extensions: true }`, with no element list and no
  size or depth limit, in three places. It says safeguards can follow if they are needed. Where it meets the fork:
  - `stateful/lib/connection-pool.ts` (live conversion): conflicts, because the fork calls `cotToFeature`. Keep `cotToFeature`
    and drop upstream's added line. Whether `cotToFeature` then carries every element, as upstream does, instead of the
    `EXTENSION_ELEMENTS` list is a decision for the sync. The size and depth limits should stay either way.
  - `common/etl-events.ts` and `stateless/lib/control/feature.ts` (`archiveCots`): take upstream's `extensions: true`. This
    closes two of the gaps under "Not covered" above, for every element and without limits. Update that bullet then.
  - Data Sync reads are not covered upstream. `marti-mission.ts` still returns `api.Mission.latestFeats`, which converts
    without `extensions`, so `missionFeatures` stays. It can go only when node-tak's `latestFeats` takes the option.
  - Writes are not covered upstream. `from_geojson` still writes whatever a client puts in `properties.extensions`, so the
    allow-list, `EXTENSION_MAX_LENGTH` and `EXTENSION_MAX_DEPTH` in `featureToCot` stay: they are the only guard.
  - Not changed upstream and still fork-only: the CoT type rebuild in `featureToCot` and the icon of an `other` marker in
    `cotToFeature`.
  - `@tak-ps/node-cot` is already `^14.64.0` in the fork, so that line should merge without a conflict. Check the lockfile.
  - At the merge `connection-pool.ts` took upstream's `extensions: true` into the `cotToFeature` call without a conflict. It was
    removed, since `cotToFeature` sets the element list itself.
---
## Plugin API: Data Sync features
`app/plugin.ts`, `app/src/utils/plugin-features.ts`
- The features of the Data Syncs the user is subscribed to are stored in `db.subscription_feature`, apart from
  the features received live in `db.feature`, and `PluginAPI.feature` read only the second table. A marker that
  ATAK's Data Sync plugin files in a Data Sync therefore left a plugin's list the moment it was updated.
- `feature.list`, `feature.stream` and `feature.streamOne` take `missions: true` to read both. It is opt-in so other
  plugins keep their behaviour. A feature held in both appears once, as the copy reported most recently (the CoT's
  own `time`), and the Data Sync copy on a tie. Deleted Data Sync rows are left out. Merge logic is in
  `plugin-features.ts`.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types the option itself. A host without it ignores it.

## Plugin API: radial menu items
`app/plugin.ts`, `app/src/stores/modules/radial.ts`, `app/src/components/CloudTAK/RadialMenu/RadialMenu.vue`,
`app/src/utils/radial-fork.ts`
- Upstream's radial menu was a fixed list until v14.25.0, so a plugin had no way to put a
  button on it. `PluginAPI.radial.add({ key, label, icon, match, onClick })` adds an item for the markers `match` accepts
  (all markers without it) and `radial.remove(key)` takes it away. `icon` is SVG paths for a 24x24 canvas, drawn in the
  same white rounded stroke as the built-in items.
- Upstream v14.25.0 added `api.feature.actions`, which could replace `radial.add` and `addPlace`. Ours stay because the
  plugins use them. `withPluginActions()` in `utils/radial-fork.ts` adds their items to upstream's actions, so
  `RadialMenu.vue` differs from upstream by a few lines. Unlike upstream's registrations they are not removed by
  `PluginAPI.release()`: a plugin removes them in `disable()`.
- The items sit before the built-in "view" item. `utils/radial-fork.ts` draws each icon with `pluginIcon()`, a functional component that sets the SVG markup as `innerHTML` (which is
  safe enough here: a plugin already runs with full access), and choosing an item calls its `onClick`. A plugin whose `match` or `onClick` throws is logged and ignored.
- `radial.add` items are only on the radial menu of a marker (mode `cot`). The menus of a line and a trail do not have them.
- A place on the map has its own menu (mode `context`, opened by a long press or a right click): the pen with a plus makes a
  marker, the clipboard pastes and the question mark looks the place up. `PluginAPI.radial.addPlace({ key, label, icon,
  onClick })` adds an item after the pen with a plus, and `radial.removePlace(key)` takes it away. `onClick({ lngLat })` gets
  the place as `[longitude, latitude]`. `Map.vue` handles the `context:plugin:<key>` event. Keys of marker items and place
  items share the sprite ids, so a plugin gives them different keys. A place item that throws is logged and ignored.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.radial`.
## Plugin API: marker tabs
`app/plugin.ts`, `app/src/stores/modules/cot-tabs.ts`, `app/src/components/CloudTAK/CoTView.vue`,
`app/src/utils/route-tab.ts`
- The page of a marker (`/cot/:uid/:tab?`) is reached from the radial menu, a list, a search and a link, and had a fixed
  Details and Debug tab, so a plugin that understands a marker's data had no place to show it from all of them.
  `PluginAPI.cotTabs.add({ key, label, icon, component, match, position, default })` adds a tab to the markers `match`
  accepts (all without it) and `cotTabs.remove(key)` takes it away.
- `position: 'first'` puts the tab in front of Details, otherwise it goes after Debug. `default: true` opens it when the
  marker is opened without a tab in the URL, otherwise Details opens. The tab has its own URL, `/cot/<uid>/<key>`.
- The tab component is drawn in the page's content area and receives `feature`, `{ id, properties }`. A key must be lower
  case letters, digits and `-`, and `details`, `channels`, `debug` and `appearance` are refused. A plugin whose `match`
  throws is logged and left out.
- `useRouteTab` accepts a function for `fallback` so the default tab can depend on the marker. Other callers still pass a string.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.cotTabs`.
## Plugin API: drawing tools
`app/plugin.ts`, `app/src/stores/modules/draw-tools.ts`, `app/src/components/CloudTAK/DrawTools.vue`
- The Drawing Tools list is a fixed array in `DrawTools.vue`, so a plugin that places its own kind of marker had no entry
  point next to Draw Point. `PluginAPI.drawTools.add({ key, label, icon, action })` adds a tool after the app's own and
  `drawTools.remove(key)` takes it away. The search box filters plugin tools by label like the others.
- `action` runs when the tool is tapped, and one that throws is logged and breaks nothing else. A key is lower case letters,
  digits, `-` and `_`, and the keys of the app's own tools are refused.
- `DrawTools.vue` keeps the upstream array untouched and joins the plugin tools to it in a computed, so a sync that adds or
  reorders upstream tools still merges.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.drawTools`.
## Plugin API: placing a point
`app/plugin.ts`, `app/src/stores/modules/draw.ts`, `app/src/stores/modules/draw-point-build.spec.ts`
- The Draw Point tool saves a plain marker, so a plugin whose markers carry data of their own (a type, a callsign and
  detail elements) could not use the app's own tap-to-place flow. `PluginAPI.draw.placePoint({ icon, build })` starts the
  point tool, and when the user taps the map `build({ position, properties })` is called before the marker is saved.
  `creator` is who is placing it, `{ uid, callsign, type }`, as the app records the author of a marker it saves, for a plugin whose
  data names its author. What it returns, `{ properties, mission }`, is merged over the marker's properties, and `mission` is the GUID of a Data
  Sync to file it in (the marker's `origin`). `draw.cancel()` stops the tool without placing anything.
- A `build` that throws drops the point: it is taken off the map, nothing is saved and the tool stops. The page of the new
  marker opens afterwards, as for any drawn point.
- `DrawTool.start(mode, { icon, build })` takes the callback, and both ways a point is finished (the map's own finish
  event and the finish button) call `applyPointBuild` after `applyPointIcon`. The callback is cleared by every `start`.
  Dropping several points in a row is not offered while a callback is set (the toggle is hidden and `keepDropping` ignores it), because each marker needs its own answer.
- `placePoint({ at: [longitude, latitude], icon, build })` drops the point at a place the user already chose, such as the
  spot of a long press, without waiting for a tap. `DrawTool.placePointAt` builds the marker as the tap does, calls `build`,
  saves it and opens its page, and leaves nothing behind when `build` refuses.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.draw`.
## Plugin API: Data Syncs
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
- A plugin that files markers in a Data Sync had no way to know which ones the user has. `PluginAPI.missions.subscribed()`
  streams the Data Syncs the user is subscribed to as `{ guid, name, writable }`, sorted by name, and re-emits when a
  subscription is added or removed or its role changes. `writable` is `MISSION_WRITE` in the user's role.
  `missions.active()` is the GUID of the Data Sync the user made active, or undefined.
- Read only: a plugin cannot subscribe, unsubscribe or change the active Data Sync, and it still files markers with
  `feature.add(..., { mission })` or `draw.placePoint`.
- `missions.changes(tool)` streams `{ guid, name, tool }` each time the TAK Server announces that the content of a Mission
  with that tool changed (`t-x-m-c*`), for a plugin that shows such Missions. For `ExCheck` the `name` is the UID of the
  checklist. The worker (`atlas-connection.ts`) used to drop these announcements; it now posts `Mission_Change_Tool` on
  the `cloudtak` BroadcastChannel, and still shows no notification and stores nothing. Only Missions the user is
  subscribed to are announced and a missed announcement is not repeated, so a plugin keeps a timer as well. The change
  itself is not in the announcement.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.missions`.
## Plugin API: tabs on the page of a Data Sync
`app/plugin.ts`, `app/src/stores/modules/mission-tabs.ts`, `app/src/plugins/missions/{index.ts,MenuMission.vue,MissionPluginTab.vue}`,
`app/src/stores/modules/mission-tabs.spec.ts`, `app/src/test/plugin-api.spec.ts`
- `PluginAPI.missionTabs.add({ key, label, icon, component, match })` adds a tab after the app's own tabs on the page of a
  Data Sync, and `remove(key)` takes it off. It follows `cotTabs`: a key that is one of the app's tab names (`info`, `users`,
  `layers`, `contents`, `changes`, `logs`, `chats`, `ext`) or not safe in a URL is refused, a `match` that throws leaves the
  tab out, and the component is drawn with a `mission` prop `{ guid, name, tool }`.
- The tab is the route `/menu/missions/:mission/ext/:tab` (`home-menu-mission-plugin`), a child of the Data Sync route, which
  draws the component of the plugin whose key is `:tab`. The pills of the page take their label and icon from the plugin, and the
  tab labels collapse to icons by the number of tabs including these.
- The pills only show for a Data Sync the user is subscribed to, as before.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.missionTabs`.
## Plugin API: tabs on the page of an Event, and rows on the cards of the Event Board
`app/plugin.ts`, `app/src/stores/modules/{event-tabs,event-card-rows}.ts` and their spec,
`app/src/components/CloudTAK/CoreEntityView.vue`, `app/src/components/CloudTAK/util/StandardCoreEntity.vue` (and its spec),
`app/src/components/EventBoard/ViewBoard.vue`
- `PluginAPI.eventTabs.add({ key, label, icon, component, match })` adds a tab after the app's own tabs (Details, Timeline,
  Channels, Assignments, Forms) on the page of an Event, in the board's modal too. It follows `cotTabs`: a key that is the name of
  a tab of the app or not safe in a URL is refused and a `match` that throws leaves the tab out. The component is drawn with an
  `event` prop `{ id, name, active, metadata, missions, editable }`, where `editable` is whether the user may change the Event. The URL is
  `/event/<id>/<key>`.
- `PluginAPI.eventCardRows.add({ key, component, match })` adds a row below the line of an Event on its card on the Event Board.
  The component gets an `event` prop `{ id, name, active, metadata, missions }`. `StandardCoreEntity` has a new `footer` slot for it, drawn
  inside the card, and its line of icon, name and badges is now inside its own `div` (the markup of the other users of the
  component is unchanged). The list view of the board does not draw the rows.
- `missions` is the list of Data Syncs of the Event, `{ name, guid }` each, empty when it has none. Every place that gives a plugin an
  Event (tabs, sections, card rows, `count`, `match` and the rules of a Column) builds it with `extensionEvent()` in `event-tabs.ts`,
  so they all carry it. A plugin that must also run on an older CloudTAK treats a missing `missions` as an empty list.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself.
## Event Board columns: plugin settings and rules
`api/common/schema.ts`, `api/common/types.ts`, `api/migrations-fork/0000_board_column_metadata.sql` (+ journal),
`api/stateless/lib/control/board.ts`, `api/stateless/routes/core-event-board.ts`, `api/test/core-event-board.srv.test.ts`,
`api/derived-types.d.ts`, `app/plugin.ts`, `app/src/stores/modules/board-column-rules.ts` (+ spec), `app/src/utils/column-rules.ts`,
`app/src/components/EventBoard/{ColumnRuleDialog,EditColumnModal,ViewBoard,ViewList}.vue` (+ specs)
- **The only schema change of the fork so far:** `core_entity_board_column.metadata jsonb NOT NULL DEFAULT '{}'`, migration
  `0000_board_column_metadata` in `api/migrations-fork/` (`ADD COLUMN IF NOT EXISTS`; it was `0240` in upstream's journal until the v14.18.0 sync, see the migration note under "Notes for future syncs"). A Column response carries `metadata`, and `POST` and `PATCH
  /api/board/column` take it (at most 20 keys and 8 KB, and `PATCH` replaces the whole object, as the metadata of an Event does).
  Fork migrations need nothing on a sync: they have their own journal and table (see the migration note under "Notes for future syncs").
- `PluginAPI.boardColumnRules.add({ key, settings, check })` adds a rule. `settings` is drawn in the editor of a Column (a component
  with a `modelValue` that sends `update:modelValue`, undefined to remove it) and the setting is kept in the Column's metadata under
  `key`. `check({ event, from, to, setting })` is called when an Event is moved to a Column that has a setting for the rule, before the
  required Forms are asked for, and answers `{ title, component, props }` to refuse the move: the component is drawn in a dialog
  (`ColumnRuleDialog.vue`) with `event`, `column`, `from` and the props, and emits `close`. A `check` that throws allows the move.
- Moves are checked in `ViewBoard` (drag and drop, touch) and `ViewList` (the Column select). Nominating an Event is not checked.
  **The rule is only made by this app:** ATAK, WinTAK, other clients and the API are not stopped by it, unlike required Forms, which the
  server enforces.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself.
## Plugin API: a section in the Details of an Event, a count on a tab, and `refresh`
`app/plugin.ts`, `app/src/stores/modules/{event-sections,event-tabs}.ts` and their specs, `app/src/components/CloudTAK/CoreEntityView.vue`
- `PluginAPI.eventSections.add({ key, component, match })` adds a section to the Details tab of an Event, after the Data Syncs and
  before the External IDs, so a plugin's part is in the first thing seen on an Event and not only in a tab at the end of the row.
  The component is drawn with the same `event` prop as a tab (`{ id, name, active, metadata, editable }`). The host has a
  `PropertySection` (`util/PropertySection.vue`) that a plugin can use for the heading, the count and the buttons in the same style.
- `eventTabs.add({ ..., count })`: `count(event)` gives a number that the tab shows as a badge after its label, as the Timeline tab does.
  Nothing is shown for 0, and a `count` that throws leaves the badge out.
- Tabs and sections are also given a `refresh` function prop that makes the page read the Event again (`refreshEvent`). A plugin that
  changes the Event, such as its metadata, calls it so that the counts and the card of the board show the change at once.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself.
## Plugin API: the Event Board page runs plugins that have a board entry
`app/src/plugin-board.ts` and its spec, `app/src/pages/board/main.ts`, `app/plugin.ts` (`packages.channels`)
- The Event Board is its own page (`board.html`) with no map and no atlas worker, and it never started plugins, so the tabs, card
  rows and column rules that a plugin adds with `eventTabs`, `eventCardRows` and `boardColumnRules` were not there on it, only on the Event
  page inside the app.
- A plugin now takes part in the board page by having a file `board.ts` next to its `index.ts`, whose default export is a plugin as
  usual (`install(app, api)` and `enable()`). The page finds them at build time (`plugins/*/board.ts`), loads the plugin API only when
  there is one, and installs and enables each, leaving out one that fails. A plugin without a `board.ts` is not loaded on the page. The
  entry should add only what the board offers: there is no map and no menu.
- Without a worker, `PluginAPI.packages.channels()` reads the channels from the server (`GroupManager.list()`, as the worker does),
  and the announcements of `missions.changes` come only when the app is open in another tab of the browser, so a plugin reads on a timer.
- The board has no page for a plugin's own routes, and a new tab cannot open one either: the app sends an address it does not know to the map
  before the plugins have added their routes. So the ExCheck plugin opens a checklist in a dialog on the board and offers no link to the app.
## Plugin API: icons
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
- The images of an iconset are held in IndexedDB (`db.icon`) and drawn on the map from a sprite, so a plugin that shows
  the icons itself, in a palette, had no way to get one. `PluginAPI.icons.list(iconset)` returns the icons of an iconset
  as `{ name, path }` and `icons.url(name)` an object URL for the image, made once per icon and valid until the page is
  closed. `name` is `<iconset uid>:<path>`, the form a marker's `icon` property and `draw.placePoint` take.
- Read only, and only what is already on the device: an iconset that the map has not loaded gives an empty list.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.icons`.
## Plugin API: attachments
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
- A marker's pictures are files held by the server and listed by hash in `properties.attachments`, which the Attachments
  section of the marker page manages. A plugin that shows or adds pictures in its own page had no way to do the same.
  `PluginAPI.attachments.upload(file, { mission })` stores a file (`PUT /api/attachment`, and in a Data Sync when `mission` is
  given) and returns its `{ hash, ext, name }`. `list(hashes)` gives that for hashes, `url(hash)` an address with the user's
  token for an `<img>`, and `view(attachment)` opens the file in a floating pane.
- The plugin then adds the hash to the marker's `attachments` with `feature.add`.
- A feature that `PluginAPI.feature` reads from a Data Sync carries `mission`, the GUID of that Data Sync, so a plugin can store
  a file in the Data Sync the marker is in. A feature received live has no `mission`.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.attachments`.
## Plugin API: data packages
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
- The app shares markers as a data package (`PUT /api/marti/package`), which a plugin could not ask for. `PluginAPI.packages.download({
  name, features })` has the server make a private package of the markers, as CoTs with their detail elements and the files in
  their `attachments`, and saves it to the device as `<name>.zip` the way the app saves any download. It resolves with the number
  of markers.
- `packages.publish({ name, channels, features })` makes the same package and publishes it to channels, as the app's Create Data
  Package dialog does (`public: true` with `groups`): members of the channels find it in their Data Packages list. It resolves
  with the package's `uid`, which the app's Data Packages page opens at `/menu/packages/<uid>`. `packages.channels()` lists the
  channels to choose from, the active ones the user can send into, as that dialog does.
- A downloaded package is also stored on the TAK Server, as when the app shares one, and is not offered to anyone. It needs the server's
  connection to the TAK Server, so it does not work offline.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `api.packages`.
## Plugin API: who the user is
`app/plugin.ts`, `app/src/test/plugin-api.spec.ts`
- A plugin whose data names its author had the callsign (`profile.get('tak_callsign')`) but not the uid, which the app records
  as the creator of the markers it saves. `PluginAPI.profile.creator()` gives `{ uid, callsign, type }`, the same values as
  `draw.placePoint`'s `creator`, for a plugin that adds to an existing marker rather than placing a new one.
- Not on the published `@tak-ps/cloudtak` types, so a plugin types it itself. A host without it has no `profile.creator`.
---
## WASP plugin (cloudtak-plugin-wasp)
`cdk/cdk.json`, `docs/DEPLOYMENT_GUIDE.md`
The WASP reports are a plugin in their own repository, `TAK-NZ/cloudtak-plugin-wasp` (AGPL-3.0), compiled into the
web bundle through `webPlugins` like the rubbersheet, weather and SAR plugins. It was first delivered as a runtime
plugin bundle uploaded under Admin -> Plugins, which is not used any more. The repo holds the plugin only: no artwork, and
no change to the app. Everything it needs from CloudTAK is in this fork, in the sections above: the detail
extensions, and the plugin API for Data Sync features, radial and place menus, marker tabs, drawing tools, `placePoint`,
Data Sync writes, `packages`, `attachments`, `icons` and `profile.creator`. It adds no dependency to `app/package.json`:
`vue`, `vue-router`, `@tak-ps/vue-tabler`, `@tabler/icons-vue` and `maplibre-gl` are in it already.
- **On a sync:** keep the URL in both `webPlugins` strings. If a hook above changes, the plugin's `lib/host.ts` is the only
  place that reaches for the optional ones, and it checks that each exists before it uses it.
- **Image build:** the plugin must pass the app's `eslint` and `vue-tsc` or the image build fails. It does, and
  `vite build` with the plugin linked in produces a bundle that contains it.
## Flood Hub plugin (cloudtak-plugin-floodhub)
`api/common/detail-extensions.ts`, `api/test/detail-extensions.test.ts`, `cdk/cdk.json`, `docs/DEPLOYMENT_GUIDE.md`
The Flood tab on the marker page of a Google Flood Hub gauge is a plugin in its own repository,
`TAK-NZ/cloudtak-plugin-floodhub` (AGPL-3.0), compiled into the web bundle through `webPlugins` like the WASP plugin. The
markers come from `etl-floodhub`, which adds the forecast as a `<floodhub version="1">` detail element (thresholds and one
`period` per forecast day). The plugin reads it from `properties.extensions.floodhub` and draws the chart, so it does not
parse the remarks. The element is described in the plugin's README.
- The fork's part is one word: `floodhub` in `EXTENSION_ELEMENTS`, so that the element is carried in both directions within the
  size and depth limits (a gauge's element is about 2 KB). Without it the browser never receives the element, and the plugin has
  no tab to show. `api/test/detail-extensions.test.ts` has a round trip of a gauge feature.
- It uses the marker tabs (`cotTabs`) of the fork's plugin API and nothing else. It adds no dependency to `app/package.json`.
- **On a sync:** keep `floodhub` in `EXTENSION_ELEMENTS`, and the URL in both `webPlugins` strings. If upstream carries every
  element instead of a list (see the WASP merge notes above), the plugin keeps working.
- **Image build:** the plugin must pass the app's `eslint` and `vue-tsc`, or the image build fails.
---
## Avalanche plugin (cloudtak-plugin-avalanche)
`api/common/detail-extensions.ts`, `api/test/detail-extensions.test.ts`, `cdk/cdk.json`, `docs/DEPLOYMENT_GUIDE.md`
The Avalanche tab on the marker page of a region of the NZ Avalanche Advisory is a plugin in its own repository,
`TAK-NZ/cloudtak-plugin-avalanche` (AGPL-3.0), compiled into the web bundle through `webPlugins` like the WASP and Flood Hub
plugins. The markers come from `etl-avalanche`, which adds the forecast as an `<avalanche version="1">` detail element to the
icon point of each region (the danger of each elevation band, the avalanche problems with their aspects, the confidence and the
conditions, as plain text). The plugin reads it from `properties.extensions.avalanche`. The element is described in the plugin's
README.
- The fork's part is one word: `avalanche` in `EXTENSION_ELEMENTS`, so that the element is carried in both directions within the
  size and depth limits (an element is 1 to 6 KB, the ETL limits each text to 4000 characters). Unlike the Flood Hub element it
  holds text, and `api/test/detail-extensions.test.ts` has a round trip with line breaks, quotes, `<`, `&` and a macron.
- It uses the marker tabs (`cotTabs`) of the fork's plugin API and nothing else. It adds no dependency to `app/package.json`.
- **On a sync:** keep `avalanche` in `EXTENSION_ELEMENTS`, and the URL in both `webPlugins` strings.
- **Image build:** the plugin must pass the app's `eslint` and `vue-tsc`, or the image build fails.
---
## CAP-NZ plugin (cloudtak-plugin-capnz)
`api/common/detail-extensions.ts`, `api/test/detail-extensions.test.ts`, `cdk/cdk.json`, `docs/DEPLOYMENT_GUIDE.md`
The Alert tab on the marker page of a CAP-NZ alert is a plugin in its own repository, `TAK-NZ/cloudtak-plugin-capnz` (AGPL-3.0),
compiled into the web bundle through `webPlugins` like the WASP, Flood Hub and Avalanche plugins. The markers come from
`etl-capnz`, which adds the alert as a `<cap version="1">` detail element to the centre point of each polygon: every `<info>`
block of the alert (so every language, or part of an event) with its texts as the publisher wrote them, the times, urgency,
severity and certainty, the colour, the area names, what the alert replaces, whether it is high priority under CAP-NZ, and whether
its signature matches. The plugin reads it from `properties.extensions.cap`. The element is described in the
plugin's README.
- The fork's part is one word: `cap` in `EXTENSION_ELEMENTS`, so that the element is carried in both directions within the size
  and depth limits (an element is 1 to 3 KB for the alerts that were measured, and the ETL limits each text to 20000
  characters). `api/test/detail-extensions.test.ts` has a round trip of an alert with two languages, line breaks, quotes, `<`,
  `&` and a macron.
- The signature of an alert is checked in the ETL, which has the alert as it arrived (the browser never has it), and the tab says
  the result in a line: it matches, it matches but the certificate was out of date when the alert was sent, or it could not be
  checked. An alert that is not signed has no line. A signature that does not match is an amber notice above the alert, and the
  alert is still shown. Nothing is trusted by key: MetService's certificate is self-signed with no published way to check it, and
  it let it lapse for more than six months in 2022, so a match says the alert is as it was signed and not who signed it.
- It uses the marker tabs (`cotTabs`) of the fork's plugin API and nothing else. It adds no dependency to `app/package.json`.
- **On a sync:** keep `cap` in `EXTENSION_ELEMENTS`, and the URL in both `webPlugins` strings.
- **Image build:** the plugin must pass the app's `eslint` and `vue-tsc`, or the image build fails.
## ExCheck plugin (cloudtak-plugin-excheck)
`cdk/cdk.json`, `docs/DEPLOYMENT_GUIDE.md`
Execution checklists (ExCheck) are a plugin in their own repository, `TAK-NZ/cloudtak-plugin-excheck` (AGPL-3.0), compiled
into the web bundle through `webPlugins`, in the `dev-test` and the `prod` list (the Android and iOS workflows read the `prod` list, so the apps have it too). Tracked in TAK-NZ/CloudTAK#319. It talks to the ExCheck relay in this fork
(`/api/marti/excheck`, see "ExCheck relay" above), so the checklists are those of the TAK Server and ATAK and WinTAK work on the
same ones. It adds no dependency to `app/package.json`.
- **What it has:** a Checklists menu entry with the active checklists (progress, overdue) and the templates; a checklist to work
  through (tick, reopen, notes, editable columns, filters, phase headings, due times with a countdown, a time after the start
  read from RelativeTime columns); start from a template, optionally in a Data Sync; link and unlink a Data Sync; a template editor
  (a large window with tabs and a task grid on a desktop, a page on a phone); upload a template as CSV; download a record or a template as CSV; stop a checklist (it offers
  the record first). A task cannot be added to a running checklist: the TAK Server stores it without linking it, so it is never
  listed.
- **Updates:** the app tells the plugin when the TAK Server announces a change in a checklist (`api.missions.changes('ExCheck')`), and
  the plugin reads that checklist at once. A timer stays as a fallback.
- **Where it shows up:** a Checklists tab on the page of a Data Sync (`api.missionTabs`), a Checklists tab on the page of an Event and
  a progress row on its card on the board (`api.eventTabs`, `api.eventCardRows`), and a rule on Event Board Columns that an Event
  moves there only when its checklists are complete (`api.boardColumnRules`). The link between an Event and its checklists is the
  Event's `metadata.excheck.checklists`.
- **Saving a task:** the TAK Server keeps the whole task as sent and the last write wins, so the plugin reads the task first and
  sends nothing when someone else changed it since it was loaded. It refreshes the task and says so. When the TAK Server answers a
  save with 404 (it does so when it cannot notify the Data Sync the checklist is linked to, after it has stored the task), the task
  is read again and a change that was stored is kept.
- **Mission changes of a checklist:** a checklist is a Mission with tool `ExCheck`, and the user is subscribed to the ones they start, so
  the TAK Server announces every task change to their connection. `workers/atlas-connection.ts` shows no "File Added" notification and
  does not refresh a Data Sync for them, and hands them to the plugin as `Mission_Change_Tool`.
- **Only in the dev-test list:** `webPlugins` of `dev-test` lists it, `prod` does not, until it has been tried against ATAK and
  WinTAK. **On a sync:** keep the URL in the `dev-test` string.
- **Image build:** the plugin must pass the app's `eslint` and `vue-tsc` or the image build fails. It does.
---
## Time display: time zone, clock and one formatter (TAK-NZ#323, stage 1)
`app/src/time.ts`, `app/src/utils/time-settings.ts`, `app/src/components/util/Time.vue`, `api/common/time-zone.ts`,
`api/common/enums.ts`, `api/common/types.ts`, `api/common/defaults.ts`, `api/stateless/lib/control/profile.ts`,
`api/stateless/lib/control/user.ts`, `api/stateless/routes/profile.ts`, `api/stateless/routes/config.ts`,
`app/src/plugins/settings/MenuSettingsDisplay.vue`, `app/src/components/Admin/AdminConfig/ConfigDisplay.vue`,
`api/derived-types.d.ts`, `app/plugin.ts`, `app/src/time-zone-countries.ts`, `scripts/generate-time-zone-countries.mjs`
CloudTAK showed times in many formats and mostly without a time zone. This is the first stage of one formatter for all of them,
and the settings it reads. It changes no screen that shows a time yet: the screens move over in later stages.
- **`formatTime(input, { style, timeZone, clock })` in `app/src/time.ts`** is the one place that turns a moment into text. Styles:
  `full` (`2026-12-13 21:24 NZDT`: year first, zone always named), `short` (`21:24` today, `13 Dec 21:24`, `13 Dec 2025 21:24`),
  `relative` (`timediff.ts`) and `iso` (UTC, with a `Z`). `formatTimeTitle` adds the same moment in UTC for a tooltip. It reads
  no setting itself. `components/util/Time.vue` and `utils/time-settings.ts` (`useTimeSettings`, which follows the profile stored
  on the device) bind it to the settings.
- **Zone names (`NZDT`, `CST`) do not depend on the device's language.** A browser has the short name of a zone only in the
  languages of the country that uses it (`en-NZ` knows `NZDT`, `en-US` knows `CST` for Chicago) and writes `GMT+13` in the others.
  Chrome also ignores the language list in its settings: `Intl`'s default locale is the display language, `en-GB` for English
  (New Zealand), which has no name for Auckland. `zoneLabel` therefore asks for the name in `en-<country of the zone>`, with the
  country from `app/src/time-zone-countries.ts`, then in the device's language, then the offset. A zone that no country uses
  with a short name (Dhaka, Havana) shows `GMT+6`. `time-zone-countries.ts` is generated from the tz database's `zone.tab` by
  `node scripts/generate-time-zone-countries.mjs`; run it again when the zone list changes (a test fails when the browser lists
  a zone the table lacks). It follows into the plugins through `api.time`.
- **Two settings, `display::time_zone` and `display::clock`.** Time zone: `Device Default`, `UTC` or a named zone such as
  `Pacific/Auckland`. Clock: `Device Default`, `12 Hour` or `24 Hour`. No database change: the profile settings are key and value
  rows (`profile_settings`), and the organisation default is a key in the `settings` table, as for the other `display::*` keys.
- **They follow the organisation until the user chooses.** Unlike the other display settings, which are copied into a new
  user's profile once ("New User Defaults"), a time zone or clock the user never chose is read from the organisation's setting
  every time (`ProfileControl.from`), so a default that is set later reaches everyone who has not chosen. For that,
  `ProfileControl.generate` and `UserControl.generate` do not write these two keys (`ORGANISATION_DEFAULT_KEYS`), and the
  Display Preferences page sends one only when the user changed it (`withoutUnchangedTimeSettings`), because the page shows the
  value that applies, which would otherwise be saved as the user's own choice.
- **Validation.** `PATCH /api/profile` and `PUT /api/config` refuse a time zone the server does not know (`isTimeZone`).
  `GET /api/config/display` returns `time_zone` and `clock` with their options (every zone the server knows).
- **Screens.** Settings, Display Preferences has Time Zone and Clock, with an example of how a time looks. Admin, Config, Display
  has a Time group.
- **Stages 2 to 4: every time goes through it.** The ten screens that used `TablerEpoch` use `Time.vue` (prop `format`, not `style`,
  which Vue reserves). Every `toLocaleString`, `toLocaleDateString` and `toLocaleTimeString` that wrote a date or a time (about
  thirty places: admin tables, sessions, passkeys, the Event timeline, history and trail spans, chat, packages, Data Sync pages)
  uses `formatTime`, `useFormatTime` or `formatWithSettings`. Three more styles serve them: `date` (`2026-12-13`), `time` (`21:24`)
  and `day` (`13 Dec`). Not changed: number formatting, the Sun and Tides panels (they show the time of the place they ask about),
  the Weather panel, payloads and CoT times (ISO, UTC), and the `datetime-local` inputs, which are always in the device's zone.
  The default names that began with the UTC date (Data Sync package, GeoJSON import) use the zone of the settings.
- **Plugins: `PluginAPI.time.format(input, format?)`** (`app/plugin.ts`) gives a plugin the same formatter and the same settings. A plugin
  checks that `api.time` exists and keeps its own formatting otherwise, so it also works on a CloudTAK without it and can be
  published before this change reaches the app. The ExCheck, WASP, Flood Hub, CAP-NZ and Avalanche
  plugins use it. The Weather plugin has a time zone setting of its own (New Zealand, UTC or this device) for its timeline, and keeps it.
- **Lint rule (`app/eslint.config.js`).** In `src/` (not the plugins, which the image build lints with the same configuration)
  `no-restricted-syntax` and `vue/no-restricted-syntax` refuse `.toLocaleDateString()`, `.toLocaleTimeString()` and
  `new Date(...).toLocaleString()`, and `no-restricted-imports` refuses `TablerEpoch`. A `toLocaleString()` on a variable is not
  caught, because that is also how numbers are formatted. **On a sync:** upstream code that uses these fails the lint; convert it.
- **On a sync:** `api/derived-types.d.ts` was edited by hand for the new fields (regenerating it gives a large diff); keep them
  if the file is regenerated from a server that has this change. If upstream adds time settings of its own (dfpc-coe/CloudTAK#2156),
  prefer theirs and move these keys over.

## Zoom To on a CoT goes closer each time
`app/src/utils/zoom-steps.ts` (+ spec), `app/src/components/CloudTAK/CoTView.vue`
- Zoom To on a point CoT goes to zoom 16 (or the CoT's own `minzoom`), as upstream does. Pressed again while the map is still on
  the CoT (it is within 40 px of the middle of the map) it goes to 18, then 20, and stays at 20. If the map has been moved away it
  starts again at 16. The next level is the one above the zoom the map is at, so a zoom set by hand counts. The button calls the
  map from `CoTView.vue` for a point. A line or an area still goes through `cot.flyTo()` and is fitted in the view.
- The Zoom To of the Event, the device and the feature viewer (`MenuFeatView.vue`) are unchanged.

## Markers in video (stages 1 to 4)

Upstream feature request: dfpc-coe/CloudTAK#2228. It builds on video on the map, which is upstream's since v14.23.0
(dfpc-coe/CloudTAK#2233).

- **Show markers** in the video window draws the map's points over the picture, with their icons and callsigns, and an
  arrow on the edge for those just outside it. It needs WebRTC playback of a stream with MISB 0601 KLV.
- `components/util/video/camera.ts` is the camera model: aimed at the frame centre, horizon level, ground level with
  that centre. The camera's height comes from the slant range (tag 21, now parsed in `klv.ts`), because a sample feed
  sends a frame centre elevation (tag 25) below sea level.
- A sensor works out the frame centre from a ground height it assumes. `components/util/video/ground.ts` reads the
  terrain under the line from the camera to that centre, and where the height there is more than 60 m from the implied
  one (40 m to switch back) it moves the centre along the line to where it meets the terrain. It needs no gimbal angle
  tags, and it also moves the video drawn on the map. The terrain is asked for only while markers are shown or the
  video is on the map. It comes from `POST /api/search/terrain/profile` (`getElevationProfile()` in
  `api/stateless/lib/terrain.ts`), which uses the server's terrain basemap.
- A bar under the picture warns when telemetry stops (markers hidden), when the line of sight meets no ground (markers
  hidden), and when there is no terrain to check against (markers shown, possibly far out).
- Telemetry alone can put markers about 10% of the picture width out. **Align markers** holds the frame still and the
  viewer drags until one marker sits on its object. The correction is two angles seen from the camera, so it holds as
  the camera zooms. It also moves the video drawn on the map, is private to the viewer, and lasts as long as the video
  window. One drag cannot correct rotation or zoom errors.
- **No marker in view** lines up by two taps: a spot in the picture, then the same spot on the map. The map tap is caught
  before MapLibre sees it (`components/util/video/map-tap.ts`), so nothing else reacts to it. On a phone the video
  window shrinks for that tap (the `peek` prop of `FloatingPane.vue`).
- A point looks as it does on the map: `components/util/video/marker-look.ts` picks the icon image or dot colour
  (following the point layers of `utils/styles.ts`), and `marker-images.ts` reads the image from the map. Icons are at
  most 32 px, shrink in a narrow picture, and are see-through while aligning.
- The database worker finds the points (`inView()` in `workers/atlas-database.ts`). Hidden markers and folders are
  left out, as are aircraft drawn at their height, which are not on the ground the model assumes.
- A point is marked only within `markerRange()` (`camera.ts`): three times the distance to the frame centre, at least
  5 km, and never past the horizon. A marker within that range but behind a hill is still drawn.
- On a sync, keep `slantRange` and the exported `PLACEHOLDER_PLATFORMS` in `klv.ts`, the `overlay` slot and the
  `video-player__stage` class in `VideoPlayer.vue`, and in `FloatingVideo.vue` the two buttons, the slot content, the
  `video-container__stage` wrapper with the align bar, and the `place` option given to `useVideoOnMap()`, plus the `peek`
  prop and its styles in `FloatingPane.vue`. For the ground height keep the profile route, `markers.grounded()` ahead
  of `footprint()` in that `place` option, and the `warning` prop of `VideoAlignBar.vue`.
- **On the Video Wall** each video has its own Show markers button, remembered in the browser. The wall is a tab with
  no map, so `components/util/video/wall-markers.ts` asks an open map tab of the same browser over a
  `BroadcastChannel` for the points in view and the pictures of their icons; `find-on-map.ts` is the one place which
  decides what the map shows. With no map tab the video plays on and a bar says to open the map. The wall has no
  Align markers. On a sync keep `VideoWall/Tile.vue`, `answerVideoWall()` in `CloudTAK/Map.vue`, the `find`
  argument of `useVideoMarkers()` and the `images` prop of `VideoMarkers.vue`.
- **Markers move with the picture.** Video and telemetry travel apart, so markers moved by a timer stall on some frames
  and jump two on others. `use-video-markers.ts` follows the video's frame callback and places them by the telemetry
  which had arrived when the frame did, interpolated between packets (`telemetry-history.ts`). Where frames do not say
  when they arrived, or stop, telemetry is applied on arrival plus the delay, as before.

## Video on phones

- **The window fits the picture** on a phone held upright, rather than filling the screen (the `fit` prop of
  `FloatingPane.vue`; the shape comes from the video element).
- **Full screen** is a button in the video window. It is part of the app (the `fullscreen` prop of `FloatingPane.vue` and
  `videoFullscreen` in `stores/float.ts`), because Capacitor's Android web view refuses the browser's own, so the
  player's full screen button is hidden on phones (`hideFullscreen` of `VideoPlayer.vue`). It follows the way the phone
  is held, hides the status bar, and Android's back button leaves it (`App.vue`).
- **Two fingers zoom** the full screen picture, up to 5 times (`components/util/video/pinch-zoom.ts`). Only the `video`
  element is scaled, so the player's controls stay put, and `VideoMarkers.vue` is told to measure again (`view`).
  Zooming is off while markers are being lined up.
- **Show on map** closes the menu or details the video was opened from. On a landscape phone the bar of the video on
  the map sits at the bottom, between the GPS panel and the map's attribution.
- The protocol label (WebRTC, HLS) is not shown on a phone: it covered the date and time a drone burns into the picture.
- **The screen stays on** while a phone or tablet has a video playing, whatever the wake lock preference.
  `wakeLock.hold()` in `stores/device/wake-lock.ts` does this; Go Live holds it the same way, so closing a video cannot
  let the screen sleep under a live stream. On a sync keep `livestream.ts` using `hold()`.

- **Video on the map itself is upstream's** since v14.23.0, including **Show on map** closing the menu on a phone and the
  camera's source type icon. The fork's additions to it are the `place` option of `utils/video-on-map.ts` (and `liveMap`
  in what it returns), through which `FloatingVideo.vue` stands the footprint on the terrain and moves it by the viewer's
  alignment, and the `hasStyle()` checks in `lib/video-map.ts` (lost WebGL context). The 200 ms limit is on the map only:
  `FloatingVideo.vue` hands every packet to the markers first.

## Connection certificate downloads

- **The truststore of an External Integration holds the Root CA.** node-tak's `Credentials.generate()` keeps only `ca0`
  and `ca1` of TAK Server's enrolment response, which with an Enrollment, Intermediate and Root CA drops the Root, and
  software which checks the whole chain then rejects the server. `withRootCA()` in
  `api/stateless/lib/certificate.ts` reads the chain the server presents and adds the Root which signed a CA already
  held. `GET /api/connection/:connectionid/auth` calls it for `type=truststore`.
- **Both downloaded files use OpenSSL's current format** (AES-256, SHA-256 MAC): `certificate.ts` does not pass
  upstream's `-legacy`, which encrypts the certificates with RC2-40 so that OpenSSL 3 does not open them by default.
  Software too old to read AES-256 has to have the file converted.

---

## Custom roles (TAK-NZ/tak-infra#308)

`api/common/custom-roles.ts`, `api/config/roles.json`, `app/src/components/CloudTAK/util/RoleSelect.vue`

Users pick a built-in TAK role or a role from an ATAK role file. `api/config/roles.json` is a copy of
`cims-roles.json` in tak-infra, which is the master copy (ATAK devices get it in their device profile);
`CLOUDTAK_ROLES_FILE` points at another file. `GET /api/config/roles` serves it to the app.

- `tak_role` keeps the built-in role (the custom role's `fallback`) and `tak_custom_role` its name, so
  code expecting a built-in role is unaffected. Setting a built-in role alone clears the custom one.
- CoT carries `exrole` (name) and `abbr` (letters) on `<__group>`, as ATAK's `GroupDetailHandler` writes them.
  `customRole` and `customRoleAbbreviation` are only ATAK's internal names for the same values. node-cot (up to
  14.72.0) lists those instead and removes `exrole` and `abbr` in `from_geojson`, so `featureToCot()` writes them
  back, leaving out one which is empty or longer than 64 characters. Send a user's position through
  `featureToCot()`. Drop the write-back once node-cot knows the two names.
- `takRole` from Authentik is only the first-login default and is never locked.

## Drone video relay (TAK-NZ/CloudTAK#440)

`app/src-cap/video-relay/` (all ours), `app/src/stores/video-relay.ts`, `app/src/plugins/videos/MenuVideosRelay.vue`,
`app/src/components/util/QrScanner.vue`, `api/stateless/routes/video-drone.ts`, `api/stateless/lib/video-drone.ts`

The Android and iOS apps pull a drone controller's RTSP stream on the local network and send it to a video lease as
encrypted SRT, using the lease routes.

- **Two kinds of source.** MPEG-TS over RTSP (Skydio) is passed through untouched, so that KLV stays as it is. H.264 as a
  track of its own (DJI) is put into MPEG-TS by `go/remux.go` without encoding it again, and a separate KLV track (RFC 6597)
  goes with it as asynchronous KLV. Audio is left out. Other video codecs, H.265 included, are refused.
- **DJI is untested on hardware.** A controller's address carries a user name and password, like
  `rtsp://name:password@<controller>:8554/streaming/live/1`; the live screen leaves them out.

- **Existing leases:** hosted ones the user owns, or shared with a channel they can send to. An expired one is
  renewed for 12 hours on start, and it is never removed on stop. `VideoLeaseModal.vue` has the button
  "Relay a drone into this lease" behind a `canRelay` prop, which `MenuVideos.vue` sets.
- **Two phones on one lease:** the media server gives the path to whoever published last, so two relays would take it
  from each other for ever. The one which was there first gives way (`yielding` in `go/relay.go`): it stops sending,
  and the app says so and ends the relay without removing the lease.

- **Drone marker** (`POST /api/video/lease/:lease/drone`, the one new route). The relay reads MISB 0601 from the
  stream (`go/misb.go`) and posts position fields about once a second, natively, so that it works with the screen off.
  The server builds an `a-f-A-M-H-Q` marker with the lease's read link and a field of view, addresses it to the
  lease's channel only, and sends it over the caller's own TAK connection. Height above sea level is converted with
  EGM96 (`egm96-universal`). No course is set, because maps turn a symbol by it. What the route looked up is cached
  for 30 seconds.

- The relay is Go (`go/relay.go`), built by `go/build-android.sh`, which Gradle runs. **Every Android build needs Go
  and an NDK.** `go test ./...` in that folder tests it.
- It runs in a foreground service in its own process (`:relay`) and reports by broadcast, so the app's process never
  loads the Go code.
- Android and iOS. The button shows where the plugin exists, so an older installed app that gets a newer web
  bundle does not offer it.
- **iOS** (`ios/Sources/VideoRelayPlugin`): the relay runs in the app's process, and `RelayController` holds a location
  session so that iOS does not suspend the app. **Linking Go changes the app's working directory at launch, which
  leaves Capacitor's web view blank** (ionic-team/capacitor#6974): the plugin's `load()` puts it back. Do not remove
  that call. `go/build-ios.sh` builds `ios/Relay.xcframework`, which **Xcode does
  not do by itself**: run it before opening the project. The app's `Info.plist` describes local network and camera use.
- **Touched upstream files, to check on a sync:** `plugins/videos/index.ts` and `MenuVideos.vue` (route, map control,
  button), `stores/sharing.ts` (pause stops the relay), `stores/app.ts` (sign out stops it, a renewed token is passed to it), `plugins/videos/livestream.ts`
  (no Go Live while the relay uses the position, as a position carries one video), `components/CloudTAK/Map.vue` (picks a relay up after
  a restart), `plugins/index.spec.ts` (control order) and `android/app/build.gradle` (compressed native libraries).

## Upstream v14.25.0: feature actions, CoT sections and Query panels
`app/src/components/CloudTAK/CoTView.vue`, `api/common/circular-error.ts`
- The sections of the Details tab are keyed by marker and section. Upstream keys them by section only, so a section
  was reused for the next marker, and attachments still being fetched for one could be written to another
  (`CoTView.sections.spec.ts`). Sent upstream as dfpc-coe/CloudTAK#2265; drop this when it is merged.
- `plugins/cot/PropertyAttachments.vue` applies only the answer to its latest request, so a file removed elsewhere is not
  written back. Also in dfpc-coe/CloudTAK#2265, in upstream's shorter version of the component.
- node-cot 14.72.0 copies `properties.ce` into `<point ce>` as given. `setCircularError()` still runs for the user's own
  position, and now writes 9999999 for 0 or a negative number. dfpc-coe/CloudTAK#2266 fixes this upstream where the
  value enters; once merged, `circular-error.ts` can go.
## Turning off "Broadcast to All Users"

`app/src/components/CloudTAK/util/Share.vue`, `api/common/types.ts`, `api/common/defaults.ts`, `cdk/lib/constructs/cloudtak-api.ts`

- `cloudtak.enableBroadcastToAll` in `cdk.json` (`-c enableBroadcastToAll=true|false`; `dev-test` true, `prod` false,
  unset on). CDK writes it to the `share::broadcast` setting on every start (`CLOUDTAK_Config_share_broadcast`), and any
  signed-in user can read it. An edit made through `/api/config` does not outlive a restart.
- When false, the share dialog has no "Broadcast to All Users" button. It is the only place the app offers one.
- It prevents accidents and is not a security control: the API still accepts a broadcast, every Channel can still be
  selected in the same dialog, and the All Chat Rooms chat still reaches everyone.

## Nautical miles and knots

`api/common/enums.ts`, `app/src/utils/nautical.ts`

- `Profile_Distance` has `nautical mile` and `Profile_Speed` has `knots`, for users and as server defaults. Upstream has
  neither. The profile is stored as text, so there is no migration.
- Distances follow it in `LineLength.vue`, `PropertyDistance.vue`, `PropertyProfile.vue`, `Navigating.vue`, `Tides.vue`
  and the map scale bar (`stores/map.ts`, which renames MapLibre's "nm" to "NM"). Speeds in `PropertySpeed.vue`,
  `GPSPanel.vue` and `Navigating.vue`. A new place which formats a distance or speed needs both.
- GPS accuracy stays in metres with nautical miles. Altitude and area keep their own settings.
- `MenuFeatView.vue` passes the profile's distance unit to `LineLength`, which showed miles there whatever was chosen.
- `Navigating.vue` showed mph with the speed unit m/s. Upstream has the same bug.
- `api/test/db.ts` drops a finished test process's database with `IF EXISTS`; without it a run failed now and then with
  `database ... does not exist`. Upstream has the same race.
- An app built before this cannot show the values: its radius and distance fields fail on `nautical mile`, and its speed
  fields read `UNKNOWN` for `knots`.

## Notes for future syncs

1. **Regenerate `api/derived-types.d.ts`** after the new API is live, then commit
   it on the sync branch before merging:
   ```bash
   cd api && npx openapi-typescript https://map.test.tak.nz/api/swagger --output derived-types.d.ts && cd ..
   ```
   It tends to be several versions stale between syncs. `tasks/events` no longer
   has its own copy — upstream removed that file at v13.70.0.

2. **Check for orphaned migrations** before upgrading an environment:
   ```bash
   MIGRATIONS_JOURNAL=<journal for the target version> node scripts/check-migrations.mjs
   ```

4. **Check what upstream dropped from `api/package.json`.** A removed dependency merges
   cleanly even when we still import it. v14.0.0 dropped `pem` and `@types/pem` (used by
   `api/common/admin-cert.ts` and `authentik-provider.ts`) and `proj4` (used by
   `api/common/coordinate-systems.ts`), and `@types/tz-lookup`. All were put back. `tsc --noEmit`
   catches it.
5. **Check renamed constants in code we added next to upstream's.** `SVG_RENDER_WIDTH` became
   `SVG_RENDER_SIZE` in `icons.ts`, and our raster resize still used the old name. Only
   `npm run check` (vue-tsc) finds that.
6. **Fork migrations live in `api/migrations-fork/`, apart from upstream's journal.** Until v14.18.0 ours were in
   `api/migrations/` (0240 and 0241) and collided with upstream's, which added `0240_scim_group`, `0241_profile_overlay_id_integer` and
   `0242_core_blob`. Drizzle skips a journal entry whose `when` is not above the newest `created_at` in its table, so a fork entry
   and an upstream entry in one journal can hide each other with no error. Now `api/common/config.ts` runs `migrations-fork/` right after
   upstream's, tracked in `drizzle.__drizzle_migrations_fork`. Numbering and timestamps are independent, a sync never touches the folder
   and `api/migrations/` stays equal to upstream's except for the one edit below. Write fork SQL by hand (`IF NOT EXISTS`, safe to run twice)
   and never `drizzle-kit generate` a fork change. See `api/migrations-fork/README.md`.
   **One edit in upstream's journal must stay:** the `when` of `0240_scim_group` is `1797150000000` instead of upstream's `1797086512473`.
   Test had recorded our old 0241 in the main table (`1797149131351`), so upstream's older timestamp would have been skipped for good
   and `scim_group` never created. The new value is above that and below upstream's next entry (`1797381158427`). After a sync, compare
   `git diff vendor/upstream -- api/migrations/meta/_journal.json`: that is the only line that should differ.
   Audit an environment with `scripts/check-migrations.mjs` (and again with `MIGRATIONS_TABLE=__drizzle_migrations_fork` and
   `MIGRATIONS_JOURNAL=api/migrations-fork/meta/_journal.json`). `api/package.json` `build` also copies `migrations-fork/` to `dist/`.
7. **The sign in form lives in `LoginBox.vue` since v14.18.0** (shared by the login page and the certificate renewal modal), and since
   v14.20.0 it is upstream's file with ours on top (see "In-app OIDC login"). `login-config.ts`, `defaults.ts` and `types.ts` carry upstream's
   `oidc::*` settings again, and `LoginBox.spec.ts` mocks `oidc` on `loginConfig`. Upstream's certificate prompt (`GET`/`POST /api/login/certificate`,
   `CertificateRenewalModal.vue`) asks for a password, which an SSO session does not have, so `certificateStatus()` in
   `api/stateless/lib/user/session.ts` first calls `renewCertificateAutomatically()` (see "Certificate lifecycle", which also covers locked
   accounts and revoked certificates). The modal only appears when that could not renew; an SSO session then gets "Renew with SSO".
8. **`ContactManager` keeps its own sync and `liveList` on top of upstream's base interface** (`app/src/base/contact.ts`).
   Upstream's `sync(opts)` clears `db.contact` and stores the server list; ours only updates contacts that are already stored
   (they arrive through live CoT presence), carries `lastSeen` over, skips the user (`selfUid`) and never lists a contact the
   server knows alone. It takes upstream's `coalesce()` and `maxAge`, so `sync({ selfUid })` replaces `sync(selfUid)`.
   The `liveList()` override never syncs, because the base one calls `list()` and so hydrates. After a sync check that
   `contact.ts` still has both.
9. **Icons and sprites are stored as bytes since v14.19.1** (`DBIconRow`, `DBSprite.image: ArrayBuffer`, `Icon.migrate()`, `Sprite.bytes()`).
   The fork's own `stores/modules/sprite-cache.ts` (external sprite sheets) keeps the same rule, and still reads a sheet an earlier release stored as a
   Blob (`bytesOf`); `plugin.ts` (`icons.url`) builds the Blob from the row. `stores/modules/icons.ts` keeps the fork's map-pin and course-arrow
   fallbacks on top of upstream's `ImageData` ones (`getMapPinFallbackImage`), and the canvas stub of `icons.spec.ts` has `getImageData`.
10. **Images of the API are requested with the token in a header since v14.22.0** (`AuthImage.vue`, `fetchImage()`), and upstream removed the
   token from the URLs. Fork code next to them must not rely on it: `utils/photo-location.ts` fetches a Data Sync photo with `fetchImage()`,
   and `PropertyAttachments.vue` shows a photo that is not sent yet with a plain `<img>`, because `AuthImage` cannot load a `blob:` URL.
11. **A wipe upstream adds covers upstream's storage only.** `destroySession()` also calls `clearOfflinePacks()` for the basemap packs.
3. **Keep the paths in this document current.** It is keyed by real paths, and
   upstream restructures directories — that is precisely what invalidated the
   patch files it replaced. After a sync that moves files, re-run the `git diff`
   at the top and fix any heading that no longer resolves.
