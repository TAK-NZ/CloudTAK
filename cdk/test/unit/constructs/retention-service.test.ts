import { App, Stack } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { RetentionService } from '../../../lib/constructs/retention-service';
import { MOCK_CONFIGS } from '../../__fixtures__/mock-configs';
import { CDKTestHelper } from '../../__helpers__/cdk-test-utils';

const KMS_KEY_ARN = 'arn:aws:kms:us-west-2:123456789012:key/12345678-1234-1234-1234-123456789012';

describe('RetentionService Construct', () => {
  function build() {
    const app = new App({
      context: { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-test' }
    });
    const stack = new Stack(app, 'TAK-Test-CloudTAK', {
      env: { account: '123456789012', region: 'us-west-2' }
    });
    const vpc = CDKTestHelper.createMockVpc(stack);
    const { dbSecret, signingSecret } = CDKTestHelper.createMockSecrets(stack);
    const cluster = ecs.Cluster.fromClusterAttributes(stack, 'Cluster', {
      clusterName: 'TAK-Test-BaseInfra',
      vpc,
      securityGroups: []
    });

    new RetentionService(stack, 'RetentionService', {
      envConfig: MOCK_CONFIGS.DEV_TEST,
      vpc,
      ecsCluster: cluster,
      ecrRepository: CDKTestHelper.createMockEcrRepository(stack),
      assetBucketName: 'test-bucket',
      serviceUrl: 'map.test.com',
      connectionStringSecret: dbSecret,
      signingSecret,
      kmsKey: CDKTestHelper.createMockKmsKey(stack)
    });

    return Template.fromStack(stack);
  }

  const template = build();

  it('runs the retention job once a day on Fargate', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 day)',
      State: 'ENABLED'
    });
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Cpu: '256',
      Memory: '512',
      RuntimePlatform: { CpuArchitecture: 'ARM64' },
      ContainerDefinitions: [Match.objectLike({
        Command: ['npm', 'run', 'run-once'],
        Secrets: Match.arrayWith([
          Match.objectLike({ Name: 'POSTGRES' }),
          Match.objectLike({ Name: 'SigningSecret' })
        ])
      })]
    });
  });

  // The task never starts when ECS cannot decrypt the secrets it injects, which leaves an empty log group
  it('lets the execution role decrypt the KMS encrypted secrets through Secrets Manager', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: Match.stringLikeRegexp('RetentionExecutionRole') }],
      PolicyDocument: {
        Statement: Match.arrayWith([{
          Action: 'kms:Decrypt',
          Condition: {
            StringEquals: { 'kms:ViaService': 'secretsmanager.us-west-2.amazonaws.com' }
          },
          Effect: 'Allow',
          Resource: KMS_KEY_ARN
        }])
      }
    });
  });
});
