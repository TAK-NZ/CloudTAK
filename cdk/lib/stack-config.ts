/**
 * Configuration interface for CloudTAK stack template
 * This makes the stack reusable across different projects and environments
 */

/**
 * Context-based configuration interface matching cdk.context.json structure
 * This is used directly by the stack without complex transformations
 */
export interface ContextEnvironmentConfig {
  stackName: string;
  database: {
    instanceClass: string;
    instanceCount: number;
    engineVersion?: string;
    allocatedStorage: number;
    maxAllocatedStorage: number;
    enablePerformanceInsights: boolean;
    monitoringInterval: number;
    backupRetentionDays: number;
    deleteProtection: boolean;
    enableCloudWatchLogs?: boolean;
  };
  ecs: {
    taskCpu: number;
    taskMemory: number;
    /** Baseline task count for the stateless API service; also the autoscaling floor. */
    desiredCount: number;
    enableDetailedLogging: boolean;
    enableEcsExec?: boolean;
    /** CPU target for the stateless API service's tracking policy. Defaults to 70. */
    targetCpuUtilization?: number;
    /** Autoscaling ceiling for the stateless API service. Defaults to 10. */
    maxCapacity?: number;
  };
  cloudtak: {
    hostname: string;
    takAdminEmail: string;
    useS3CloudTAKConfigFile: boolean;
    webhooksSubdomain?: string;
    oidcEnabled?: boolean;
    oidcForced?: boolean;
    /**
     * Offer "Broadcast to All Users" when sharing. False removes the button; it does not stop the API from
     * accepting a broadcast. Defaults to true when unset.
     */
    enableBroadcastToAll?: boolean;
    /**
     * Provision Authentik users into CloudTAK over SCIM. Creates a generated bearer token in Secrets
     * Manager, hands it to the CloudTAK API (`SCIM_ENABLED` / `SCIM_TOKEN`) and creates the matching
     * Authentik SCIM provider on the CloudTAK application. Requires `oidcEnabled`. Defaults to false.
     */
    scimEnabled?: boolean;
    /**
     * Let TAKTeamManager list and end the login sessions of the person using it. Creates a generated bearer token in
     * Secrets Manager, hands it to the CloudTAK API as `SESSION_MANAGER_TOKEN` and exports the secret's ARN
     * (`TAK-<stack>-CloudTAK-SessionManagerTokenSecretArn`) for TAKTeamManager to import. The token is accepted by the
     * two `/api/session-manager/...` routes and by nothing else. Defaults to false.
     */
    sessionManagerEnabled?: boolean;
    authentikUrl?: string;
    authentikAppSlug?: string;
    syncAuthentikAttributesOnLogin?: boolean;
    oidcSystemAdminGroup?: string;
    oidcAgencyAdminGroupPrefix?: string;
    authentikChannelGroupPrefix?: string;
    localOnlyAccounts?: string[];
    /**
     * The URL scheme an SSO login returns to when the app that began it did not say which app it is (`MOBILE_APP_SCHEME`).
     * Our own app sends its scheme, so this only decides for apps that send none: upstream's CloudTAK app and TAK.NZ builds
     * from before ours did. Must be one of `mobileAppSchemes`. Needs `oidcEnabled`.
     */
    mobileAppScheme?: string;
    /**
     * The URL schemes an app may ask an SSO login to return to (`MOBILE_APP_SCHEMES`): ours (`nz.tak.app`) and upstream's
     * CloudTAK app (`io.cloudtak.app`). A scheme that is not listed is refused. Needs `oidcEnabled`.
     */
    mobileAppSchemes?: string[];
    /**
     * CloudTAK web plugins to bake into the image (WEB_PLUGINS Docker build arg).
     * Comma and/or whitespace separated https GitHub URLs. Optional; empty or unset means no plugins.
     */
    webPlugins?: string;
    /**
     * Provisioned concurrency for the `pmtiles` Lambda `live` alias. Keeps that many
     * containers warm so a burst of tile requests on first map load skips cold starts.
     * Each unit is billed continuously (about $6.50/month). 0 disables it. Defaults to 2,
     * which is upstream's default.
     */
    pmtilesProvisionedConcurrency?: number;
    /** Memory of the PMTiles Lambda in MB; its CPU grows with it */
    pmtilesMemorySize: number;
    /** API Gateway gives up after 30 seconds, so a longer timeout serves nobody */
    pmtilesTimeoutSeconds: number;
    /** Most PMTiles Lambdas which may run at once, and the share of the account's concurrency set aside for them */
    pmtilesReservedConcurrency: number;
    /**
     * Create the SES Mail Manager ingress point and its MX record, which receive email for
     * ETL layers. The ingress point costs about $49/month flat. Defaults to true when unset.
     * When false the rest of the mail stack stays deployed, but inbound mail bounces.
     */
    enableInboundMail?: boolean;
    /**
     * The CloudTAK break-glass account (`ckadmin`): its sealed password, the role that reads it, and the alarms.
     * See docs/BREAK_GLASS.md. Every field is optional.
     */
    breakGlass?: {
      /**
       * Seal the credential: deny every reader except the break-glass role and the two functions (account
       * administrators included), and alarm on a read of the secret, on any LDAP bind as the account, and on a
       * change to the secret's policy. Defaults to false (Demo, Test), where the secret behaves as before.
       */
      sealed?: boolean;
      /** Addresses that receive the alarms. When empty the alarms still exist but nobody is notified. */
      alertEmails?: string[];
      /**
       * IAM role or user ARNs that may assume the break-glass role. When empty the role trusts the account, so
       * anyone in the account who may call `sts:AssumeRole` can assume it.
       */
      roleTrustedPrincipals?: string[];
      /**
       * IAM role ARN patterns (`*` allowed) that may assume the break-glass role, matched with `ArnLike` on
       * `aws:PrincipalArn`. Use this for IAM Identity Center permission sets, whose role ARN gets a new suffix if the
       * permission set is removed from the account and added again; an exact ARN in `roleTrustedPrincipals` then stops
       * matching. Example: `arn:aws:iam::123456789012:role/aws-reserved/sso.amazonaws.com/ap-southeast-2/AWSReservedSSO_Admin_*`.
       * Combined with `roleTrustedPrincipals`: either is enough.
       */
      roleTrustedPrincipalPatterns?: string[];
      /**
       * Require MFA on the call that assumes the role. Defaults to true. Turn it off only when the trusted
       * principals are IAM Identity Center roles, whose sessions carry no MFA flag (MFA is then the identity
       * provider's).
       */
      roleRequireMfa?: boolean;
    };
  };
  ecr: {
    imageRetentionCount: number;
    scanOnPush: boolean;
  };
  general: {
    removalPolicy: string;
    enableDetailedLogging: boolean;
    enableContainerInsights: boolean;
  };
  s3: {
    enableVersioning: boolean;
    /**
     * Days after which what a phone has sent of an upload that was never finished is deleted (the `upload/` prefix of the
     * asset bucket, see TAK-NZ/CloudTAK#355). Unset means the bucket keeps it.
     */
    uploadRetentionDays?: number;
  };
  mediainfra: {
    mediaHostname: string;
    /**
     * Whether media-infra exposes the plaintext RTSP (8554) and RTMP (1935) ports, its
     * `enableInsecurePorts`. When false CloudTAK only offers the TLS variants.
     * Defaults to true when unset.
     */
    enableInsecurePorts?: boolean;
    /**
     * Whether users may create share links, which let someone without a CloudTAK account
     * watch a secure video lease for up to 7 days. Off when unset.
     */
    enableShareLinks?: boolean;
  };
}