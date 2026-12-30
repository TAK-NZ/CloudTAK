/**
 * Full-stack synth-smoke + behavioral/safety assertions for CloudTakStack.
 *
 * These are the highest-value CDK tests in the suite: the synth-smoke cases
 * catch the failure that actually happens in practice (a stack that no longer
 * synthesizes), and the behavioral cases assert only properties whose meaning
 * goes beyond restating construct code — prod data-loss safety, feature-flag
 * wiring, and the cross-stack export contract other stacks import by name.
 *
 * Each stack variant is synthesized once and the resulting Template is reused
 * across assertions, so the whole file pays for roughly four synths.
 */
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as childProcess from 'node:child_process';
import { synthTemplate, synthStack, dockerImageAssets, EnvType } from '../__helpers__/synth-stack';

// The prebuilt-image path resolves image tags from a cloudtakImageTag context
// value that CI supplies (e.g. `cloudtak-<sha>`); without it the events and
// retention services throw at synth. Mirror that here.
const PREBUILT_CONTEXT = { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha' };
const LOCAL_CONTEXT = { usePreBuiltImages: false };

// Cache one Template per variant so the file synthesizes each stack only once.
const cache = new Map<string, Template>();
function template(envType: EnvType, prebuilt: boolean): Template {
  const key = `${envType}:${prebuilt}`;
  if (!cache.has(key)) {
    cache.set(key, synthTemplate(envType, prebuilt ? PREBUILT_CONTEXT : LOCAL_CONTEXT));
  }
  return cache.get(key)!;
}

describe('CloudTakStack synth smoke', () => {
  // Each environment, each image path. If the stack stops synthesizing, this
  // is the first thing that goes red.
  it.each([
    ['dev-test', false],
    ['dev-test', true],
    ['prod', false],
    ['prod', true],
  ] as [EnvType, boolean][])(
    'synthesizes for %s (prebuilt images=%s)',
    (envType, prebuilt) => {
      expect(() => template(envType, prebuilt)).not.toThrow();
    }
  );
});

describe('database safety shape', () => {
  it('prod cluster has deletion protection and provisioned instances', () => {
    const t = template('prod', true);

    t.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      DeletionProtection: true,
    });

    // prod runs provisioned instances (cdk.json: instanceClass db.t4g.large,
    // instanceCount 2), not serverless. Shipping prod as serverless/single is a
    // real regression.
    t.resourceCountIs('AWS::RDS::DBInstance', 2);
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      DBInstanceClass: 'db.t4g.large',
    });
  });

  it('dev-test cluster is destroyable and provisioned', () => {
    const t = template('dev-test', true);

    // dev-test must NOT carry deletion protection — otherwise teardown of
    // ephemeral environments silently fails.
    t.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      DeletionProtection: false,
      ServerlessV2ScalingConfiguration: Match.absent(),
      // The Data API is unsupported on T classes; the cluster must disable it explicitly so a
      // cluster that had it enabled can move off db.serverless.
      EnableHttpEndpoint: false,
    });

    // dev-test runs one small provisioned writer (cdk.json: db.t4g.medium).
    // Serverless v2 sat at about 3 ACU all day, which cost about 5x as much.
    t.resourceCountIs('AWS::RDS::DBInstance', 1);
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      DBInstanceClass: 'db.t4g.medium',
    });
  });
});

