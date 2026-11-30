import 'dotenv/config';
import { CallAiWorkerService } from './callAiWorker.service.js';

export function parseCallAiCliArgs(argv = []) {
  const args = new Set(argv);
  const batchArg = argv.find((a) => a.startsWith('--batch-size='));
  const batchSize = batchArg ? Math.min(50, Math.max(1, Number(batchArg.split('=')[1]) || 5)) : 5;
  return {
    once: args.has('--once'),
    forceOverride: args.has('--force-override'),
    batchSize
  };
}

export async function runCallAiCli(argv = process.argv.slice(2)) {
  const opts = parseCallAiCliArgs(argv);
  if (!opts.once) {
    throw new Error('В GAP-02A поддерживается только разовый запуск (--once); фоновый демон не запускается');
  }
  const result = await CallAiWorkerService.runOnce({
    workerId: `cli_call_ai_${process.pid}`,
    batchSize: opts.batchSize,
    ignoreEnabled: opts.forceOverride
  });
  return result;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('run-call-ai-worker.js')) {
  runCallAiCli()
    .then((res) => {
      console.info('[call-ai-cli]', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[call-ai-cli] failed:', err.message);
      process.exit(1);
    });
}
