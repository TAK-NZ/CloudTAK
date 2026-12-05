/**
 * The client ID and the client secret of the CloudTAK OAuth provider. TakInfra (deployed first) fixes the client ID and generates the
 * secret, because TAK Server trusts this application (an OIDC discovery entry in its CoreConfig.xml) and must not wait for a value
 * that Authentik generates when CloudTAK is deployed. The setup Lambda creates and updates the provider with both.
 *
 * Fails closed: a missing or short secret is never set on the provider (Authentik would otherwise keep or create its own and the
 * two sides would disagree without any error).
 */
const MIN_SECRET_LENGTH = 32;

function providerCredentials(clientId, clientSecret) {
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9._-]{3,200}$/.test(clientId)) {
    throw new Error('CLIENT_ID is missing or not a valid client ID (3 to 200 letters, digits, dots, dashes and underscores)');
  }
  if (typeof clientSecret !== 'string' || clientSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The client secret from TakInfra is missing or shorter than ${MIN_SECRET_LENGTH} characters`);
  }
  return { client_id: clientId, client_secret: clientSecret };
}

/**
 * Whether the provider that Authentik returned has the client ID and secret that were asked for.
 * Nothing about the secret is returned, so the result is safe to log.
 */
function credentialsApplied(provider, credentials) {
  return Boolean(provider)
    && provider.client_id === credentials.client_id
    && provider.client_secret === credentials.client_secret;
}

/**
 * The key pair that signs the tokens of the provider. Without one Authentik signs with the client secret (HS256) and publishes no
 * key (empty JWKS): TAK Server, which validates CloudTAK's tokens with the public key from the discovery document, can then not
 * validate them, and anyone who holds the client secret could make a token. So a missing key pair fails the setup instead of
 * leaving the provider on the client secret.
 */
const DEFAULT_SIGNING_KEY_NAME = 'authentik Self-signed Certificate';

function selectSigningKey(results, name) {
  const match = (Array.isArray(results) ? results : []).find(k => k && k.name === name && k.private_key_available !== false);
  if (!match || !match.pk) {
    throw new Error(`The signing key pair "${name}" was not found in Authentik (or has no private key): refusing to leave the provider signing with its client secret`);
  }
  return match.pk;
}

/**
 * TAK Server trusts the tokens of this provider through the WebTAK provider: it validates an external bearer token by its
 * signature only (no issuer, audience or client ID check) and holds the public key of the WebTAK provider
 * (`oauth-public-key.pem`), and CoreConfig.xml has no entry of its own for CloudTAK (a second entry can take over the web
 * login of TAK Server, which uses one entry, picked by the hash of the entry names). That holds only while both providers sign
 * with the same key pair, so a provider that signs with another key (or with its client secret, when it has no key pair) makes
 * the certificate enrolment with a bearer token fail at TAK Server, after the deploy. Fail the deploy instead.
 *
 * `own` and `webtak` are Authentik OAuth2 providers as the API returns them; `signing_key` is the primary key of the key pair.
 */
function assertSharedSigningKey(own, webtak) {
  if (!own || !own.signing_key) {
    throw new Error('The CloudTAK provider has no signing key pair: TAK Server could not validate its tokens');
  }
  const name = (webtak && webtak.name) || 'TAK-WebTAK';
  if (!webtak || !webtak.signing_key) {
    throw new Error(`The ${name} provider has no signing key pair (it would sign with its client secret and publish no key): TAK Server trusts the tokens of CloudTAK through its key, so set webtak.signingKeyName in TakInfra to the key pair of this provider`);
  }
  if (webtak.signing_key !== own.signing_key) {
    throw new Error(`The ${name} provider and the CloudTAK provider sign with different key pairs: TAK Server trusts the tokens of CloudTAK through the key of ${name}, so both must use the same one (webtak.signingKeyName in TakInfra and SIGNING_KEY_NAME here)`);
  }
}
module.exports = { providerCredentials, credentialsApplied, selectSigningKey, assertSharedSigningKey, MIN_SECRET_LENGTH, DEFAULT_SIGNING_KEY_NAME };
