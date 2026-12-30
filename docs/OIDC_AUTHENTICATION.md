# OIDC Authentication

CloudTAK (TAK.NZ fork) supports Single Sign-On via OpenID Connect, with automatic X.509 certificate
enrollment so SSO users get full TAK functionality — web UI and TAK client connectivity — without
manual certificate handling.

> **Architecture note (Aug 2026):** CloudTAK performs the OIDC Authorization Code flow **itself**, as
> the relying party. An earlier implementation delegated the handshake to an AWS ALB `authenticate-oidc`
> listener action; that approach was abandoned. There is no ALB OIDC listener, no `x-amzn-oidc-*` header
> parsing, and no ALB session cookies. See [Why not ALB OIDC](#why-not-alb-oidc) for the rationale.

## Architecture
```
Client (web page or mobile app) makes a random verifier, keeps it, and sends only its SHA-256 (the challenge)
        │
        ▼
GET /api/login/oidc?challenge=…[&app=true]  ← CloudTAK signs a short-lived state JWT (10m) and sets the
        │                                      httpOnly cookie `cloudtak-oidc` holding a second, PKCE verifier
        ▼
Redirect to IdP authorization endpoint     ← discovered from the oidc::discovery setting; carries the
        │                                      PKCE code_challenge (S256) of the cookie's verifier
        ▼
User authenticates with Authentik
        │
        ▼
GET /api/login/oidc/callback?code=…&state=…
        │
        ├── verify the state JWT (must carry t: 'oidc'); a state that ran out starts the login again
        ├── check the cookie's verifier against the state (login CSRF), clear the cookie
        ├── exchange code + code_verifier for tokens directly with the IdP over TLS
        ├── fetch /userinfo claims (incl. group membership)
        ├── name the user by `preferred_username` (falling back to `email`), refuse a different IdP subject,
        │   a disabled user and a local-only account
        ├── create or update the CloudTAK profile (roles from the groups, `oidc_sub` bound)
        ├── enroll / renew the TAK client certificate (no certificate: no login)
        └── sync Authentik attributes (callsign, group, role)
        │
        ▼
Redirect to /login?code=… (web) or nz.tak.app://login?code=… (mobile app)
        │
        ▼
Client POSTs { code, verifier } to /api/login/oidc/exchange and receives the session
```
No session is ever put in a URL. The callback returns a short-lived code (2 minutes, signed), and only the client
that holds the verifier behind the challenge can exchange it. A code that is intercepted on its way back (a
custom URL scheme can be claimed by any app) is useless without the verifier. The code is not recorded as used, so
it can be redeemed more than once inside its two minutes - by whoever has both halves, which is the client itself.
There are two verifiers on purpose. The client's never leaves the device, and the server only ever sees its hash.
The one in the cookie never leaves the browser that started the login, and is what the IdP is given the hash of.
## Backend components

| File | Responsibility |
|---|---|
| `api/stateless/lib/oidc.ts` | IdP-agnostic OIDC engine: `discovery()`, `authorizationUrl()`, `exchangeCode()`, `userinfo()`, `identityFromClaims()`, `rolesFromGroups()` |
| `api/stateless/lib/control/oidc.ts` | `OIDCControl`: the `oidc::*` settings, the state and PKCE cookie, the login code, and the subject check |
| `api/stateless/routes/login.ts` | `GET /login/oidc`, `GET /login/oidc/callback`, `POST /login/oidc/exchange`, `GET /logout` |
| `api/common/auth.ts` | `isOidcEnabled()`, `isOidcForced()`, `isLocalOnlyAccount()`: the environment side, see Configuration |
| `api/stateless/routes/server.ts` | `GET /server/oidc` — public status endpoint, for installed app builds |
| `api/lib/authentik-provider.ts` | Authentik-specific: cert enrollment, role/attribute sync, machine users |
| `app/src/utils/sso.ts` | Challenge/verifier, starting the login (system browser in the app), exchanging the code |
| `app/src/components/util/LoginBox.vue` | SSO button, the code the login returns with, forced-SSO redirect |

The split is deliberate: `oidc.ts` and the login routes are provider-agnostic (any OIDC-compliant IdP),
while everything Authentik-specific is isolated in `authentik-provider.ts`.

## API endpoints

### Public (no authentication)

- **`GET /api/server/oidc`** — kept for app builds before v14.20.0, which decide from it what to render. The web
  login page and newer builds read the `oidc::*` settings (`GET /api/config`) instead:
  ```json
  { "oidc_enabled": true, "oidc_forced": true, "authentik_url": "https://account.example.com" }
  ```
- **`GET /api/login/oidc?challenge=…`** — begins the flow. `challenge` is the base64url SHA-256 of the client's
  verifier and is required; `app=true` returns to the mobile app by its URL scheme instead of to `/login`, and
  `scheme` names that scheme (`nz.tak.app` for our app, `io.cloudtak.app` for upstream's). It must be one of
  `MOBILE_APP_SCHEMES`, or the request is refused with a 400. An app that sends no `scheme` is returned to
  `MOBILE_APP_SCHEME`, because the server cannot tell upstream's app from a TAK.NZ build from before ours sent it.
  Builds before v14.20.0 send `app_challenge` (and a `redirect` that is ignored) instead, which is still accepted
  and always returns to `nz.tak.app`. On
  failure the client is returned to with `sso_error=<message>`, a message written for the user: what a failed
  request is made of (host names, addresses) is not in it.
- **`POST /api/login/oidc/exchange`** — `{ code, verifier }`. Returns the session when the code is ours, is not
  two minutes old and the verifier hashes to the challenge it was issued for. A user disabled in the meantime gets
  none.
- **`GET /api/login/oidc/callback`** — Authorization Code callback. Rejects a missing/invalid
  state JWT, or one whose `t` claim isn't `oidc`. A state that is merely old (a tab that sent itself to the IdP
  when its session ran out and waited there) starts the login again for the same client instead.

  **Identity claim.** CloudTAK's `Profile.username` (its primary key for the user) is the userinfo
  `preferred_username` claim, falling back to `email` if `preferred_username` is absent, in lowercase like every
  Profile (password login and SCIM name it the same way). This lets users without an email attribute in
  Authentik (and users whose Authentik username differs from their email) log in; the callback fails with `400`
  only if userinfo returns neither claim, or no `sub`. Authentik is still asked about the name as it spells it.

  **Subject guard.** The `sub` claim does not name the user, it guards the name. It is stored in
  `profile.oidc_sub` on the first SSO login, and from then on a login whose subject differs is refused, so a
  username that is later given to a different person at the IdP (the account was deleted and created again)
  does not reach the Profile of the previous one. A subject that is bound to another Profile is refused too.
  An administrator accepts the new account by switching on *Unlink SSO Identity* on the Admin User page
  (`PATCH /api/user/:username` with `oidc_sub: null`); the next login binds the new subject. Authentik's default
  subject is a hash of the user's ID, so it only changes when the account is recreated - a changed *Subject
  mode* of the provider would refuse every user at once. `AuthentikProvider.findUserByEmailOrUsername()` (see Certificate enrollment below)
  resolves whichever identifier was used back to the canonical Authentik user record for cert enrollment
  and attribute sync, so the two lookups stay consistent even when username and email differ.
- **`GET /api/logout`** — redirects to the `end_session_endpoint` the IdP's discovery document advertises
  (Authentik: `{AUTHENTIK_URL}/application/o/{slug}/end-session/`), otherwise to `/login`. The person ends on the
  IdP's own page: sending them back would need an `id_token_hint` (Authentik demands one with a
  `post_logout_redirect_uri`), and the ID token is not kept.

