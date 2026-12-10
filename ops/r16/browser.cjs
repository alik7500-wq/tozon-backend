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
      assert.equal((await request('/api/auth/logout',{}))[0],200);
      assert.equal((await request('/api/auth/me'))[0],401);
      await ctx.close();
    }
    console.log('Browser passed: login, logout and project-scoped 3D through the CRM API and Supabase Data API');
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
