export {};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GRANT_TYPES, mergeFederationProviders } = require('../../../src/cloudtak-oidc-setup/federation');

describe('CloudTAK OIDC provider: settings for the bearer-token enrolment', () => {
  test('the provider allows client_credentials next to the three login grants', () => {
    expect(GRANT_TYPES).toEqual(expect.arrayContaining(['authorization_code', 'implicit', 'hybrid', 'client_credentials']));
    expect(GRANT_TYPES).toHaveLength(4);
  });
  test('a new provider federates with itself and the WebTAK provider', () => {
    expect(mergeFederationProviders([], 41, [67])).toEqual({ providers: [41, 67], changed: true });
  });
  test('nothing changes when both are in place, whatever the order', () => {
    expect(mergeFederationProviders([67, 41], 41, [67])).toEqual({ providers: [67, 41], changed: false });
  });
  test('providers that someone added by hand are kept', () => {
    expect(mergeFederationProviders([99], 41, [67])).toEqual({ providers: [99, 41, 67], changed: true });
  });
  test('a missing WebTAK provider still federates with itself', () => {
    expect(mergeFederationProviders(undefined, 41, [])).toEqual({ providers: [41], changed: true });
  });
  test('values that are not whole numbers are ignored', () => {
    expect(mergeFederationProviders(null, 41, [undefined, null, '67'])).toEqual({ providers: [41], changed: true });
  });
});
