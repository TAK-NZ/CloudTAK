/**
 * CloudFormation import utilities for BaseInfra/AuthInfra/TakInfra integration
 */

export const BASE_EXPORT_NAMES = {
  VPC_ID: 'VpcId',
  VPC_CIDR_IPV4: 'VpcCidrIpv4',
  VPC_CIDR_IPV6: 'VpcCidrIpv6',
  SUBNET_PUBLIC_A: 'SubnetPublicA',
  SUBNET_PUBLIC_B: 'SubnetPublicB', 
  SUBNET_PRIVATE_A: 'SubnetPrivateA',
  SUBNET_PRIVATE_B: 'SubnetPrivateB',
  ECS_CLUSTER: 'EcsClusterArn',
  ECR_ARTIFACTS_REPO: 'EcrArtifactsRepoArn',
  ECR_ETL_TASKS_REPO: 'EcrEtlTasksRepoArn',
  KMS_KEY: 'KmsKeyArn',
  S3_ENV_CONFIG: 'S3EnvConfigArn',
  S3_ELB_LOGS: 'S3ElbLogsArn',
  HOSTED_ZONE_ID: 'HostedZoneId',
  HOSTED_ZONE_NAME: 'HostedZoneName',
  CERTIFICATE_ARN: 'CertificateArn'
} as const;

export const TAK_EXPORT_NAMES = {
  TAK_ADMIN_CERT_SECRET_ARN: 'TakAdminCertSecretArn',
  TAK_KEYSTORE_PASS_SECRET_ARN: 'TakKeystorePassSecretArn',
  TAK_SERVICE_NAME: 'TakServiceName',
  CLOUDTAK_OIDC_CLIENT_ID: 'CloudTakOidcClientId',
  CLOUDTAK_OIDC_CLIENT_SECRET_ARN: 'CloudTakOidcClientSecretArn',
  /** Name of the Authentik key pair that signs the tokens TAK Server trusts (the WebTAK provider's), see cloudtak-oidc-setup */
  TAK_OIDC_SIGNING_KEY_NAME: 'TakServerOidcSigningKeyName'
} as const;

export const AUTH_EXPORT_NAMES = {
  AUTHENTIK_URL: 'AuthentikUrl',
  AUTHENTIK_ADMIN_TOKEN_ARN: 'AuthentikAdminTokenArn',
  AUTHENTIK_CLOUDTAK_TOKEN_ARN: 'AuthentikCloudTakTokenArn'
} as const;

export function createBaseImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-BaseInfra-${exportName}`;
}

export function createTakImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-TakInfra-${exportName}`;
}

export function createAuthImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-AuthInfra-${exportName}`;
}