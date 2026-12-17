import { connectDB } from '../../src/db/connection.js';
import { FinanceRepository } from '../../src/modules/finance/finance.repository.js';

if (process.env.TEST_SUPABASE_URL !== 'http://127.0.0.1:54321' || process.env.R16_FINANCE_FIXTURE !== '1') {
  throw new Error('Use the disposable R16 fixture');
}
connectDB();
process.once('message', async args => {
  try {
    process.send({ data: await FinanceRepository.addExpense(...args) });
  } catch (error) {
    process.send({ error: error.message });
  } finally {
    process.disconnect();
  }
});