## Configuration

### Settings and environment variables
The login reads the `oidc::*` settings of the database. CDK does not set them there itself: it gives the API container
`CLOUDTAK_Config_oidc_*` variables, and the API writes every `CLOUDTAK_Config_*` variable to the settings table
each time it starts, so the values are the deployed ones and an edit of the table does not outlive a restart (the
admin UI shows SSO as set in CDK). `enabled` and `enforced` are always written, `false` included: a variable that
is absent writes nothing, which would leave a `true` of an earlier deploy in the table.

| Setting | Variable | Purpose |
|---|---|---|
| `oidc::enabled` | `CLOUDTAK_Config_oidc_enabled` | `cloudtak.oidcEnabled` - enables the SSO button and the OIDC routes |
| `oidc::enforced` | `CLOUDTAK_Config_oidc_enforced` | `cloudtak.oidcForced` - the login page goes straight to the IdP; password login is for System Administrators only (and `LOCAL_ONLY_ACCOUNTS`) |
| `oidc::discovery` | `CLOUDTAK_Config_oidc_discovery` | `.well-known/openid-configuration` URL of the Authentik application |
| `oidc::client` | `CLOUDTAK_Config_oidc_client` | OAuth2 client ID |
| `oidc::scopes` | `CLOUDTAK_Config_oidc_scopes` | `openid profile email groups` |
| `oidc::redirect` | | not set: defaults to `{API_URL}/api/login/oidc/callback` |
| `oidc::name`, `oidc::logo` | | not set: the button says "Sign in with SSO" |
| `oidc::secret` | | **never written.** The client secret is injected from Secrets Manager as `OIDC_CLIENT_SECRET` and read from there, so it is not in the table where a System Administrator could read it back. A value in the table is only a fallback for a deployment that has no such variable |

