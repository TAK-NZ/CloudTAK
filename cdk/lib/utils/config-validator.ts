import { ContextEnvironmentConfig } from '../stack-config';
import { parseWebPlugins } from './web-plugins';

export class ConfigValidator {
  static validateEnvironmentConfig(envConfig: ContextEnvironmentConfig, environment: 'prod' | 'dev-test'): void {
    if (!envConfig.stackName) {
      throw new Error('stackName is required in environment configuration');
    }
    
    if (!envConfig.cloudtak?.hostname) {
      throw new Error('cloudtak.hostname is required in environment configuration');
    }
    
    if (!envConfig.database) {
      throw new Error('database configuration is required');
    }
    
    if (!envConfig.ecs) {
      throw new Error('ecs configuration is required');
    }
    parseWebPlugins(envConfig.cloudtak.webPlugins);
    ConfigValidator.validateMobileAppSchemes(envConfig);
    ConfigValidator.validateBreakGlass(envConfig);
    ConfigValidator.validateTiles(envConfig);
  }

  /** The PMTiles Lambda's size and limits have no default in code */
  static validateTiles(envConfig: ContextEnvironmentConfig): void {
    for (const key of ['pmtilesMemorySize', 'pmtilesTimeoutSeconds', 'pmtilesReservedConcurrency'] as const) {
      const value = envConfig.cloudtak[key];
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`cloudtak.${key} must be a positive integer in cdk.json, got ${value}`);
      }
    }
    if (envConfig.cloudtak.pmtilesReservedConcurrency < (envConfig.cloudtak.pmtilesProvisionedConcurrency ?? 0)) {
      throw new Error('cloudtak.pmtilesReservedConcurrency must be at least cloudtak.pmtilesProvisionedConcurrency');
    }
  }

  /**
   * The URL schemes of the mobile apps are optional, but one that is present must be a URL scheme, and the scheme the
   * server returns to by default must be one an app may ask for.
   */
  static validateMobileAppSchemes(envConfig: ContextEnvironmentConfig): void {
    const { mobileAppScheme, mobileAppSchemes } = envConfig.cloudtak;
    const pattern = /^[a-z][a-z0-9+.-]*$/;

    for (const scheme of [mobileAppScheme, ...(mobileAppSchemes ?? [])]) {
      if (scheme !== undefined && !pattern.test(scheme)) {
        throw new Error(`cloudtak.mobileAppScheme(s): "${scheme}" is not a URL scheme (lower case letters, digits, "+", "-" and ".", starting with a letter)`);
      }
    }

    if (mobileAppScheme && mobileAppSchemes?.length && !mobileAppSchemes.includes(mobileAppScheme)) {
      throw new Error(`cloudtak.mobileAppScheme: "${mobileAppScheme}" must be one of cloudtak.mobileAppSchemes`);
    }
  }

  /** The break-glass settings are optional, but a value that is present must be usable. */
  static validateBreakGlass(envConfig: ContextEnvironmentConfig): void {
    const settings = envConfig.cloudtak.breakGlass;
    if (!settings) return;
    for (const email of settings.alertEmails ?? []) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error(`cloudtak.breakGlass.alertEmails: "${email}" is not an email address`);
      }
    }
    const principals = (settings.roleTrustedPrincipals ?? []).filter(Boolean);
    for (const arn of principals) {
      if (!/^arn:aws[a-z-]*:iam::\d{12}:(role|user)\/.+$/.test(arn)) {
        throw new Error(`cloudtak.breakGlass.roleTrustedPrincipals: "${arn}" is not an IAM role or user ARN`);
      }
    }
    const patterns = (settings.roleTrustedPrincipalPatterns ?? []).filter(Boolean);
    for (const pattern of patterns) {
      // The account must be spelled out. A pattern with a wildcard must also keep enough of the role path and name before
      // the first wildcard that it names one permission set or role family, not "any role" or "any role starting with a".
      // A pattern without a wildcard is one exact role ARN and can be as short as the role name.
      const match = /^arn:aws[a-z-]*:iam::\d{12}:role\/([^*]*)(\*.*)?$/.exec(pattern);
      const hasWildcard = pattern.includes('*');
      if (!match || /\s/.test(pattern) || match[1].length === 0 || (hasWildcard && match[1].length < 20)) {
        throw new Error(
          `cloudtak.breakGlass.roleTrustedPrincipalPatterns: "${pattern}" must be an IAM role ARN with the account id, ` +
          'and with a wildcard at least 20 characters of the role path and name before it ' +
          '(for example arn:aws:iam::123456789012:role/aws-reserved/sso.amazonaws.com/ap-southeast-2/AWSReservedSSO_Admin_*, ' +
          'or arn:aws:iam::123456789012:role/Admin without one)'
        );
      }
    }
    if (settings.roleRequireMfa === false && principals.length === 0 && patterns.length === 0) {
      throw new Error(
        'cloudtak.breakGlass.roleRequireMfa=false needs roleTrustedPrincipals or roleTrustedPrincipalPatterns: without ' +
        'named principals the role trusts the whole account, and that must require MFA'
      );
    }
  }
}