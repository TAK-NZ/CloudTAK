/**
 * Helpers for the optional WEB_PLUGINS Docker build argument.
 *
 * The value uses the same format as the Dockerfile's WEB_PLUGINS build arg
 * (consumed by api/bin/plugin.ts): git URLs separated by commas and/or
 * whitespace. Only plain https GitHub URLs are accepted.
 */
import { execFileSync } from 'node:child_process';
import { Construct } from 'constructs';

const WEB_PLUGIN_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(\.git)?$/;

/**
 * Split a WEB_PLUGINS string into URLs and validate each one.
 * Throws if any entry is not an https GitHub repository URL.
 */
export function parseWebPlugins(value: string | undefined): string[] {
  const entries = (value ?? '').split(/[,\s]+/).filter(Boolean);
  for (const entry of entries) {
    if (!WEB_PLUGIN_URL.test(entry)) {
      // Mask anything that looks like credentials so they never reach logs.
      const shown = entry.replace(/\/\/[^/@]*@/, '//***@');
      throw new Error(
        `Invalid web plugin URL '${shown}'. Each entry must be an https GitHub URL ` +
        `such as https://github.com/<owner>/<repo>.git (no credentials, refs, or other schemes).`
      );
    }
  }
  return entries;
}

/**
 * Resolve the effective WEB_PLUGINS value.
 * Precedence: --context WebPlugins (or webPlugins), then the WEB_PLUGINS
 * environment variable, then the per-environment cdk.json value.
 * Returns the validated, comma-joined list ('' when none are configured).
 */
export function resolveWebPlugins(scope: Construct, configValue?: string): string {
  const contextValue = scope.node.tryGetContext('WebPlugins') ?? scope.node.tryGetContext('webPlugins');
  const raw = contextValue !== undefined
    ? String(contextValue)
    : (process.env.WEB_PLUGINS ?? configValue ?? '');
  return parseWebPlugins(raw).join(',');
}

const GIT_SHA = /^[0-9a-f]{40}$/;
/**
 * The commit that `git clone --depth 1 <url>` would fetch right now, which is what
 * api/bin/plugin.ts installs. Throws when the repository cannot be read.
 */
export function lsRemoteHead(url: string): string {
  let out: string;
  try {
    out = execFileSync('git', ['ls-remote', url, 'HEAD'], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(
      `Could not read the current commit of web plugin ${url}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}. ` +
      `Pass --context WebPluginsRev=<value> to set the revisions by hand.`
    );
  }
  const sha = out.split('\n').map(line => line.split('\t')).find(([, ref]) => ref === 'HEAD')?.[0] ?? '';
  if (!GIT_SHA.test(sha)) {
    throw new Error(`Web plugin ${url} has no HEAD commit. Pass --context WebPluginsRev=<value> to set the revisions by hand.`);
  }
  return sha;
}
/**
 * The revisions of the web plugins, as a comma-joined list of commits in the order of
 * the plugins. The Dockerfile clones the plugins while it builds, so neither CDK's hash
 * of the build context nor Docker's layer cache sees a change inside a plugin
 * repository. This value is passed as the WEB_PLUGINS_REV build arg, which makes both
 * of them see it.
 * Precedence: --context WebPluginsRev, then the WEB_PLUGINS_REV environment variable,
 * then a look-up of each plugin with `git ls-remote`. '' when there are no plugins.
 */
export function resolveWebPluginRevisions(
  scope: Construct,
  plugins: string,
  lookup: (url: string) => string = lsRemoteHead,
): string {
  const contextValue = scope.node.tryGetContext('WebPluginsRev') ?? scope.node.tryGetContext('webPluginsRev');
  if (contextValue !== undefined) return String(contextValue);
  if (process.env.WEB_PLUGINS_REV !== undefined) return process.env.WEB_PLUGINS_REV;
  return parseWebPlugins(plugins).map(lookup).join(',');
}
