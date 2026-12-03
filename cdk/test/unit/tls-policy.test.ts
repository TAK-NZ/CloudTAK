/**
 * TLS policy of the load balancer listeners.
 *
 * A listener created without `sslPolicy` gets `ELBSecurityPolicy-2016-08`, which still allows TLS 1.0 and 1.1 and CBC
 * suites. Every HTTPS and TLS listener of the stack must name a policy that allows TLS 1.2 (restricted suites) and 1.3 only.
 */
import { synthTemplate, EnvType } from '../__helpers__/synth-stack';
const TLS_POLICY = 'ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09';
const PREBUILT_CONTEXT = { usePreBuiltImages: true, cloudtakImageTag: 'cloudtak-testsha' };
describe.each(['dev-test', 'prod'] as EnvType[])('listener TLS policy (%s)', (envType) => {
  const template = synthTemplate(envType, PREBUILT_CONTEXT);
  const listeners = Object.entries(template.findResources('AWS::ElasticLoadBalancingV2::Listener'))
    .filter(([, resource]) => ['HTTPS', 'TLS'].includes((resource as { Properties: { Protocol: string } }).Properties.Protocol));
  test('the stack has its HTTPS listener (the hub load balancer is internal HTTP)', () => {
    expect(listeners).toHaveLength(1);
  });
  test.each(listeners.map(([id]) => [id]))('%s names the TLS 1.2 and 1.3 policy with hybrid post-quantum key exchange', (id) => {
    const resource = listeners.find(([listenerId]) => listenerId === id)?.[1] as { Properties: { SslPolicy?: string } };
    expect(resource.Properties.SslPolicy).toBe(TLS_POLICY);
  });
});
