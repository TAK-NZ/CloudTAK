export {};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { providerCredentials, credentialsApplied, MIN_SECRET_LENGTH } = require('../../../src/cloudtak-oidc-setup/credentials');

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
});