describe('feature-flag-gated wiring: usePreBuiltImages', () => {
  // The flag switches the container image source. We detect the branch from the
  // ECS task-definition container images:
  //  - local build   -> images point at the CDK bootstrap asset repo
  //                      (cdk-hnb659fds-container-assets-...)
  //  - prebuilt (CI)  -> images resolve from the imported BaseInfra ECR repo
  //                      (TAK-<Env>-BaseInfra-EcrArtifactsRepoArn)
  const BOOTSTRAP_ASSET_REPO = 'container-assets';
  const BASEINFRA_ECR_IMPORT = 'BaseInfra-EcrArtifactsRepoArn';

  function containerImagesJson(t: Template): string {
    const resources = t.toJSON().Resources as Record<string, any>;
    const images: unknown[] = [];
    for (const r of Object.values(resources)) {
      if (r.Type === 'AWS::ECS::TaskDefinition') {
        for (const c of r.Properties?.ContainerDefinitions ?? []) {
          images.push(c.Image);
        }
      }
    }
    return JSON.stringify(images);
  }

  it('local build path sources images from CDK Docker assets', () => {
    const images = containerImagesJson(template('dev-test', false));
    expect(images).toContain(BOOTSTRAP_ASSET_REPO);
    expect(images).not.toContain(BASEINFRA_ECR_IMPORT);
  });

  it('prebuilt path sources images from the imported BaseInfra ECR repo', () => {
    const images = containerImagesJson(template('dev-test', true));
    expect(images).toContain(BASEINFRA_ECR_IMPORT);
    expect(images).not.toContain(BOOTSTRAP_ASSET_REPO);
  });
});

describe('cross-stack export contract', () => {
  // Other stacks import these by name. A rename here breaks a consumer stack,
  // so the export names are a contract worth pinning. Names are derived from
  // envConfig.stackName ('Prod') and the stack name ('TAK-Prod-CloudTAK').
  it('exports the names consumer stacks import', () => {
    const t = template('prod', true);
    const outputs = (t.toJSON().Outputs ?? {}) as Record<string, any>;
    const exportNames = Object.values(outputs)
      .map((o) => o.Export?.Name)
      .filter(Boolean);

    const expected = [
      'TAK-Prod-CloudTAK-ApiURL',
      'TAK-Prod-CloudTAK-SigningSecret',
      'TAK-Prod-CloudTAK-MediaSecret',
      'TAK-Prod-CloudTAK-EtlEcrRepoArn',
      'TAK-Prod-CloudTAK-MediaUrl',
      'TAK-Prod-CloudTAK-etl-role',
      'TAK-Prod-CloudTAK-ServiceURL',
      'TAK-Prod-CloudTAK-DatabaseEndpoint',
      'TAK-Prod-CloudTAK-AssetBucket',
    ];

    for (const name of expected) {
      expect(exportNames).toContain(name);
    }
  });
});

describe('alarm wiring', () => {
  // Guards the plumbing in cloudtak-stack.ts: the Alarms construct's new props
  // are optional, so dropping one from the stack would silently remove alarms.
  it('wires hub ALB, target group health, PMTiles and retention alarms', () => {
    const t = template('dev-test', true);
    const names = Object.values(t.findResources('AWS::CloudWatch::Alarm'))
      .map((r: any) => JSON.stringify(r.Properties.AlarmName));
    const has = (fragment: string) => names.some(n => n.includes(fragment));

    for (const fragment of [
      'CloudTAK-Hub-AlarmHTTPCodeELB5XX',
      'CloudTAK-Hub-AlarmP99Latency',
      'CloudTAK-HealthyHostCount',
      'CloudTAK-Stateful-HealthyHostCount',
      'CloudTAK-Hub-HealthyHostCount',
      'CloudTAK-PMTilesLambdaErrors',
      'CloudTAK-PMTilesApiP99Latency',
      'CloudTAK-RetentionFailedInvocations',
      'CloudTAK-RetentionErrors',
    ]) {
      expect(has(fragment)).toBe(true);
    }
    t.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: '"error -"' });
  });

  // FreeLocalStorage is only published for provisioned Aurora, so the alarm must
  // follow the database's instance class. Both profiles are provisioned now, so
  // the serverless case is covered by forcing `instanceClass=db.serverless`.
  it('creates the FreeLocalStorage alarm only for provisioned clusters', () => {
    const count = (t: Template) => Object.values(
      t.findResources('AWS::CloudWatch::Alarm')
    ).filter((r: any) => r.Properties.MetricName === 'FreeLocalStorage').length;
    expect(count(template('dev-test', true))).toBe(1);
    expect(count(template('prod', true))).toBe(1);
    expect(count(synthTemplate('dev-test', {
      ...PREBUILT_CONTEXT,
      instanceClass: 'db.serverless',
    }))).toBe(0);
  });
});

