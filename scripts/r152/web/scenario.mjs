import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const origin='http://127.0.0.1:17843';
const browser=await chromium.launch({
  args:['--disable-background-networking','--disable-component-update',
    '--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1']
});
try {
  const ctx=await browser.newContext({serviceWorkers:'block',extraHTTPHeaders:{'x-fixture-user':'5'}});
  await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await ctx.newPage();
  await page.goto(origin);
  await page.getByRole('button',{name:'WhatsApp',exact:true}).click();
  const waLink=page.getByRole('link',{name:'Открыть WhatsApp'});
  await expect(waLink).toBeVisible();
  const wa=new URL(await waLink.getAttribute('href'));
  assert.equal(wa.host+wa.pathname,'wa.me/12025550101');
  assert.equal(wa.searchParams.get('text'),'Санҷиш — 125,25 TJS');
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  const confirm=page.getByRole('button',{name:'Подтверждаю, что отправил сообщение'});
  await confirm.click();
  await expect(page.getByText(/Доставка неизвестна/)).toHaveCount(1);
  await page.getByRole('button',{name:'Открыть',exact:true}).click();
  await page.getByRole('button',{name:'Русский',exact:true}).click();
  await page.getByRole('button',{name:'Telegram',exact:true}).click();
  const tgLink=page.getByRole('link',{name:'Открыть Telegram'});
  await expect(tgLink).toBeVisible();
  const tg=new URL(await tgLink.getAttribute('href'));
  assert.equal(tg.host+tg.pathname,'t.me/+12025550101');
  assert.equal(tg.searchParams.get('text'),'Проверка — 125,25 TJS');
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(page.getByText('Проверка — 125,25 TJS',{exact:true})).toBeVisible();
  await ctx.setExtraHTTPHeaders({'x-fixture-user':'6'});
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('только сотрудник');

  const client=await browser.newContext();
  const base='/api/sms/manual-notifications';
  const request=async (path,actor,method='GET',data,expected=200)=>{
    const r=await client.request.fetch(origin+path,{method,data,headers:actor?{'x-fixture-user':actor}:{}});
    assert.equal(r.status(),expected,method+' '+path+' '+await r.text());
    if(expected===200) return (await r.json()).data;
  };
  assert.deepEqual(await request(base+'?clientId=4','7'),[]);
  await request(base+'?clientId=4',null,'GET',undefined,401);
  const register=(data={},status=200)=>request(base,'5','POST',{
    operationId:randomUUID(),clientId:4,phone:'+12025550101',channel:'TELEGRAM',message:'Synthetic',...data
  },status);
  const confirmApi=(id,actor='5',operationId=randomUUID(),status=200)=>
    request(base+'/'+id+'/confirm',actor,'POST',{operationId},status);
  const registered=[];
  for(let i=0;i<103;i++) registered.push(await register());
  const id=registered[3].id, operationId=randomUUID();
  await confirmApi(id,'8',randomUUID(),403);
  const c1=await confirmApi(id,'5',operationId);
  assert.deepEqual(await confirmApi(id,'5',operationId),c1);
  assert.deepEqual(await confirmApi(id),c1);
  const result=await request(base+'?clientId=4','5');
  assert.equal(result.length,101);
  assert.deepEqual(new Set(result.map(row=>row.id)),new Set([c1.id,...registered.slice(3).map(row=>row.id)]));
  const pending=await register({smsEventId:22});
  await confirmApi(pending.id,'5',randomUUID(),409);
  const anon=await fetch('http://127.0.0.1:54321/rest/v1/manual_notification_history?select=id',{headers:{apikey:process.env.SUPABASE_KEY,Authorization:'Bearer '+process.env.SUPABASE_KEY}});
  assert.ok([401,403].includes(anon.status),'unexpected Data API status '+anon.status);
  console.log('PASS: Chromium → CRM components → real Backend → local Supabase Data API; designated SMS confirmation and access checks');
} finally {
  await browser.close();
}
