import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'gateway-test-'));
const entry = path.join(tmp, 'application.mjs');
await writeFile(entry, `import http from 'node:http'; const s=http.createServer((q,r)=>{r.end('APPLICATION')});s.listen(process.env.PORT,()=>console.log('BIND:'+s.address().address));`);
const state=path.join(tmp,'state');
try {
 for (const mode of ['candidate', 'rollback', 'maintenance']) {
  await rm(state, { recursive: true, force: true });
  const child=spawn(process.execPath, ['ops/r09/render-gateway.mjs'], {env:{...process.env, GATEWAY_STATE_DIR:state, PORT:'19273',GATEWAY_INTERNAL_PORT:'19274',GATEWAY_APP_ENTRY:entry,GATEWAY_ROLLBACK_MODE:String(mode==='rollback'),CUTOVER_MAINTENANCE:String(mode==='maintenance')},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>{logs+=d});child.stderr.on('data',d=>{logs+=d});
  const exited=once(child,'exit');
  try {
   let ready=false;
   for(let i=0;i<100;i++) {
    if(child.exitCode!==null) throw new Error(logs);
    try {const r=await fetch('http://127.0.0.1:19273/__gateway_health');ready=r.status===200 && logs.includes('BIND:127.0.0.1');} catch{}
    if(ready)break;
    await new Promise(r=>setTimeout(r,50));
   }
   assert.ok(ready,logs);
   const read=await fetch('http://127.0.0.1:19273/api/leads');
   assert.equal(read.status,mode==='maintenance'?503:200);
   const write=await fetch('http://127.0.0.1:19273/api/leads',{method:'POST'});
   assert.equal(write.status,mode==='candidate'?200:503);
   if(mode==='rollback') {
    for(const endpoint of ['/api/tasks','/api/contacts','/api/calls/ai-analyses/1','/api/integrations/instagram/send/1/2'])assert.equal((await fetch('http://127.0.0.1:19273'+endpoint,{method:'POST'})).status,503);
   }
   console.log(JSON.stringify({mode,readStatus:read.status,writeStatus:write.status,loopback:true,pass:true}));
  } finally {child.kill('SIGTERM');await exited;}
 }
}finally{await rm(tmp,{recursive:true,force:true});await rm(state,{recursive:true,force:true});}
