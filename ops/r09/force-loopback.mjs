// Deployment-only preload: keep the application behind the in-process-host nginx gateway.
import net from 'node:net';
const originalListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (String(args[0]) === process.env.PORT) {
    if (typeof args[1] === 'string') args[1] = '127.0.0.1';
    else args.splice(1, 0, '127.0.0.1');
  } else if (args[0] && typeof args[0] === 'object' && String(args[0].port) === process.env.PORT) {
    args[0] = { ...args[0], host: '127.0.0.1' };
  }
  return originalListen.apply(this, args);
};
