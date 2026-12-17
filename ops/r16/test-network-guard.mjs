import { Socket } from 'node:net';

const installed = Symbol.for('tozon.testNetworkGuard');
if (!Socket.prototype[installed]) {
  const connect = Socket.prototype.connect;
  const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);
  Socket.prototype.connect = function (...args) {
    const parameters = Array.isArray(args[0]) ? args[0] : args;
    const options = parameters[0];
    const host = typeof options === 'object'
      ? options?.host
      : (typeof parameters[1] === 'string' ? parameters[1] : undefined);
    const localSocket = typeof options === 'string' && !/^\d+$/.test(options) ||
      typeof options === 'object' && options?.path;
    if (localSocket || !loopback.has(host ?? 'localhost')) {
      throw new Error('TEST_EXTERNAL_NETWORK_BLOCKED');
    }
    return connect.apply(this, args);
  };
  Socket.prototype[installed] = true;
}
