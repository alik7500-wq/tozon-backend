import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function createServerProcess(args) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./cash-worker.mjs', import.meta.url)), [], {
      execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Финансовый процесс R16 не ответил'));
    }, 10000);
    child.once('message', result => {
      clearTimeout(timeout);
      if (result.error) reject(new Error(result.error));
      else resolve(result.data);
    });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); if (code) reject(new Error(`Финансовый процесс R16 завершился с кодом ${code}`)); });
    child.send(args);
  });
}