Still environment variables, because the code that reads them has no setting to read (roles, the break-glass
account, the Authentik API) or runs in builds that predate the settings:

| Variable | Purpose |
|---|---|
| `OIDC_ENABLED` | `'true'` when SSO is on: roles from groups, `LOCAL_ONLY_ACCOUNTS`, the identity re-check, `GET /server/oidc` |
| `OIDC_FORCED` | `GET /server/oidc` only (installed app builds before v14.20.0) |
| `OIDC_CLIENT_ID` | the client ID again, for the token exchange of the certificate enrolment |
| `OIDC_CLIENT_SECRET` | the client secret, from Secrets Manager |
| `MOBILE_APP_SCHEME` | URL scheme an app is returned to when it does not send `scheme`, default `nz.tak.app` (the app ID, see MOBILE-APPS.md) |
| `MOBILE_APP_SCHEMES` | comma-separated URL schemes an app may ask for with `scheme`. `MOBILE_APP_SCHEME` is always allowed. Without this only that one is |
| `LOCAL_ONLY_ACCOUNTS` | comma-separated usernames (the same identifiers CloudTAK stores as `Profile.username`, so lowercase) exempt from forced SSO |

Authentik-specific: cert enrollment, role/attribute sync, machine users |
| `app/src/utils/sso.ts` | Challenge/verifier, starting the login (system browser in the app), exchanging the code |
| `app/src/components/util/LoginBox.vue` | SSO button, the code the login returns with, forced-SSO redirect |

The split is deliberate: `oidc.ts` and the login routes are provider-agnostic (any OIDC-compliant IdP),
while everything Authentik-specific is isolated in `authentik-provider.ts`.

## API endpoints

### Public (no authentication)

- **`GET /api/server/oidc`** — kept for app builds before v14.20.0, which decide from it what to render. The web
  login page and newer builds read the `oidc::*` settings (`GET /api/config`) instead:
  ```json
  { "oidc_enabled": true, "oidc_forced": true, "authentik_url": "https://account.example.com" }
  ```
