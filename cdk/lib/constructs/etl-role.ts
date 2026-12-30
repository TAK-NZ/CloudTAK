import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { ContextEnvironmentConfig } from '../stack-config';

export interface EtlRoleProps {
  envConfig: ContextEnvironmentConfig;
}

/**
 * Execution role shared by every ETL layer Lambda. A layer runs an image the operator chose, so the role holds only
 * what a layer needs: its own queues and its logs. Layers reach CloudTAK through its API, with the token in their
 * environment. The stack adds read access to inbound mail (see cloudtak-stack.ts).
 */
export class EtlRole extends Construct {
  public readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: EtlRoleProps) {
    super(scope, id);

    const { envConfig } = props;

    this.role = new iam.Role(this, 'ETLFunctionRole', {
      roleName: `TAK-${envConfig.stackName}-CloudTAK-etl`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Execution role for CloudTAK ETL Lambda functions',
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')
      ],
      inlinePolicies: {
        'etl-policy': new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                'sqs:SendMessage',
                'sqs:ChangeMessageVisibility',
                'sqs:DeleteMessage',
                'sqs:GetQueueUrl',
                'sqs:GetQueueAttributes',
                'sqs:ReceiveMessage'
              ],
              resources: [
                `arn:${cdk.Stack.of(this).partition}:sqs:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:TAK-${envConfig.stackName}-CloudTAK-layer-*`
              ]
            })
          ]
        })
      }
    });
  }
}
