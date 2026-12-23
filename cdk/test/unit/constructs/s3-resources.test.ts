import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { S3Resources } from '../../../lib/constructs/s3-resources';
import { CDKTestHelper } from '../../__helpers__/cdk-test-utils';
import { MOCK_CONFIGS } from '../../__fixtures__/mock-configs';

// The bare "creates without errors" smoke case was removed — the full-stack
// synth in stack-synth.test.ts already exercises S3Resources end to end. What
// remains here are the conditional branches (encryption, versioning flag,
// removalPolicy, optional event-notification Lambda) that the synth does not
// vary.
describe('S3Resources Construct', () => {
  it('creates S3 bucket with encryption', () => {
    const app = new App();
    const stack = new Stack(app, 'TestStack', {
      env: { account: '123456789012', region: 'us-east-1' }
    });
    const kmsKey = CDKTestHelper.createMockInfrastructure(stack).kmsKey;

    new S3Resources(stack, 'TestS3Resources', {
      envConfig: MOCK_CONFIGS.DEV_TEST,
      kmsKey
    });

    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: 'aws:kms'
            }
          }
        ]
      }
    });
  });

  it('creates S3 bucket with versioning enabled', () => {
    const app = new App();
    const stack = new Stack(app, 'TestStack2', {
      env: { account: '123456789012', region: 'us-east-1' }
    });
    const kmsKey = CDKTestHelper.createMockInfrastructure(stack).kmsKey;
    const prodConfig = { ...MOCK_CONFIGS.PROD };
    prodConfig.s3.enableVersioning = true;

    new S3Resources(stack, 'TestS3Resources', {
      envConfig: prodConfig,
      kmsKey
    });

    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: {
        Status: 'Enabled'
      }
    });
  });

  it('creates S3 bucket with RETAIN removal policy', () => {
    const app = new App();
    const stack = new Stack(app, 'TestStack3', {
      env: { account: '123456789012', region: 'us-east-1' }
    });
    const kmsKey = CDKTestHelper.createMockInfrastructure(stack).kmsKey;
    const retainConfig = { ...MOCK_CONFIGS.PROD };
    retainConfig.general.removalPolicy = 'retain';

    new S3Resources(stack, 'TestS3Resources', {
      envConfig: retainConfig,
      kmsKey
    });

    const template = Template.fromStack(stack);
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain'
    });
  });

  it('creates S3 bucket with event notification when Lambda provided', () => {
    const app = new App();
    const stack = new Stack(app, 'TestStack4', {
      env: { account: '123456789012', region: 'us-east-1' }
    });
    const kmsKey = CDKTestHelper.createMockInfrastructure(stack).kmsKey;
    const mockLambda = lambda.Function.fromFunctionArn(
      stack, 'MockLambda',
      'arn:aws:lambda:us-east-1:123456789012:function:test-function'
    );

    const s3Resources = new S3Resources(stack, 'TestS3Resources', {
      envConfig: MOCK_CONFIGS.DEV_TEST,
      kmsKey,
      eventLambda: mockLambda
    });

    expect(s3Resources.assetBucket).toBeDefined();
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'tak-devtest-cloudtak-us-east-1-123456789012-assets'
    });
  });
  it('expires unfinished uploads when a retention is set, and keeps them when it is not', () => {
    const withDays = new Stack(new App(), 'TestStackUploads', { env: { account: '123456789012', region: 'us-east-1' } });
    new S3Resources(withDays, 'TestS3Resources', {
      envConfig: { ...MOCK_CONFIGS.DEV_TEST, s3: { ...MOCK_CONFIGS.DEV_TEST.s3, uploadRetentionDays: 7 } },
      kmsKey: CDKTestHelper.createMockInfrastructure(withDays).kmsKey
    });
    Template.fromStack(withDays).hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({ Id: 'ExpireUnfinishedUploads', Prefix: 'upload/', Status: 'Enabled', ExpirationInDays: 7 }),
          Match.objectLike({ Id: 'ExpireUploadDeleteMarkers', Prefix: 'upload/', ExpiredObjectDeleteMarker: true }),
        ])
      }
    });

    const without = new Stack(new App(), 'TestStackNoUploads', { env: { account: '123456789012', region: 'us-east-1' } });
    new S3Resources(without, 'TestS3Resources', {
      envConfig: { ...MOCK_CONFIGS.DEV_TEST, s3: { enableVersioning: false } },
      kmsKey: CDKTestHelper.createMockInfrastructure(without).kmsKey
    });
    const bucket = Object.values(Template.fromStack(without).findResources('AWS::S3::Bucket'))[0] as { Properties: Record<string, unknown> };
    expect(bucket.Properties.LifecycleConfiguration).toBeUndefined();
  });
});