describe('permissions match the names of what they are for', () => {
  const t = template('dev-test', true);
  const roles = Object.entries(t.findResources('AWS::IAM::Role')) as [string, any][];
  const statementsOf = (match: string) => roles
    .filter(([id]) => id.startsWith(match))
    .flatMap(([, r]) => r.Properties.Policies ?? [])
    .flatMap((p: any) => p.PolicyDocument.Statement);
  const has = (s: any, action: string) => ([] as string[]).concat(s.Action).includes(action);
  const apiStatements = statementsOf('CloudTakApiTaskRole');

  it('lets the API send to layer queues, which are named after the layer stack', () => {
    const send = apiStatements.find((s) => has(s, 'sqs:SendMessage'));
    expect(JSON.stringify(send.Resource)).toContain(':TAK-Dev-CloudTAK-layer-*');
  });

  it('lets the API hand API Gateway the role of the webhooks stack, whatever it is called', () => {
    const webhooksRole = roles.find(([id]) => id.startsWith('WebhooksWebhooksAPIGatewayRole'))![1];
    const pass = apiStatements.find((s) =>
      has(s, 'iam:PassRole') && s.Condition?.StringEquals?.['iam:PassedToService'] === 'apigateway.amazonaws.com');
    expect(JSON.stringify(pass.Resource)).toContain(`:role/${webhooksRole.Properties.RoleName}`);
  });

  it('limits every PassRole of the API to the service which runs as the role', () => {
    const passes = apiStatements.filter((s) => has(s, 'iam:PassRole'));
    expect(passes.length).toBe(3);
    for (const pass of passes) expect(pass.Condition?.StringEquals?.['iam:PassedToService']).toBeDefined();
  });

  it('reads no secret of another stack by wildcard', () => {
    for (const role of ['CloudTakApiTaskRole', 'EventsServiceEventsTaskRole', 'RetentionServiceRetentionTaskRole']) {
      for (const s of statementsOf(role).filter((s) => has(s, 'secretsmanager:Get*'))) {
        expect(JSON.stringify(s.Resource)).not.toContain(':secret:TAK-Dev-*');
      }
    }
    for (const role of ['EventsServiceEventsTaskRole', 'RetentionServiceRetentionTaskRole']) {
      expect(statementsOf(role).length).toBeGreaterThan(0);
      expect(JSON.stringify(statementsOf(role))).not.toContain('secretsmanager:');
    }
  });

  it('keeps secrets out of the environment of every task and function', () => {
    const environments = [
      ...Object.values(t.findResources('AWS::ECS::TaskDefinition'))
        .flatMap((r: any) => r.Properties.ContainerDefinitions)
        .flatMap((c: any) => c.Environment ?? []),
      ...Object.values(t.findResources('AWS::Lambda::Function'))
        .flatMap((r: any) => Object.entries(r.Properties.Environment?.Variables ?? {}).map(([Name, Value]) => ({ Name, Value }))),
    ];
    expect(environments.length).toBeGreaterThan(0);
    expect(environments.filter((e: any) => /resolve:secretsmanager/.test(JSON.stringify(e.Value)))).toEqual([]);
  });
});

