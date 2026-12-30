import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { EtlRole } from '../../../lib/constructs/etl-role';
import { MOCK_CONFIGS } from '../../__fixtures__/mock-configs';

describe('EtlRole Construct', () => {
  let app: cdk.App;
  let stack: cdk.Stack;
  let template: Template;

  beforeEach(() => {
    app = new cdk.App();
    stack = new cdk.Stack(app, 'TestStack');
    
    
    new EtlRole(stack, 'TestEtlRole', {
      envConfig: MOCK_CONFIGS.DEV_TEST
    });
    
    template = Template.fromStack(stack);
  });

  test('creates IAM role for Lambda', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [{
          Effect: 'Allow',
          Principal: { Service: 'lambda.amazonaws.com' },
          Action: 'sts:AssumeRole'
        }]
      }
    });
  });

  // A layer runs an image the operator chose, so the role holds only what a layer needs
  test('grants a layer its own queues and nothing else', () => {
    const roles = Object.values(template.findResources('AWS::IAM::Role'));
    expect(roles).toHaveLength(1);
    const statements = (roles[0].Properties.Policies ?? []).flatMap((p: any) => p.PolicyDocument.Statement);
    const actions: string[] = statements.flatMap((s: any) => ([] as string[]).concat(s.Action));
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.filter((a) => !a.startsWith('sqs:'))).toEqual([]);
    expect(JSON.stringify(statements)).toContain(':TAK-DevTest-CloudTAK-layer-*');
    expect(template.findResources('AWS::IAM::Policy')).toEqual({});
  });

  test('attaches no managed policy beyond basic execution', () => {
    const [role] = Object.values(template.findResources('AWS::IAM::Role'));
    expect(role.Properties.ManagedPolicyArns).toHaveLength(1);
    expect(JSON.stringify(role.Properties.ManagedPolicyArns)).toContain('service-role/AWSLambdaBasicExecutionRole');
  });
});
