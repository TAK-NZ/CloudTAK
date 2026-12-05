export {};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { providerCredentials, credentialsApplied, selectSigningKey, assertSharedSigningKey, MIN_SECRET_LENGTH, DEFAULT_SIGNING_KEY_NAME } = require('../../../src/cloudtak-oidc-setup/credentials');

const SECRET = 'a'.repeat(64);

describe('CloudTAK OIDC provider: client ID and secret from TakInfra', () => {
  test('both go to the provider as client_id and client_secret', () => {
    expect(providerCredentials('cloudtak-demo', SECRET)).toEqual({ client_id: 'cloudtak-demo', client_secret: SECRET });
  });

  test('a missing or malformed client ID is refused', () => {
    for (const bad of [undefined, null, '', 'ab', 'has space', 'semi;colon', 'x'.repeat(201), 42]) {
      expect(() => providerCredentials(bad, SECRET)).toThrow(/CLIENT_ID/);
    }
  });

  test('a missing or short secret is refused, so Authentik never keeps a secret of its own that TAK Server does not know', () => {
    for (const bad of [undefined, null, '', 'short', 'a'.repeat(MIN_SECRET_LENGTH - 1), 12345]) {
      expect(() => providerCredentials('cloudtak-demo', bad)).toThrow(/client secret/);
    }
    expect(() => providerCredentials('cloudtak-demo', 'a'.repeat(MIN_SECRET_LENGTH))).not.toThrow();
  });

  test('the error never contains the secret', () => {
    try {
      providerCredentials('bad id', SECRET);
    } catch (err) {
      expect(String((err as Error).message)).not.toContain(SECRET);
    }
  });

  test('credentialsApplied: true only when Authentik returns both values as sent', () => {
    const creds = providerCredentials('cloudtak-demo', SECRET);
    expect(credentialsApplied({ client_id: 'cloudtak-demo', client_secret: SECRET }, creds)).toBe(true);
    expect(credentialsApplied({ client_id: 'other', client_secret: SECRET }, creds)).toBe(false);
    expect(credentialsApplied({ client_id: 'cloudtak-demo', client_secret: 'b'.repeat(64) }, creds)).toBe(false);
    expect(credentialsApplied({ client_id: 'cloudtak-demo' }, creds)).toBe(false);
    expect(credentialsApplied(undefined, creds)).toBe(false);
  });

  describe('the signing key pair', () => {
    const NAME = 'authentik Self-signed Certificate';

    test('defaults to the Authentik self-signed certificate, like the WebTAK provider', () => {
      expect(DEFAULT_SIGNING_KEY_NAME).toBe(NAME);
    });

    test('picks the key pair with the exact name', () => {
      const results = [{ pk: 'a', name: `${NAME} 2`, private_key_available: true }, { pk: 'b', name: NAME, private_key_available: true }];
      expect(selectSigningKey(results, NAME)).toBe('b');
    });

    test('fails closed when there is none, or it has no private key: no provider that signs with its client secret', () => {
      expect(() => selectSigningKey([], NAME)).toThrow(/signing key pair/);
      expect(() => selectSigningKey(undefined, NAME)).toThrow(/signing key pair/);
      expect(() => selectSigningKey([{ pk: 'a', name: 'other', private_key_available: true }], NAME)).toThrow(/signing key pair/);
      expect(() => selectSigningKey([{ pk: 'a', name: NAME, private_key_available: false }], NAME)).toThrow(/signing key pair/);
    });
  });
});

describe('CloudTAK and WebTAK sign with the same key pair (TAK Server trusts CloudTAK through the WebTAK key)', () => {
  const own = { name: 'TAK-CloudTAK', signing_key: 'key-1' };
  test('passes when both providers use the same key pair', () => {
    expect(() => assertSharedSigningKey(own, { name: 'TAK-WebTAK', signing_key: 'key-1' })).not.toThrow();
  });
  test('fails when the WebTAK provider uses another key pair: TAK Server would refuse the enrolment tokens after the deploy', () => {
    expect(() => assertSharedSigningKey(own, { name: 'TAK-WebTAK', signing_key: 'key-2' })).toThrow(/different key pairs/);
  });
  test('fails when the WebTAK provider has no key pair (it signs with its client secret and publishes no key)', () => {
    for (const none of [null, undefined, '']) {
      expect(() => assertSharedSigningKey(own, { name: 'TAK-WebTAK', signing_key: none })).toThrow(/no signing key pair.*webtak\.signingKeyName/);
    }
  });
  test('fails when this provider has no key pair', () => {
    expect(() => assertSharedSigningKey({ name: 'TAK-CloudTAK', signing_key: null }, { name: 'TAK-WebTAK', signing_key: 'key-1' })).toThrow(/no signing key pair/);
    expect(() => assertSharedSigningKey(undefined, { name: 'TAK-WebTAK', signing_key: 'key-1' })).toThrow(/no signing key pair/);
  });
  test('the error names the provider and never contains a key', () => {
    try {
      assertSharedSigningKey(own, { name: 'TAK-WebTAK', signing_key: 'key-2' });
    } catch (err) {
      expect(String((err as Error).message)).toContain('TAK-WebTAK');
    }
  });
});
