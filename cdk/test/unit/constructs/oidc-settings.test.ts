/**
 * The `oidc::*` settings of the API (cloudtak.oidcEnabled / oidcForced).
 *
 * The API reads its SSO settings from the database, and writes every CLOUDTAK_Config_* variable of its container
 * there when it starts. These tests pin what the container is given, and that the client secret is not one of it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Template } from 'aws-cdk-lib/assertions';
import { synthTemplate } from '../../__helpers__/synth-stack';

const CONTEXT = { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha' };

function synth(cloudtak: Record<string, unknown>): Template {
  const cdkJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../cdk.json'), 'utf-8'));
  const base = cdkJson.context['dev-test'];
  return synthTemplate('dev-test', { ...CONTEXT, 'dev-test': { ...base, cloudtak: { ...base.cloudtak, scimEnabled: false, ...cloudtak } } });
}

function containers(template: Template): Array<{ Environment: Array<{ Name: string; Value: unknown }>; Secrets?: Array<{ Name: string }> }> {
  const defs = template.findResources('AWS::ECS::TaskDefinition');
  return Object.values(defs).flatMap((def) => (def as any).Properties.ContainerDefinitions || []);
}

function settings(template: Template): Record<string, unknown> {
  const env: Record<string, unknown> = {};
  for (const container of containers(template)) {
    for (const entry of container.Environment || []) {
      if (entry.Name.startsWith('CLOUDTAK_Config_oidc_')) env[entry.Name] = entry.Value;
    }
  }
  return env;
}

describe('oidc settings', () => {
  describe('SSO on and enforced', () => {
    const template = synth({ oidcEnabled: true, oidcForced: true });

    it('writes the settings the login reads', () => {
      const env = settings(template);
      expect(env.CLOUDTAK_Config_oidc_enabled).toBe('true');
      expect(env.CLOUDTAK_Config_oidc_enforced).toBe('true');
      expect(env.CLOUDTAK_Config_oidc_scopes).toBe('openid profile email groups');
      expect(JSON.stringify(env.CLOUDTAK_Config_oidc_discovery)).toContain('/application/o/cloudtak/.well-known/openid-configuration');
      expect(env).toHaveProperty('CLOUDTAK_Config_oidc_client');
    });

    it('keeps the client secret out of the settings table', () => {
      expect(settings(template)).not.toHaveProperty('CLOUDTAK_Config_oidc_secret');

      const names = containers(template).flatMap((container) => (container.Secrets || []).map((secret) => secret.Name));
      expect(names).toContain('OIDC_CLIENT_SECRET');
      expect(names.filter((name) => name.startsWith('CLOUDTAK_Config_oidc_'))).toEqual([]);
    });
  });

  describe('SSO on, not enforced', () => {
    it('enforces nothing', () => {
      const env = settings(synth({ oidcEnabled: true, oidcForced: false }));
      expect(env.CLOUDTAK_Config_oidc_enabled).toBe('true');
      expect(env.CLOUDTAK_Config_oidc_enforced).toBe('false');
    });
  });

  describe('SSO off', () => {
    // An absent variable writes nothing, which would leave the `true` of an earlier deploy in the table
    const env = settings(synth({ oidcEnabled: false, oidcForced: true, scimEnabled: false }));

    it('writes false, it does not leave the settings out', () => {
      expect(env.CLOUDTAK_Config_oidc_enabled).toBe('false');
      expect(env.CLOUDTAK_Config_oidc_enforced).toBe('false');
    });

    it('writes no provider settings', () => {
      expect(env).not.toHaveProperty('CLOUDTAK_Config_oidc_discovery');
      expect(env).not.toHaveProperty('CLOUDTAK_Config_oidc_client');
    });
  });

  describe('mobile app URL schemes', () => {
    function env(template: Template, name: string): Array<unknown> {
      return containers(template).flatMap((container) => (container.Environment || []).filter((entry) => entry.Name === name).map((entry) => entry.Value));
    }

    it('gives the container the scheme an app without one is returned to, and the schemes an app may ask for', () => {
      const template = synth({ oidcEnabled: true, mobileAppScheme: 'nz.tak.app', mobileAppSchemes: ['nz.tak.app', 'io.cloudtak.app'] });
      expect(env(template, 'MOBILE_APP_SCHEME').length).toBeGreaterThan(0);
      expect(new Set(env(template, 'MOBILE_APP_SCHEME'))).toEqual(new Set(['nz.tak.app']));
      expect(new Set(env(template, 'MOBILE_APP_SCHEMES'))).toEqual(new Set(['nz.tak.app,io.cloudtak.app']));
    });

    it('is set by cdk.json, so that the schemes are a deployed setting and not only a default in the code', () => {
      const template = synth({ oidcEnabled: true });
      expect(new Set(env(template, 'MOBILE_APP_SCHEME'))).toEqual(new Set(['nz.tak.app']));
      expect(new Set(env(template, 'MOBILE_APP_SCHEMES'))).toEqual(new Set(['nz.tak.app,io.cloudtak.app']));
    });

    it('sets nothing when the config names none, which leaves the code default of nz.tak.app only', () => {
      const template = synth({ oidcEnabled: true, mobileAppScheme: undefined, mobileAppSchemes: undefined });
      expect(env(template, 'MOBILE_APP_SCHEME')).toEqual([]);
      expect(env(template, 'MOBILE_APP_SCHEMES')).toEqual([]);
    });
  });
});