- **`GET /api/login/oidc?challenge=…`** — begins the flow. `challenge` is the base64url SHA-256 of the client's
  verifier and is required; `app=true` returns to the mobile app by its URL scheme instead of to `/login`, and
  `scheme` names that scheme (`nz.tak.app` for our app, `io.cloudtak.app` for upstream's). It must be one of
  `MOBILE_APP_SCHEMES`, or the request is refused with a 400. An app that sends no `scheme` is returned to
  `MOBILE_APP_SCHEME`, because the server cannot tell upstream's app from a TAK.NZ build from before ours sent it.
  Builds before v14.20.0 send `app_challenge` (and a `redirect` that is ignored) instead, which is still accepted
  and always returns to `nz.tak.app`. On
  failure the client is returned to with `sso_error=<message>`, a message written for the user: what a failed
  request is made of (host names, addresses) is not in it.
- **`POST /api/login/oidc/exchange`** — `{ code, verifier }`. Returns the session when the code is ours, is not
  two minutes old and the verifier hashes to the challenge it was issued for. A user disabled in the meantime gets
  none.
- **`GET /api/login/oidc/callback`** — Authorization Code callback. Rejects a missing/invalid
  state JWT, or one whose `t` claim isn't `oidc`. A state that is merely old (a tab that sent itself to the IdP
  when its session ran out and waited there) starts the login again for the same client instead.

  **Identity claim.** CloudTAK's `Profile.username` (its primary key for the user) is the userinfo
  `preferred_username` claim, falling back to `email` if `preferred_username` is absent, in lowercase like every
  Profile (password login and SCIM name it the same way). This lets users without an email attribute in
  Authentik (and users whose Authentik username differs from their email) log in; the callback fails with `400`
  only if userinfo returns neither claim, or no `sub`. Authentik is still asked about the name as it spells it.

  **Subject guard.** The `sub` claim does not name the user, it guards the name. It is stored in
  `profile.oidc_sub` on the first SSO login, and from then on a login whose subject differs is refused, so a
  username that is later given to a different person at the IdP (the account was deleted and created again)
  does not reach the Profile of the previous one. A subject that is bound to another Profile is refused too.
  An administrator accepts the new account by switching on *Unlink SSO Identity* on the Admin User page
  (`PATCH /api/user/:username` with `oidc_sub: null`); the next login binds the new subject. Authentik's default
  subject is a hash of the user's ID, so it only changes when the account is recreated - a changed *Subject
  mode* of the provider would refuse every user at once. `AuthentikProvider.findUserByEmailOrUsername()` (see Certificate enrollment below)
  resolves whichever identifier was used back to the canonical Authentik user record for cert enrollment
  and attribute sync, so the two lookups stay consistent even when username and email differ.
- **`GET /api/logout`** — redirects to the `end_session_endpoint` the IdP's discovery document advertises
  (Authentik: `{AUTHENTIK_URL}/application/o/{slug}/end-session/`), otherwise to `/login`. The person ends on the
  IdP's own page: sending them back would need an `id_token_hint` (Authentik demands one with a
  `post_logout_redirect_uri`), and the ID token is not kept.

## Configuration

### Environment variables

Provider-agnostic OIDC:

| Variable | Purpose |
|---|---|
| `OIDC_ENABLED` | `'true'` enables the SSO button and the OIDC routes |
| `OIDC_FORCED` | `'true'` auto-redirects to the IdP; local login restricted to `LOCAL_ONLY_ACCOUNTS` and system admins |
| `OIDC_DISCOVERY_URL` | `.well-known/openid-configuration` URL |
| `OIDC_CLIENT_ID` | OAuth2 client ID |
| `OIDC_CLIENT_SECRET` | OAuth2 client secret (injected from Secrets Manager) |
| `OIDC_SCOPES` | default `openid profile email groups` |
| `OIDC_REDIRECT_URI` | defaults to `{API_URL}/api/login/oidc/callback` |
| `LOCAL_ONLY_ACCOUNTS` | comma-separated usernames (the same identifiers CloudTAK stores as `Profile.username` - see below) exempt from forced SSO |

Authentik-specific:

