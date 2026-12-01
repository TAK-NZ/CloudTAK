/**
 * Settings that the certificate enrolment through a bearer token (the "M2M" exchange of
 * AuthentikProvider.enrollUserCertificateViaM2M in the API) needs on the CloudTAK OAuth provider.
 *
 * The exchange posts `grant_type=client_credentials` with the user's own access token as a JWT-bearer
 * client assertion (RFC 7523). Authentik accepts it only when
 *   1. the provider lists `client_credentials` in `grant_types` (Authentik 2026.8 made the list per provider and
 *      rejects any grant that is not in it: "Invalid grant_type for provider"), and
 *   2. the provider that signed the assertion is in `jwt_federation_providers`: the CloudTAK provider itself, because
 *      the access token that CloudTAK holds was issued by it, and the WebTAK provider that TAK Server trusts.
 * Without them the exchange fails with `invalid_grant`, and the fallback (a password for the user) cannot work for
 * people, who log in to LDAP with app passwords only.
 */
const GRANT_TYPES = ['authorization_code', 'implicit', 'hybrid', 'client_credentials'];

/**
 * The list of federated provider primary keys: what the provider has already (nothing is removed), its own key and
 * the providers that were found by name. Returns `changed` when the stored list needs an update.
 */
function mergeFederationProviders(existing, ownPk, foundPks) {
  const current = Array.isArray(existing) ? existing : [];
  const merged = [...current];
  for (const pk of [ownPk, ...foundPks]) {
    if (Number.isInteger(pk) && !merged.includes(pk)) merged.push(pk);
  }
  return { providers: merged, changed: merged.length !== current.length };
}

module.exports = { GRANT_TYPES, mergeFederationProviders };
