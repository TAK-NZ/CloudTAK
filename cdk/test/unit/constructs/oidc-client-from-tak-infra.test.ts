/**
 * The client ID and the client secret of the CloudTAK OIDC provider come from TakInfra (B-TAK-06).
 *
 * TakInfra is deployed before this stack and trusts the application in TAK Server, so it fixes the client ID and generates the
 * secret; the setup Lambda creates the Authentik provider with them. These tests pin the imports, that the secret no longer passes
 * through the custom resource, and that the tasks wait for the Lambda.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Template } from 'aws-cdk-lib/assertions';
import { synthTemplate } from '../../__helpers__/synth-stack';

const CONTEXT = { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha' };

function synth(cloudtak: Record<string, unknown> = {}): Template {
  const cdkJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../cdk.json'), 'utf-8'));
  const base = cdkJson.context['dev-test'];
  return synthTemplate('dev-test', { ...CONTEXT, 'dev-test': { ...base, cloudtak: { ...base.cloudtak, ...cloudtak } } });
}

function oidcLambda(template: Template): { logicalId: string; env: Record<string, any> } {
  const fns = template.findResources('AWS::Lambda::Function', {
    Properties: { Environment: { Variables: { APPLICATION_SLUG: 'cloudtak' } } },
  });
  const [[logicalId, fn]] = Object.entries(fns);
  return { logicalId, env: (fn as any).Properties.Environment.Variables };
}

describe('OIDC client ID and secret from TakInfra', () => {
  const template = synth({ oidcEnabled: true });

  it('imports the client ID and the secret ARN from TakInfra and passes both to the setup Lambda', () => {
    const { env } = oidcLambda(template);
    expect(JSON.stringify(env.CLIENT_ID)).toContain('-TakInfra-CloudTakOidcClientId');
    expect(JSON.stringify(env.CLIENT_SECRET_ARN)).toContain('-TakInfra-CloudTakOidcClientSecretArn');
  });

  it('launches the application at the web root, which starts SSO with a challenge of its own', () => {
    const { env } = oidcLambda(template);
    expect(env.LAUNCH_URL).toEqual({
      'Fn::Join': ['', ['https://map.', { 'Fn::ImportValue': 'TAK-Dev-BaseInfra-HostedZoneName' }, '/']],
    });
  });

  it('creates no secret of its own for the client secret any more', () => {
    const secrets = template.findResources('AWS::SecretsManager::Secret');
    const names = Object.values(secrets).map((s: any) => JSON.stringify(s.Properties.Name ?? ''));
    expect(names.filter(n => n.includes('AuthentikClientSecret'))).toHaveLength(0);
  });

  it('the custom resource neither gets nor returns a secret: only the client ID is a property', () => {
    const resources = template.findResources('AWS::CloudFormation::CustomResource');
    const setup = Object.values(resources).find((r: any) => r.Properties.CloudTakUrl !== undefined) as any;
    expect(setup).toBeDefined();
    expect(JSON.stringify(setup.Properties.ClientId)).toContain('CloudTakOidcClientId');
    expect(JSON.stringify(setup.Properties)).not.toMatch(/secret/i);
    // nothing reads Fn::GetAtt ... clientSecret any more
    expect(JSON.stringify(template.toJSON())).not.toContain('clientSecret');
  });

  it('the Lambda may read the TakInfra secret', () => {
    const { logicalId } = oidcLambda(template);
    const policies = Object.values(template.findResources('AWS::IAM::Policy')) as any[];
    const reading = policies.filter(p => JSON.stringify(p.Properties.Roles ?? []).includes(logicalId.replace(/Function.*$/, '')) || JSON.stringify(p.Properties.PolicyDocument).includes('CloudTakOidcClientSecretArn'));
    expect(JSON.stringify(reading.map(p => p.Properties.PolicyDocument))).toContain('CloudTakOidcClientSecretArn');
  });

  it('the API container gets the client ID from the import and the secret from TakInfra, as before', () => {
    const defs = Object.values(template.findResources('AWS::ECS::TaskDefinition')) as any[];
    const containers = defs.flatMap(d => d.Properties.ContainerDefinitions);
    const withSecret = containers.filter(c => (c.Secrets || []).some((s: any) => s.Name === 'OIDC_CLIENT_SECRET'));
    expect(withSecret.length).toBeGreaterThan(0);
    for (const c of withSecret) {
      const entry = c.Secrets.find((s: any) => s.Name === 'OIDC_CLIENT_SECRET');
      expect(JSON.stringify(entry.ValueFrom)).toContain('CloudTakOidcClientSecretArn');
      const id = c.Environment.find((e: any) => e.Name === 'OIDC_CLIENT_ID');
      expect(JSON.stringify(id.Value)).toContain('CloudTakOidcClientId');
    }
  });

  it('the services wait for the setup custom resource, because it sets the secret on the provider', () => {
    const resources = template.findResources('AWS::CloudFormation::CustomResource');
    const [setupId] = Object.entries(resources).find(([, r]: any) => r.Properties.CloudTakUrl !== undefined) as [string, any];
    const services = Object.values(template.findResources('AWS::ECS::Service')) as any[];
    const cloudtakServices = services.filter(s => JSON.stringify(s.Properties.TaskDefinition ?? '').length > 0);
    expect(cloudtakServices.length).toBeGreaterThan(0);
    const waiting = cloudtakServices.filter(s => (s.DependsOn ?? []).includes(setupId));
    expect(waiting.length).toBeGreaterThan(0);
  });

  it('without OIDC nothing is imported from TakInfra for it', () => {
    const off = synth({ oidcEnabled: false, scimEnabled: false });
    expect(JSON.stringify(off.toJSON())).not.toContain('CloudTakOidcClientId');
  });
});

describe('the signing key pair comes from TakInfra', () => {
  const template = synth({ oidcEnabled: true });
  it('imports the key pair name from TakInfra and passes it to the setup Lambda, which signs the provider with it', () => {
    const { env } = oidcLambda(template);
    expect(JSON.stringify(env.SIGNING_KEY_NAME)).toContain('-TakInfra-TakServerOidcSigningKeyName');
  });
  it('a change of the key pair name updates the custom resource (the name is one of its properties)', () => {
    const resources = template.findResources('AWS::CloudFormation::CustomResource');
    const setup = Object.values(resources).find((r: any) => r.Properties.CloudTakUrl !== undefined) as any;
    expect(JSON.stringify(setup.Properties.SigningKeyName)).toContain('TakServerOidcSigningKeyName');
  });
  it('without OIDC the key pair name is not imported', () => {
    const off = synth({ oidcEnabled: false, scimEnabled: false });
    expect(JSON.stringify(off.toJSON())).not.toContain('TakServerOidcSigningKeyName');
  });
});
