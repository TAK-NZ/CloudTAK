export {};

// The router runs from inline code, where the Lambda runtime provides the AWS SDK, so it is not installed here
const sent: { FunctionName: string }[] = [];
jest.mock('@aws-sdk/client-ssm', () => ({
  SSMClient: class {
    async send() {
      return { Parameter: { Value: JSON.stringify({ arn: 'arn:aws:lambda:x:1:function:layer', senders: ['@example.org'] }) } };
    }
  },
  GetParameterCommand: class {}
}), { virtual: true });
jest.mock('@aws-sdk/client-lambda', () => ({
  LambdaClient: class {
    async send(command: { input: { FunctionName: string } }) { sent.push(command.input); }
  },
  InvokeCommand: class { constructor(public input: unknown) {} }
}), { virtual: true });

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handler } = require('../../../lib/lambda/mail-router.cjs');

const event = (from: string, dmarc?: string) => ({
  Records: [{
    ses: {
      mail: { messageId: 'm1', commonHeaders: { from: [from] } },
      receipt: {
        recipients: ['11111111-1111-1111-1111-111111111111@mail.map.test.com'],
        ...(dmarc && { dmarcVerdict: { status: dmarc } })
      }
    }
  }]
});

describe('inbound mail router', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    sent.length = 0;
    Object.assign(process.env, { MAIL_DOMAIN: 'mail.map.test.com', MAIL_BUCKET: 'mail', LAYER_PREFIX: '/p/' });
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks(); });

  it.each(['PASS', undefined])('delivers from an allowed sender with DMARC verdict %s', async (verdict) => {
    await handler(event('Alerts <alerts@example.org>', verdict));
    expect(sent).toHaveLength(1);
  });

  it('refuses an allowed From address which fails DMARC', async () => {
    await handler(event('Alerts <alerts@example.org>', 'FAIL'));
    expect(sent).toHaveLength(0);
  });

  it('refuses a sender who is not allowed', async () => {
    await handler(event('someone@elsewhere.test', 'PASS'));
    expect(sent).toHaveLength(0);
  });
});
