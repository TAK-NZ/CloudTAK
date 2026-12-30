import * as vm from 'vm';
import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Template } from 'aws-cdk-lib/assertions';
import { PMTilesEfs } from '../../../lib/constructs/pmtiles-efs';

describe('PMTilesEfs', () => {
  it('cleanup Lambda: inline code loads as CommonJS and exports a handler', () => {
    const stack = new cdk.Stack(new cdk.App(), 'TestStack');
    new PMTilesEfs(stack, 'PMTilesEfs', {
      envConfig: { stackName: 'Test' } as any,
      vpc: new ec2.Vpc(stack, 'Vpc'),
      kmsKey: new kms.Key(stack, 'Key')
    });

    const [fn] = Object.values(Template.fromStack(stack).findResources('AWS::Lambda::Function'));
    const exports: { handler?: unknown } = {};
    // Lambda loads inline code as index.js with no package.json: ES module syntax fails to compile here too
    new vm.Script(fn.Properties.Code.ZipFile).runInNewContext({ exports, require });

    expect(typeof exports.handler).toBe('function');
  });
});
