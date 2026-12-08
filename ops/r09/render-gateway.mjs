import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const state = process.env.GATEWAY_STATE_DIR || '/tmp/tozon-r09-gateway';
mkdirSync(state, { recursive: true });
const port = Number(process.env.PORT || 3000);
const internalPort = Number(process.env.GATEWAY_INTERNAL_PORT || 4101);
if (!Number.isInteger(port) || !Number.isInteger(internalPort) || port === internalPort) throw new Error('INVALID_GATEWAY_PORTS');
const maintenanceFile = `${state}/maintenance`;
if (process.env.CUTOVER_MAINTENANCE === 'true') writeFileSync(maintenanceFile, 'maintenance\n');
const rollback = process.env.GATEWAY_ROLLBACK_MODE === 'true';
const appRoot = rollback ? path.join(root, '.render-gateway/rollback') : root;
const rules = rollback ? readFileSync(path.join(root, 'docs/crm-sales/nginx-rollback-060-082.conf'), 'utf8') : '';
const nginx = process.env.GATEWAY_NGINX_BINARY || path.join(root, '.render-gateway/unpacked/usr/sbin/nginx');
if (!existsSync(nginx)) throw new Error('NGINX_BINARY_MISSING');
const conf = `${state}/nginx.conf`;
writeFileSync(conf, `
worker_processes 1;
pid ${state}/nginx.pid;
error_log stderr warn;
events { worker_connections 1024; }
http {
 access_log off;
 client_body_temp_path ${state}/client;
 proxy_temp_path ${state}/proxy;
 fastcgi_temp_path ${state}/fastcgi;
 uwsgi_temp_path ${state}/uwsgi;
 scgi_temp_path ${state}/scgi;
 upstream backend_upstream { server 127.0.0.1:${internalPort}; }
 server {
  listen 0.0.0.0:${port};
  client_max_body_size 30m;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
  proxy_read_timeout 120s;
  location = /__gateway_health { return 200 'gateway-ready'; }
  location / {
   if (-f ${maintenanceFile}) { return 503 '{"status":"error","code":"MAINTENANCE"}'; }
   proxy_pass http://backend_upstream;
  }
  ${rules}
 }
}
`);
// Keep maintenance at server level so rollback regex locations cannot bypass it.
let config = readFileSync(conf, 'utf8');
config = config.replace('client_max_body_size 30m;', `client_max_body_size 30m;\n  set $maintenance 0;\n  if (-f ${maintenanceFile}) { set $maintenance 1; }\n  if ($uri = /__gateway_health) { set $maintenance 0; }\n  if ($maintenance = 1) { return 503 '{"status":"error","code":"MAINTENANCE"}'; }`);
writeFileSync(conf, config);

const children = [];
let stopping = false;
const stop = (code = 0) => {
 if (stopping) return;
 stopping = true;
 for (const child of children) child.kill('SIGTERM');
 const timer = setTimeout(() => { for (const child of children) child.kill('SIGKILL'); process.exit(code); }, 10000);
 Promise.all(children.map(c => new Promise(resolve => c.exitCode !== null ? resolve() : c.once('exit', resolve))))
  .then(() => { clearTimeout(timer); process.exit(code); });
};
const check = spawn(nginx, ['-t', '-c', conf, '-p', state], { stdio: 'inherit' });
check.on('error', error => { console.error(error.message); stop(1); });
check.on('exit', code => {
 if (code !== 0) return stop(1);
 const app = spawn(process.execPath, ['--import', path.join(root, 'ops/r09/force-loopback.mjs'), process.env.GATEWAY_APP_ENTRY || 'src/server.js'], {
  cwd: appRoot, env: { ...process.env, PORT: String(internalPort), ...(process.env.DISABLE_FINANCE_BOT === 'true' ? { TELEGRAM_FINANCE_BOT_TOKEN: '' } : {}) }, stdio: 'inherit'
 });
 const gateway = spawn(nginx, ['-c', conf, '-p', state, '-g', 'daemon off;'], { stdio: 'inherit' });
 children.push(app, gateway);
 for (const child of children) {
  child.on('error', error => { console.error(error.message); stop(1); });
  child.on('exit', code => { if (!stopping) stop(code || 1); });
 }
 console.log(JSON.stringify({ gateway: true, mode: rollback ? 'rollback' : 'candidate', applicationPort: internalPort, publicPort: port, maintenance: existsSync(maintenanceFile) }));
});
process.once('SIGTERM', () => stop(0));
process.once('SIGINT', () => stop(0));