| Variable | Purpose |
|---|---|
| `AUTHENTIK_URL` | Authentik base URL (API calls) |
| `AUTHENTIK_APP_SLUG` | application slug |
| `AUTHENTIK_API_TOKEN_SECRET_ARN` | Secrets Manager ARN for the Authentik admin API token |
| `SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN` | re-apply callsign/group/role on **every** login (default `true`) |
| `OIDC_SYSTEM_ADMIN_GROUP` | group granting system admin (default `CloudTAKSystemAdmin`) |
| `OIDC_AGENCY_ADMIN_GROUP_PREFIX` | agency admin group prefix (default `CloudTAKAgency`) |
| `AUTHENTIK_CHANNEL_GROUP_PREFIX` | channel group prefix (default `tak_`) |

### Infrastructure

`cdk/lib/constructs/cloudtak-oidc-setup.ts` provisions the Authentik OAuth2 provider and application
during deployment. Because CloudTAK runs the flow itself, the ALB needs **no** OIDC listener action — it
forwards normally, and `oidcSetup` exists purely to create the IdP-side client.

The client ID and the client secret are **not generated by Authentik**: TakInfra, which is deployed first
and whose TAK Server accepts this application's tokens for the certificate enrolment with a bearer token, fixes the
client ID (`cloudtak-<stack>`) and generates the secret. This stack imports them
(`TAK-<stack>-TakInfra-CloudTakOidcClientId` and `-CloudTakOidcClientSecretArn`), the setup Lambda creates
and updates the provider with both (and fails if Authentik does not keep them), and the API container reads the
same secret as `OIDC_CLIENT_SECRET`. No value is copied by hand into TAK Server's configuration, and the secret
does not pass through the custom resource response. The services wait for the setup custom resource, because it
sets the secret on the provider. The Lambda also sets the provider's signing key to the key pair whose name it gets from TakInfra
(`SIGNING_KEY_NAME`, imported as `TakServerOidcSigningKeyName`; `TAK Server OIDC signing key`, created by TakInfra) and fails if it
is missing: a provider without a signing key signs its tokens with the client secret (HS256) and publishes no key.

