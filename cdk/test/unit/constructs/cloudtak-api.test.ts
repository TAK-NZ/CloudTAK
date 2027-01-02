import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { CloudTakApi } from '../../../lib/constructs/cloudtak-api';
import { CDKTestHelper } from '../../__helpers__/cdk-test-utils';
import { MOCK_CONFIGS } from '../../__fixtures__/mock-configs';

// The plain "creates a FARGATE service / awsvpc task definition" restatements
// were removed — the full-stack synth in stack-synth.test.ts already exercises
// the API service. What remains is the one wiring detail the synth does not
// assert: the ETL repository name injected into the container environment,
// which the ETL layer subsystem reads.
function buildTemplate(stackId: string, envConfig = MOCK_CONFIGS.DEV_TEST): Template {
  const app = new App();
  const stack = new Stack(app, stackId, {
    env: { account: '123456789012', region: 'us-east-1' }
  });
  const infrastructure = CDKTestHelper.createMockInfrastructure(stack);
  const { vpc, ecsCluster, ecsSecurityGroup } = infrastructure;
  const ecrRepository = CDKTestHelper.createMockEcrRepository(stack);
  
  const targetGroup = new elbv2.ApplicationTargetGroup(stack, 'TestTargetGroup', {
    vpc,
    port: 5000,
    protocol: elbv2.ApplicationProtocol.HTTP,
    targetType: elbv2.TargetType.IP
  });

  const signingSecret3 = secretsmanager.Secret.fromSecretCompleteArn(stack, 'SigningSecret3', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:test-secret3-AbCdEf');
  const dbSecret3 = secretsmanager.Secret.fromSecretCompleteArn(stack, 'DatabaseSecret3', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:db-secret3-AbCdEf');
  const geofenceSecret3 = secretsmanager.Secret.fromSecretCompleteArn(stack, 'GeofenceSecret3', 'arn:aws:secretsmanager:us-east-1:123456789012:secret:geofence-secret3-AbCdEf');

  const etlEcrRepository3 = CDKTestHelper.createMockEcrRepository(stack, 'EtlEcrRepository3');

  new CloudTakApi(stack, 'TestCloudTakApi', {
    environment: 'dev-test',
    envConfig,
    ecsCluster,
    vpc,
    ecsSecurityGroup,
    mediaSecurityGroup: ecsSecurityGroup,
    ecrRepository,
    etlEcrRepository: etlEcrRepository3,
    albTargetGroup: targetGroup,
    assetBucketName: 'test-bucket',
    serviceUrl: 'https://test.example.com',
    signingSecret: signingSecret3,
    geofenceSecret: geofenceSecret3,
    databaseHostname: 'db.example.com',
    databaseSecret: dbSecret3,
    connectionStringSecret: dbSecret3
  });

  return Template.fromStack(stack);
}
describe('CloudTakApi Construct', () => {
  it('sets ETL ECR repository name in environment variables', () => {
    const template = buildTemplate('TestStack3');
    const taskDefs = template.findResources('AWS::ECS::TaskDefinition');
    const taskDef = Object.values(taskDefs)[0];
    const containerDef = taskDef.Properties.ContainerDefinitions[0];
    const envVars = containerDef.Environment;
    
    expect(envVars).toContainEqual({
      Name: 'ECR_TASKS_REPOSITORY_NAME',
      Value: 'mock-ecr-repository'
    });
  });
  it.each([
    [undefined, 'false'],
    [false, 'false'],
    [true, 'true'],
  ])('sets MEDIA_SHARE_LINKS for enableShareLinks %p to %s', (enableShareLinks, value) => {
    const envConfig = { ...MOCK_CONFIGS.DEV_TEST, mediainfra: { ...MOCK_CONFIGS.DEV_TEST.mediainfra, enableShareLinks } };
    const template = buildTemplate('TestStackShareLinks', envConfig);
    const taskDef = Object.values(template.findResources('AWS::ECS::TaskDefinition'))[0] as any;
    expect(taskDef.Properties.ContainerDefinitions[0].Environment).toContainEqual({ Name: 'MEDIA_SHARE_LINKS', Value: value });
  });

  it.each([
    [undefined, 'true'],
    [true, 'true'],
    [false, 'false'],
  ])('writes the share::broadcast setting for enableBroadcastToAll %p as %s', (enableBroadcastToAll, value) => {
    const envConfig = { ...MOCK_CONFIGS.DEV_TEST, cloudtak: { ...MOCK_CONFIGS.DEV_TEST.cloudtak, enableBroadcastToAll } };
    const template = buildTemplate('TestStackBroadcast', envConfig);
    const taskDef = Object.values(template.findResources('AWS::ECS::TaskDefinition'))[0] as any;
    expect(taskDef.Properties.ContainerDefinitions[0].Environment).toContainEqual({ Name: 'CLOUDTAK_Config_share_broadcast', Value: value });
  });

  it('gives the container only the break-glass username, never its password', () => {
    const template = buildTemplate('TestStackBreakGlass');
    const taskDef = Object.values(template.findResources('AWS::ECS::TaskDefinition'))[0] as any;
    const container = taskDef.Properties.ContainerDefinitions[0];
    expect(container.Environment).toContainEqual({ Name: 'CLOUDTAK_ADMIN_USERNAME', Value: 'ckadmin' });
    const secretNames = (container.Secrets || []).map((s: any) => s.Name);
    expect(secretNames).not.toContain('CLOUDTAK_ADMIN_PASSWORD');
    expect(secretNames).not.toContain('CLOUDTAK_ADMIN_USERNAME');
    expect(JSON.stringify(template.toJSON())).not.toContain('Admin-Password');
  });
});