describe('tile service wiring', () => {
  const t = template('dev-test', true);
  const tiles = () => Object.values(t.findResources('AWS::Lambda::Function'))
    .find((r: any) => r.Properties.FunctionName === 'TAK-Dev-CloudTAK-pmtiles') as any;

  it('has API Gateway call the alias, which holds the provisioned concurrency', () => {
    const [aliasId] = Object.keys(t.findResources('AWS::Lambda::Alias'));
    t.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationType: 'AWS_PROXY',
      PayloadFormatVersion: '1.0',
      IntegrationUri: { Ref: aliasId },
    });
    t.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'apigateway.amazonaws.com',
      FunctionName: { Ref: aliasId },
    });
  });

  it('mounts the tile cache and tells the Lambda to use it', () => {
    const properties = tiles().Properties;
    expect(properties.FileSystemConfigs).toEqual([expect.objectContaining({ LocalMountPath: '/mnt/efs' })]);
    expect(properties.VpcConfig.SubnetIds.length).toBeGreaterThan(0);
    expect(properties.Environment.Variables.TILE_CACHE_DIR).toBe('/mnt/efs/cache');
    expect(properties.Environment.Variables).not.toHaveProperty('SigningSecret');
  });

  it('is sized and limited as cdk.json says', () => {
    expect(tiles().Properties).toMatchObject({ MemorySize: 1536, Timeout: 30, ReservedConcurrentExecutions: 300 });
  });
});

describe('services and network', () => {
  const t = template('dev-test', true);

  it('rolls back a deployment of any service which does not come up', () => {
    const services = Object.values(t.findResources('AWS::ECS::Service')) as any[];
    expect(services).toHaveLength(3);
    for (const service of services) {
      expect(service.Properties.DeploymentConfiguration.DeploymentCircuitBreaker).toEqual({ Enable: true, Rollback: true });
    }
  });

  it('states no task count for the services autoscaling owns', () => {
    const counts = (Object.values(t.findResources('AWS::ECS::Service')) as any[]).map((s) => s.Properties.DesiredCount);
    // Only the single stateful task is stated
    expect(counts.filter((c) => c !== undefined)).toEqual([1]);
  });

  it('drops invalid headers at the public load balancer', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
      Scheme: 'internet-facing',
      LoadBalancerAttributes: Match.arrayWith([
        { Key: 'routing.http.drop_invalid_header_fields.enabled', Value: 'true' },
      ]),
    });
  });

  it('opens the database to the two API tiers only', () => {
    const rules = (Object.values(t.findResources('AWS::EC2::SecurityGroupIngress')) as any[])
      .filter((r) => r.Properties.FromPort === 5432);
    expect(rules).toHaveLength(2);
    for (const rule of rules) expect(rule.Properties.SourceSecurityGroupId).toBeDefined();
    const groups = Object.values(t.findResources('AWS::EC2::SecurityGroup')) as any[];
    const inline = groups.flatMap((g) => g.Properties.SecurityGroupIngress ?? []).filter((r: any) => r.FromPort === 5432);
    expect(inline).toEqual([]);
  });

  it('exports database logs, which hold no queries', () => {
    t.hasResourceProperties('AWS::RDS::DBCluster', { EnableCloudwatchLogsExports: ['postgresql'] });
    t.hasResourceProperties('AWS::RDS::DBClusterParameterGroup', {
      Parameters: Match.objectLike({ log_statement: 'ddl', log_parameter_max_length: '0' }),
    });
  });
});

