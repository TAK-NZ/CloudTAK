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

module.exports = { providerCredentials, credentialsApplied, selectSigningKey, MIN_SECRET_LENGTH, DEFAULT_SIGNING_KEY_NAME };
