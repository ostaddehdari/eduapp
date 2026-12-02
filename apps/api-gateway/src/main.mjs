import { readMonitoringOptions } from '../../../infra/monitoring/runtime.mjs';
import { createGatewayRuntime } from './runtime.mjs';

const port = Number(process.env.GATEWAY_PORT ?? 3010);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid GATEWAY_PORT');
const readiness = process.env.EDUAPP_GATEWAY_READY ?? 'enabled';
if (!['enabled', 'disabled'].includes(readiness)) throw new Error('Invalid EDUAPP_GATEWAY_READY');
const monitoring = readMonitoringOptions(process.env, port);
const { gateway, metrics } = createGatewayRuntime({
  monitoring,
  gatewayOptions: readiness === 'disabled' ? { ready: () => false } : {},
});
metrics?.listen(monitoring.metricsPort, '127.0.0.1');
gateway.listen(port, '127.0.0.1', () => process.stdout.write('Gateway listening on 127.0.0.1:' + port + '\n'));