describe('inbound email wiring', () => {
  // Guards the plumbing in cloudtak-stack.ts / cloudtak-api.ts: the Mail
  // construct is only useful if the API, the ETL role and the mail domain all
  // agree with it, and none of that is visible from the construct alone.
  const t = template('dev-test', true);
  const json = JSON.stringify(t.toJSON());

  it('deploys the mail stack and exports what the patched API imports', () => {
    // dev-test has enableInboundMail=false (ingress point is ~$49/month); the
    // rest of the mail stack stays so the exports below still resolve.
    t.resourceCountIs('AWS::SES::MailManagerIngressPoint', 0);
    t.resourceCountIs('AWS::SES::MailManagerRuleSet', 1);
    const outputs = (t.toJSON().Outputs ?? {}) as Record<string, any>;
    const exportNames = Object.values(outputs).map((o) => o.Export?.Name);
    expect(exportNames).toContain('TAK-Dev-CloudTAK-mail-layer-prefix');
    expect(exportNames).toContain('TAK-Dev-CloudTAK-mail-bucket');
    expect(exportNames).not.toContain('TAK-Dev-CloudTAK-mail-ingress-point-id');
    // Webhooks exports the API also imports (siblingExport('webhooks', ...))
    expect(exportNames).toContain('TAK-Dev-CloudTAK-webhooks-api');
    expect(exportNames).toContain('TAK-Dev-CloudTAK-webhooks-role');
  });

  it('sets MAIL_DOMAIN explicitly on the API and hub containers', () => {
    const defs = Object.values(t.findResources('AWS::ECS::TaskDefinition'))
      .flatMap((r: any) => r.Properties.ContainerDefinitions)
      .filter((c: any) => c.Name === 'api'); // stateless and stateful tiers both run the 'api' container
    expect(defs).toHaveLength(2);
    for (const def of defs) {
      const mailDomain = def.Environment.find((e: any) => e.Name === 'MAIL_DOMAIN');
      expect(mailDomain).toBeDefined();
      // mail.<hostname>.<zone>, same derivation as the API's own default
      expect(JSON.stringify(mailDomain.Value)).toMatch(/^\{"Fn::Join":\["",\["mail\.map\.",/);
    }
  });

  it('lets the API task role manage layer email registrations under the layer prefix', () => {
    const statement = Object.values(t.findResources('AWS::IAM::Role'))
      .flatMap((r: any) => r.Properties.Policies ?? [])
      .flatMap((p: any) => p.PolicyDocument.Statement)
      .find((s: any) => Array.isArray(s.Action) && s.Action.includes('ssm:PutParameter'));
    expect(statement).toBeDefined();
    expect([...statement.Action].sort()).toEqual([
      'ssm:AddTagsToResource',
      'ssm:DeleteParameter',
      'ssm:GetParameters',
      'ssm:ListTagsForResource',
      'ssm:PutParameter',
      'ssm:RemoveTagsFromResource'
    ]);
    expect(JSON.stringify(statement.Resource)).toContain(':parameter/TAK-Dev-CloudTAK/mail/layer/*');
  });

  it('lets the ETL role read delivered mail objects', () => {
    // The ETL role is created before the bucket, so the grant lives in a
    // separate policy that references the mail bucket.
    const policies = Object.values(t.findResources('AWS::IAM::Policy')) as any[];
    const grant = policies
      .filter((p) => p.Properties.Roles?.some((r: any) => JSON.stringify(r).includes('EtlRole')))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .find((s: any) => s.Action === 's3:GetObject' && JSON.stringify(s.Resource).includes('MailMailBucket'));
    expect(grant).toBeDefined();
  });

  it('creates the ingress point and MX record only when inbound mail is enabled', () => {
    // dev-test: off
    expect(json).not.toContain('"Type":"MX"');
    // prod: on, and the MX name is the same mail domain the API uses
    const prod = template('prod', true);
    prod.resourceCountIs('AWS::SES::MailManagerIngressPoint', 1);
    prod.hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'MX',
      Name: { 'Fn::Join': ['', ['mail.map.', Match.anyValue(), '.']] }
    });
    const prodExports = Object.values((prod.toJSON().Outputs ?? {}) as Record<string, any>)
      .map((o) => o.Export?.Name);
    expect(prodExports).toContain('TAK-Prod-CloudTAK-mail-ingress-point-id');
    expect(prodExports).toContain('TAK-Prod-CloudTAK-mail-ingress-point-arecord');
  });
  it('can turn inbound mail on for dev-test via context', () => {
    const on = synthTemplate('dev-test', { ...PREBUILT_CONTEXT, enableInboundMail: 'true' });
    on.resourceCountIs('AWS::SES::MailManagerIngressPoint', 1);
  });
  // The Demo pipeline deploys the prod profile to test it, and must not open a public SMTP endpoint
  it('can turn inbound mail off for the prod profile via context', () => {
    const off = synthTemplate('prod', { ...PREBUILT_CONTEXT, enableInboundMail: 'false' });
    off.resourceCountIs('AWS::SES::MailManagerIngressPoint', 0);
    off.resourceCountIs('AWS::SES::MailManagerRuleSet', 1);
    const mx = Object.values(off.findResources('AWS::Route53::RecordSet'))
      .filter((r: any) => r.Properties?.Type === 'MX');
    expect(mx).toHaveLength(0);
  });
});

describe('TAK Server keystore passphrase (admin.p12)', () => {
  // The API container of every task definition, with its env and secrets by name
  function apiContainers(t: Template) {
    return Object.values(t.findResources('AWS::ECS::TaskDefinition'))
      .flatMap((r: any) => r.Properties.ContainerDefinitions)
      .filter((c: any) => (c.Secrets ?? []).some((s: any) => s.Name === 'CLOUDTAK_Server_auth_password')
        || (c.Environment ?? []).some((e: any) => e.Name === 'CLOUDTAK_Server_auth_password'));
  }
  it('reads the passphrase from the TakInfra secret and has no literal', () => {
    const t = template('prod', true);
    const containers = apiContainers(t);
    expect(containers.length).toBeGreaterThan(0);
    for (const c of containers) {
      expect((c.Environment ?? []).map((e: any) => e.Name)).not.toContain('CLOUDTAK_Server_auth_password');
      const secret = c.Secrets.find((s: any) => s.Name === 'CLOUDTAK_Server_auth_password');
      expect(JSON.stringify(secret.ValueFrom)).toContain('-TakInfra-TakKeystorePassSecretArn');
    }
    expect(JSON.stringify(t.toJSON())).not.toContain('atakatak');
  });
  it('keeps the default passphrase only with the temporary takLegacyKeystorePass switch', () => {
    const t = synthTemplate('prod', { ...PREBUILT_CONTEXT, takLegacyKeystorePass: 'true' });
    const containers = apiContainers(t);
    expect(containers.length).toBeGreaterThan(0);
    for (const c of containers) {
      const env = (c.Environment ?? []).find((e: any) => e.Name === 'CLOUDTAK_Server_auth_password');
      expect(env.Value).toBe('atakatak');
      expect((c.Secrets ?? []).map((s: any) => s.Name)).not.toContain('CLOUDTAK_Server_auth_password');
    }
    expect(JSON.stringify(t.toJSON())).not.toContain('TakKeystorePassSecretArn');
  });
});
describe('the web plugins in the image of a local build', () => {
  // The plugins are cloned while the image builds, which neither the hash of the build context nor Docker's layer cache sees
  // Hashing the build context takes a while, so each value is synthesized once
  const seen = new Map<string, ReturnType<typeof dockerImageAssets>>();
  const main = (revisions: string) => {
    if (!seen.has(revisions)) seen.set(revisions, dockerImageAssets('dev-test', { usePreBuiltImages: false, WebPluginsRev: revisions }));
    return Object.entries(seen.get(revisions)!).find(([, image]) => 'WEB_PLUGINS' in image.buildArgs);
  };
  it('passes the commits of the plugins as a build arg', () => {
    expect(main('rev-one')?.[1].buildArgs.WEB_PLUGINS_REV).toBe('rev-one');
  });
  it('builds a new image when a plugin has a new commit', () => {
    expect(main('rev-two')?.[0]).not.toBe(main('rev-one')?.[0]);
  });
  it('looks nothing up for pre-built images, which CI builds', () => {
    const lookups = jest.spyOn(childProcess, 'execFileSync');
    synthTemplate('dev-test', { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha', WebPluginsRev: undefined });
    expect(lookups).not.toHaveBeenCalled();
    lookups.mockRestore();
  });
});
