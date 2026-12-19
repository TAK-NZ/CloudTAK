/**
 * Session manager wiring (cloudtak.sessionManagerEnabled).
 *
 * One generated Secrets Manager token has to reach the CloudTAK API container as SESSION_MANAGER_TOKEN, and its ARN
 * is exported for TAKTeamManager. The flag is opt-in in code (unset means off) and switched on in cdk.json.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { synthTemplate } from '../../__helpers__/synth-stack';

const CONTEXT = { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha' };

function devTestConfig(cloudtak: Record<string, unknown>): Record<string, unknown> {
  const cdkJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../cdk.json'), 'utf-8'));
  const base = cdkJson.context['dev-test'];
  return { ...base, cloudtak: { ...base.cloudtak, ...cloudtak } };
}

function synth(cloudtak: Record<string, unknown>): Template {
  return synthTemplate('dev-test', { ...CONTEXT, 'dev-test': devTestConfig(cloudtak) });
}

function containerSecretNames(template: Template): string[] {
  const defs = template.findResources('AWS::ECS::TaskDefinition');
  const names: string[] = [];
  for (const def of Object.values(defs)) {
    for (const container of (def as any).Properties.ContainerDefinitions || []) {
      for (const secret of container.Secrets || []) names.push(secret.Name);
    }
  }
  return names;
}

function secretsOfTaskDefinitions(template: Template): Array<{ family: string; names: string[] }> {
  const defs = template.findResources('AWS::ECS::TaskDefinition');
  return Object.values(defs).map((def: any) => ({
    family: String(def.Properties.Family),
    names: (def.Properties.ContainerDefinitions || []).flatMap((c: any) => (c.Secrets || []).map((s: any) => s.Name)),
  }));
}

describe('cloudtak.sessionManagerEnabled', () => {
  describe('off', () => {
    const template = synth({ sessionManagerEnabled: false });

    it('creates no session manager token and exports nothing', () => {
      const secrets = template.findResources('AWS::SecretsManager::Secret', {
        Properties: { Name: Match.stringLikeRegexp('SessionManagerToken') },
      });
      expect(Object.keys(secrets)).toHaveLength(0);
      expect(Object.keys(template.toJSON().Outputs || {})).not.toContain('SessionManagerTokenSecretArn');
    });

    it('leaves SESSION_MANAGER_TOKEN out of every container', () => {
      expect(containerSecretNames(template)).not.toContain('SESSION_MANAGER_TOKEN');
    });
  });

  describe('unset', () => {
    it('means off', () => {
      const cdkJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../cdk.json'), 'utf-8'));
      const base = cdkJson.context['dev-test'];
      const { sessionManagerEnabled: _removed, ...cloudtak } = base.cloudtak;
      const template = synthTemplate('dev-test', { ...CONTEXT, 'dev-test': { ...base, cloudtak } });
      expect(containerSecretNames(template)).not.toContain('SESSION_MANAGER_TOKEN');
    });
  });

  describe('on', () => {
    const template = synth({ sessionManagerEnabled: true });

    it('is on in the shipped dev-test and prod config', () => {
      const cdkJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../cdk.json'), 'utf-8'));
      for (const env of ['dev-test', 'prod']) {
        expect(cdkJson.context[env].cloudtak.sessionManagerEnabled).toBe(true);
      }
    });

    it('generates one 48 character token in Secrets Manager', () => {
      template.hasResourceProperties('AWS::SecretsManager::Secret', {
        Name: Match.stringLikeRegexp('-CloudTAK-SessionManagerToken$'),
        GenerateSecretString: Match.objectLike({ PasswordLength: 48, ExcludePunctuation: true }),
      });
    });

    it('hands the token to the CloudTAK API as SESSION_MANAGER_TOKEN, to the same tiers that hold the SCIM token and no others', () => {
      const defs = secretsOfTaskDefinitions(template);
      const withToken = defs.filter((d) => d.names.includes('SESSION_MANAGER_TOKEN'));
      const withScim = defs.filter((d) => d.names.includes('SCIM_TOKEN'));
      // Anti-vacuity: at least one task definition carries it, and the two tokens travel together
      expect(withToken.length).toBeGreaterThan(0);
      expect(withToken.map((d) => d.family).sort()).toEqual(withScim.map((d) => d.family).sort());
    });

    it('exports the secret ARN for TAKTeamManager', () => {
      template.hasOutput('SessionManagerTokenSecretArn', {
        Export: { Name: Match.stringLikeRegexp('-CloudTAK-SessionManagerTokenSecretArn$') },
      });
    });
  });
});