**TAK Server trusts these tokens through the WebTAK provider, not through an entry of its own.** TAK Server validates an
external bearer token by its signature only (no issuer, audience or client ID check) and holds the public key of the
`TAK-WebTAK` provider. As long as `TAK-CloudTAK` signs with the same key pair, the WebTAK entry validates CloudTAK's tokens, and
`CoreConfig.xml` keeps a single OAuth entry. A second entry (CloudTAK's discovery document) is not wanted: TAK Server sends the
web login of `ops.<domain>` to one entry, picked by the hash of the entry names, so a second entry can send it to CloudTAK's
client and redirect URI, which ends on CloudTAK's callback with `jwt malformed`. The setup Lambda therefore compares the
signing key of `TAK-CloudTAK` with that of `TAK-WebTAK` on every deploy and fails the deploy when they differ or when the
WebTAK provider has none (`webtak.signingKeyName` in TakInfra). A stack without a `TAK-WebTAK` provider gets the discovery
entry from TakInfra instead, and nothing is compared. The key pair is dedicated on purpose: TAK Server accepts any token that
a key it holds has signed, so no other application (Team Manager, for one) may sign with it; TakInfra's setup fails its deploy when
one does. A new key pair restarts TAK Server by itself (TakInfra puts its fingerprint into the task definition). To rotate, change
`webtak.signingKeyName` in TakInfra, deploy TakInfra, then this stack. Until this stack has deployed, the CloudTAK provider still
signs with the old key and the bearer-token enrolment falls back to the app-password enrolment.
To rotate the client secret, change the value of the TakInfra secret and deploy this stack (the Lambda sets it on the
provider). TAK Server does not read this secret when the stack has WebTAK OIDC.
Enable per environment in `cdk.json`:

```jsonc
"cloudtak": {
  "oidcEnabled": true,
  "oidcForced": true,
  "authentikAppSlug": "cloudtak",
  "syncAuthentikAttributesOnLogin": true,
  "oidcSystemAdminGroup": "CloudTAKSystemAdmin",
  "oidcAgencyAdminGroupPrefix": "CloudTAKAgency",
  "localOnlyAccounts": ["ckadmin"],
  "mobileAppScheme": "nz.tak.app",
  "mobileAppSchemes": ["nz.tak.app", "io.cloudtak.app"]
}
```
`mobileAppSchemes` are the URL schemes an installed app may ask a login to return to (our app and upstream's CloudTAK
app), and `mobileAppScheme` is the one used for an app that does not say. Both go to the container as
`MOBILE_APP_SCHEME` and `MOBILE_APP_SCHEMES`. Our app sends its scheme, so the default only decides for apps that send
none, and changing it later does not affect our app. See [MOBILE-APPS.md](fork/MOBILE-APPS.md#sso-inside-the-app).

`ckadmin` is the break-glass account: its password is a sealed secret that nothing injects, it is read through a
role that needs MFA, and in production every read and every sign-in raises an alarm. See
[BREAK_GLASS.md](BREAK_GLASS.md).

## SCIM user provisioning (optional)

CloudTAK accepts SCIM 2.0 at `/api/scim/v2` (`Users`, plus `Groups`, which are accepted but not stored).
`cdk.json` sets `"scimEnabled": true` next to `oidcEnabled` for dev-test and prod, and the stack then wires up
both ends with no admin steps:

| Piece | Where | What it does |
|---|---|---|
| Bearer token | Secrets Manager `TAK-<stack>-CloudTAK-ScimToken` | 48 generated characters, encrypted with the stack KMS key |
| CloudTAK API | container env `SCIM_ENABLED=true`, secret `SCIM_TOKEN` | Checks that token on every SCIM request. The `scim::*` settings in the database (and the admin UI) are ignored while this is on |
| Authentik | SCIM provider `TAK-CloudTAK-SCIM`, created by the OIDC setup Lambda | Sends Authentik users to `<CloudTAK URL>/api/scim/v2` with the same token. It is attached to the CloudTAK application as a backchannel provider |

The provider uses Authentik's own User and Group SCIM mappings, plus a `scim-exclude-ckadmin` mapping that
skips the built-in `ckadmin` account, which exists only in CloudTAK. Service accounts are not provisioned.
The Lambda runs on every deploy, so a rotated token is picked up on both sides together.

`scimEnabled` requires `oidcEnabled` (the stack refuses to synthesize otherwise). It is off when the key is
absent, and `cdk.json` turns it on. Like `oidcEnabled`, it is a `cdk.json` setting, not part of the S3
`cloudtak-config.env` file. On an environment where the provider was created by hand, the first deploy takes the provider over by name and
replaces its token. Expect a short run of `401`s from Authentik's sync between the Lambda and the new API
task going live.

## Certificate enrollment

On login, `AuthentikProvider.enrollUserCertificate()` provisions a TAK client certificate for new users
and renews it for existing users whose certificate is expired or expiring within 7 days. Two paths:

1. **M2M bearer exchange (preferred).** The user's own OIDC access token is exchanged at Authentik's
   token endpoint using the JWT-bearer client-assertion grant (RFC 7523), tying the exchanged token to
   that user's identity rather than a generic service account. The result is presented as a bearer token
   to TAK Server's `/Marti/api/tls/config` and `/Marti/api/tls/signClient/v2`. Requires TAK Server to
   trust the key that signs the token (the WebTAK provider's key, which the CloudTAK provider shares: see
   [Infrastructure](#infrastructure)), **and on the CloudTAK provider**
   `client_credentials` in `grant_types` (Authentik 2026.8 rejects any grant that is not listed:
   `Invalid grant_type for provider`) and the CloudTAK and WebTAK providers in
   `jwt_federation_providers`. The setup Lambda sets both on every deploy.
2. **App-password fallback.** Creates a short-lived Authentik app password (a token of intent
   `app_password`, 10 minutes) for the user, logs into TAK Server with it, signs the CSR (as `<username> (Web)`, the same client uid as path 1, so
   a later enrolment replaces an earlier one) and deletes the
   token. People can bind to TAK Server's LDAP with app passwords only, so a password set on the account
   would be refused. Wrapped in a Postgres advisory lock keyed on the username, so concurrent logins for
   the same user enrol one certificate at a time. See `docs/fork/README-CERT-ENROLLMENT-RACE.md`.

Enrollment failure is not fatal for a user who still has a certificate that works (an expiring one is replaced on
a later login). A user who has none - a first login, or an expired or revoked one - gets no session: there is no
password to fall back on, and the map cannot load without a certificate (`Failed to sync groups`). The login ends
with `The TAK Server did not issue a certificate for this account - Contact your administrator` and is tried again
next time. The break-glass account signs in locally, whatever the state of Authentik.

## Role and attribute sync

Authentik group membership maps to CloudTAK authorisation:

- `OIDC_SYSTEM_ADMIN_GROUP` → `system_admin`
- `OIDC_AGENCY_ADMIN_GROUP_PREFIX{N}` → `agency_admin: [N, …]`

Every SSO login rewrites both values from the user's current groups, so they cannot be set in CloudTAK. When
OIDC is enabled, the System Administrator toggle on `/admin/user/<username>` is read-only and
`PATCH /api/user/:username` rejects a changed `system_admin` (`system_admin_locked` in the user response).
Accounts in `LOCAL_ONLY_ACCOUNTS` never sign in through SSO, so their flag stays editable.

User attributes map to TAK identity: `takCallsign` → `tak::callsign` (suffixed `" (Web)"` so a browser
session doesn't collide with the same person's ATAK/WinTAK device callsign), `takColor` → `tak::group`,
`takRole` → `tak::role`.

Sync runs on first login always, and on subsequent logins only when
`SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN=true`. Attributes are written only when the IdP supplies a non-empty
value, so a missing attribute never clobbers an existing profile value.

`takRole` is the exception: it is only the **first-login default**. A role belongs to an incident, so after
that the user sets it in CloudTAK and no later login changes it.

**IdP-managed field locks.** When the IdP supplies callsign/group and sync is enabled, those fields
are read-only for the user: `ProfileControl.from()` returns `tak_callsign_locked` / `tak_group_locked`,
the callsign settings UI disables the inputs, and `PATCH /profile` drops locked keys
server-side. The lock flags live on `ProfileResponse` but not on `Profile`, so they're absent from
`ProfilePatchBody` and a user cannot unlock their own fields. `tak_role_locked` is still sent, always
`false`, so that clients which cached an earlier `true` release the field.

## Security considerations

- Tokens are exchanged **server-to-server over TLS**; the browser never receives an IdP token.
- The state parameter is a signed JWT with a 10-minute expiry and a `t: 'oidc'` type claim. It holds the hash of
  a verifier that only the starting browser has (httpOnly `cloudtak-oidc` cookie, `SameSite=Lax`, cleared by the
  callback) — this is the CSRF defence for the callback — and the same hash is the PKCE challenge the IdP gets.
- No session is ever in a URL, see Architecture: the callback returns a code that only the client that began
  the login can exchange. The browser's address bar and history hold a code, never a token.
- An SSO login does not validate the ID token or send a `nonce`: the code is redeemed directly with the IdP over
  TLS by a confidential client and the claims come from `userinfo`. That is deliberate, not an oversight.
- `Login.vue` populates `storedUsername` before any login-consuming branch runs, so a browser previously
  used for a different IdP account cannot leak cached profile/WebSocket state into a new session.
- Client secret and Authentik admin token are held in Secrets Manager, never in environment plaintext.
- The app-password of the enrolment fallback is deleted immediately in a `finally` block.

## Why not ALB OIDC

The earlier ALB `authenticate-oidc` implementation was removed because delegating the handshake to the
load balancer caused structural problems:

- **JWT verification friction.** ALB signs `x-amzn-oidc-data` with ES256 using IEEE P1363 signatures
  (64-byte `r||s`), not the DER encoding JWT libraries expect, requiring custom verification plus
  per-region key fetching from `public-keys.auth.elb.{region}.amazonaws.com/{kid}`.
- **Cookie sharding.** ALB splits its session cookie across `AWSELBAuthSessionCookie-0..3`, overflowing
  nginx's default header buffers and forcing `large_client_header_buffers` increases just to stay up.
- **No logout endpoint.** Signing out meant manually expiring all four cookie shards.
- **No application control over the flow.** Because the ALB intercepts before CloudTAK sees the request,
  app-level behaviour (forced SSO with a local-admin bypass, correct session-setup ordering on redirect)
  was hard to implement correctly.
- **AWS-only.** It tied authentication to ALB, unusable for non-AWS deployments.

Upstream tracking: [#1171](https://github.com/dfpc-coe/CloudTAK/issues/1171) (ALB approach, closed by us
as abandoned) and [#661](https://github.com/dfpc-coe/CloudTAK/issues/661) (relying-party OIDC, the
approach implemented here). Authentik provider integration is
[#1180](https://github.com/dfpc-coe/CloudTAK/issues/1180).

## Troubleshooting

**SSO button missing** — check `GET /api/config?keys=oidc::enabled,oidc::discovery` returns `true` and the
discovery URL; confirm `CLOUDTAK_Config_oidc_enabled` on the running task (the table is rewritten from it on every
start). Installed app builds before v14.20.0 read `GET /api/server/oidc` instead.

**`OIDC authentication is not fully configured`** — one of `oidc::discovery`, `oidc::client` or the client secret
(`OIDC_CLIENT_SECRET`) is unset. `OIDCControl.settings()` throws before redirecting.

**`Invalid OIDC State`** — the login was not started in this browser (the cookie is missing: a browser that
blocks cookies, or the callback URL opened in another browser), or `SigningSecret` changed. Retry the login.
A login that is merely old starts again by itself.

**`This username is linked to a different Identity Provider account`** — the username now belongs to someone
else at Authentik than the person it was first signed in by. If that is right (the account was recreated),
unlink the user on the Admin User page.

**`The TAK Server did not issue a certificate for this account`** — the certificate enrolment failed and the user
has no usable certificate, so there is nothing a session could do. See the next entry.

**Redirect URI mismatch at the IdP** — Authentik's configured redirect must exactly match
`{API_URL}/api/login/oidc/callback`. Verify what `cloudtak-oidc-setup` provisioned.

**Certificate not enrolled** — enrollment is logged. Look for `Enrolling TAK certificate
for OIDC user` and `[M2M]` lines; M2M failure falls back to the app-password path, which logs
separately. Requires `config.server.webtak` plus the Authentik token ARN. `Invalid grant_type for provider` in the
Authentik server log means the CloudTAK provider lacks `client_credentials`; a `405` from the fallback
means TAK Server's LDAP login refused the user (app password rejected or the outpost not reachable).

**Callsign/group/role fields unexpectedly editable** — the lock markers are written only during the OIDC
callback. A session predating a deployment won't have them until the user logs out and back in.

**Settings changes silently reverting** — expected when the IdP owns the field and
`SYNC_AUTHENTIK_ATTRIBUTES_ON_LOGIN=true`. The UI should show a lock; if it doesn't, the cached profile
is stale (see above).

## Related documentation

- `docs/fork/README-OIDC.md` — patch-level detail
- `docs/fork/README-CERT-ENROLLMENT-RACE.md` — enrollment concurrency
- `docs/fork/FORK-DELTA.md` — authoritative patch status
