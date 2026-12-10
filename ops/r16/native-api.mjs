import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { protectedTables } from '../r10/check-access.mjs';
import { tables } from '../r11/check-access.mjs';

const base = process.env.TEST_SUPABASE_URL;
assert.equal(base,'http://127.0.0.1:54321');
const anonKey = process.env.SUPABASE_KEY;
const authToken = jwt.sign({role:'authenticated',sub:'1ccfb55a-b247-4d42-a31e-26d41cd85993'},process.env.R16_LOCAL_AUTH_JWT,{expiresIn:'5m'});
const serverKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const request = (key,token,path,method='GET',data) => fetch(base+'/rest/v1/'+path,{
  method,headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:data && JSON.stringify(data)
});
let positive;
for (let retry=0; retry<20; retry++) {
  positive = await request(serverKey,serverKey,'payments?select=amount&id=eq.1');
  if (positive.ok) break;
  await new Promise(resolve=>setTimeout(resolve,500));
}
assert.deepEqual(await positive.json(),[{amount:7510}]);
for (const token of [anonKey,authToken]) {
  for (const table of [...protectedTables,...tables,'unit_status_history']) {
    const column = table==='unit_status_history'?'unit_id':'id';
    for (const [method,query,data] of [
      ['GET','?select='+column],['POST','',{[column]:9090}],
      ['PATCH','?'+column+'=eq.9090',{[column]:9090}],['DELETE','?'+column+'=eq.9090']
    ]) {
      const res = await request(anonKey,token,table+query,method,data);
      const body = await res.json();
      assert.ok([401,403].includes(res.status) && body.code==='42501',`${table} ${method}: ${res.status} ${body.code}`);
    }
  }
  const res = await request(anonKey,token,'rpc/create_income_payment_atomic','POST',{});
  // Unnamed single jsonb overload accepts a raw JSON body. Confirm authorization SQLSTATE.
  const response = await res.json();
  assert.ok([401,403].includes(res.status) && response.code==='42501',`RPC: ${res.status} ${response.code}`);
}
console.log('Data API: four denied methods for 27 audited tables plus unit_status_history, both client roles; server SELECT passed');
