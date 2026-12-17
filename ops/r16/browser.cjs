const assert = require('node:assert/strict');
const { chromium } = require('@playwright/test');

async function main() {
  const browser = await chromium.launch({
    args:['--disable-background-networking','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1']
  });
  const app = 'http://127.0.0.1:17842';
  try {
    for (const [own,other] of [[7,8],[8,7]]) {
      const ctx = await browser.newContext({ serviceWorkers:'block' });
      await ctx.route('**/*', route => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
      const page = await ctx.newPage();
      await page.goto(app);
      const request = (path, data) => page.evaluate(async ([path,body]) => {
        const res = await fetch(path,body === undefined ? undefined : {
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
        });
        return [res.status,await res.json()];
      },[path,data]);
      assert.equal((await request('/api/auth/me'))[0],401);
      assert.equal((await request('/api/auth/login',{email:`manager-${own}@example.invalid`,password:'r16-isolated-password'}))[0],200);
      assert.equal((await request('/api/auth/me'))[0],200);
      const [status, payload] = await request(`/api/projects/${own}/3d-scenes`);
      assert.equal(status,200);
      assert.ok(payload.data.scenes.length > 0);
      assert.ok(payload.data.scenes.every(scene => scene.project_id === own));
      assert.equal((await request(`/api/projects/${other}/3d-scenes`))[0],403);
      const ownUnit = own * 10;
      const ownDeal = own === 7 ? 70 : 81;
      const otherDeal = other === 7 ? 70 : 80;
      const [chessStatus, chess] = await request(`/api/inventory/projects/${own}/chessboard`);
      assert.equal(chessStatus, 200);
      assert.deepEqual(chess.data.chessboard.map(x => x.id), [ownUnit]);
      assert.equal((await request(`/api/inventory/projects/${other}/chessboard`))[0], 403);
      assert.equal((await request(`/api/inventory/units/${ownUnit}`))[0], 200);
      assert.equal((await request(`/api/inventory/units/${other * 10}`))[0], 403);
      assert.equal((await request(`/api/deals/${ownDeal}`))[0], 200);
      assert.equal((await request(`/api/deals/${otherDeal}`))[0], 403);
      const [debtorsStatus, debtors] = await request('/api/deals?status=SIGNED&paymentType=INSTALLMENT');
      assert.equal(debtorsStatus, 200);
      assert.deepEqual(debtors.data.deals.map(x => x.id), [ownDeal]);
      assert.equal((await request(`/api/deals?projectId=${other}`))[0], 403);
      const [calendarStatus, calendar] = await request('/api/finance/calendar');
      assert.equal(calendarStatus, 200);
      assert.deepEqual(calendar.data.items.map(x => x.project_id), [own]);
      assert.deepEqual(calendar.data.overdueItems.map(x => x.project_id), [own]);
      assert.equal(calendar.data.summary.overdueAmountUsd, own === 7 ? 300 : 600);
      assert.equal((await request(`/api/finance/calendar?project_id=${other}`))[0], 403);
      if (own === 8) assert.equal((await request('/api/finance/income'))[0], 403);
      const [statsStatus, stats] = await request('/api/deals/stats');
      assert.equal(statsStatus, 200);
      assert.equal(stats.data.stats.total_signed_revenue_minor, own === 7 ? 30000 : 150000);
      assert.equal((await request('/api/auth/logout',{}))[0],200);
      assert.equal((await request('/api/auth/me'))[0],401);
      await ctx.close();
    }
    console.log('Browser passed: login, logout, project-scoped 3D, chessboard, deals/debtors and calendar through the CRM API and Supabase Data API');
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
