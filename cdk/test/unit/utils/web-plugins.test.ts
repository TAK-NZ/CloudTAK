import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { App } from 'aws-cdk-lib';
import { lsRemoteHead, resolveWebPluginRevisions } from '../../../lib/utils/web-plugins';
const PLUGINS = 'https://github.com/TAK-NZ/cloudtak-plugin-a.git,https://github.com/TAK-NZ/cloudtak-plugin-b.git';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const lookup = jest.fn((url: string) => (url.includes('plugin-a') ? SHA_A : SHA_B));
describe('resolveWebPluginRevisions', () => {
  const saved = process.env.WEB_PLUGINS_REV;
  beforeEach(() => {
    lookup.mockClear();
    delete process.env.WEB_PLUGINS_REV;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.WEB_PLUGINS_REV;
    else process.env.WEB_PLUGINS_REV = saved;
  });
  it('looks up each plugin and joins the commits in the order of the plugins', () => {
    expect(resolveWebPluginRevisions(new App(), PLUGINS, lookup)).toBe(`${SHA_A},${SHA_B}`);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
  it('gives nothing, and looks nothing up, when there are no plugins', () => {
    expect(resolveWebPluginRevisions(new App(), '', lookup)).toBe('');
    expect(lookup).not.toHaveBeenCalled();
  });
  it('takes the value of --context WebPluginsRev without a look-up', () => {
    const app = new App({ context: { WebPluginsRev: 'by-hand' } });
    expect(resolveWebPluginRevisions(app, PLUGINS, lookup)).toBe('by-hand');
    expect(lookup).not.toHaveBeenCalled();
  });
  it('takes the value of WEB_PLUGINS_REV without a look-up', () => {
    process.env.WEB_PLUGINS_REV = 'from-env';
    expect(resolveWebPluginRevisions(new App(), PLUGINS, lookup)).toBe('from-env');
    expect(lookup).not.toHaveBeenCalled();
  });
  it('refuses a plugin that is not a plain GitHub URL, before it looks anything up', () => {
    expect(() => resolveWebPluginRevisions(new App(), 'ssh://git@github.com/x/y.git', lookup)).toThrow(/Invalid web plugin URL/);
    expect(lookup).not.toHaveBeenCalled();
  });
});
describe('lsRemoteHead', () => {
  // The checkout this test runs in is a git repository, which `git ls-remote` reads like a remote one
  const repository = path.resolve(__dirname, '../../../..');
  it('reads the commit that HEAD of the repository is at, which is what a clone installs', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
    expect(lsRemoteHead(repository)).toBe(head);
  });
  it('says how to set the revisions by hand when the repository cannot be read', () => {
    expect(() => lsRemoteHead(path.join(repository, 'no-such-repository'))).toThrow(/WebPluginsRev/);
  });
});
