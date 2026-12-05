import {PGlite} from '@electric-sql/pglite';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HISTORY_ORDER,historyImportSQL,fingerprintSQL} from './company-project-crm-history-import.mjs';
import {TEST_IMPORT_REF} from './company-project-catalog-import.mjs';
const root=resolve(process.argv[2]),read=n=>JSON.parse(readFileSync(root+'/'+n));
const schema=read('schema.json'),target=read('stage37-target.json'),before=read('stage37-before.json'),protection=read('stage37-protection.json');
if(target.triggers?.length)throw Error('HISTORY_TRIGGERS_REQUIRE_REVIEW');
const source=new PGlite(root+'/staging-pg'),tables=[],referenced=new Set();
for(const name of HISTORY_ORDER){
 const row=(await source.query(`SELECT encode(convert_to(jsonb_agg(payload ORDER BY ordinal)::text,'UTF8'),'base64') payload_b64,count(*)::int rows FROM staged_rows WHERE table_name=$1`,[name])).rows[0];
 const keys=(await source.query(`SELECT s.payload->>'id' source_id,d.payload->>'id' target_id FROM source_rows s JOIN staged_rows d USING(table_name,ordinal) WHERE s.table_name=$1 ORDER BY s.ordinal`,[name])).rows;
 const cols=schema.tables.find(t=>t.table_name===name).columns.map(c=>c.name);
 const refs=['id',...schema.foreign_keys.filter(f=>f.child_table===name).flatMap(f=>f.child_columns)];
 if((await source.query(`SELECT count(*)::int n FROM source_rows s JOIN staged_rows d USING(table_name,ordinal) WHERE s.table_name=$1 AND (s.payload-$2::text[]) IS DISTINCT FROM (d.payload-$2::text[])`,[name,refs])).rows[0].n)throw Error('BUSINESS_FIELD_DRIFT:'+name);
 if(cols.some(c=>!target.columns.some(tc=>tc.table_name===name&&tc.column_name===c)))throw Error('TARGET_COLUMN_MISSING');
 tables.push({table_name:name,...row,keys,columns:cols});
}
for(const f of schema.foreign_keys.filter(f=>HISTORY_ORDER.includes(f.child_table))){
 const col=f.child_columns[0],parentCol=f.parent_columns[0];
 if((await source.query(`SELECT count(*)::int n FROM staged_rows c WHERE table_name=$1 AND c.payload->>$2 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM staged_rows p WHERE p.table_name=$3 AND p.payload->>$4=c.payload->>$2)`,[f.child_table,col,f.parent_table,parentCol])).rows[0].n)throw Error('SOURCE_PARENT_MISSING:'+f.name);
 for(const r of (await source.query('SELECT DISTINCT payload->>$2 id FROM staged_rows WHERE table_name=$1 AND payload->>$2 IS NOT NULL',[f.child_table,col])).rows)referenced.add(f.parent_table+'|'+r.id);
}
await source.close();
const parentMap=before.import_map.filter(r=>referenced.has(r.table_name+'|'+r.target_id)).map(({table_name,source_id,target_id,payload_hash})=>({table_name,source_id,target_id,payload_hash}));
if(parentMap.length!==referenced.size)throw Error('PARENT_LEDGER_MISSING');
const batchId=randomUUID(),args={targetRef:TEST_IMPORT_REF,batchId,snapshotAt:read('source-manifest.json').snapshot_at,tables,parentMap,protectedFingerprints:protection.protected,nativeFingerprints:protection.native};
const sql=historyImportSQL(args),db=new PGlite();
try{
 await db.exec(`SET TIME ZONE 'UTC';CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA tozon_internal;CREATE SCHEMA tozon_import;
 CREATE TABLE tozon_import.batches(id uuid PRIMARY KEY,source_ref text,snapshot_at timestamptz,description text,created_at timestamptz DEFAULT now());
 CREATE TABLE tozon_import.rows(batch_id uuid REFERENCES tozon_import.batches(id),table_name text,source_id text,target_id text,payload_hash text,PRIMARY KEY(batch_id,table_name,source_id),UNIQUE(table_name,target_id));
 CREATE TABLE tozon_internal.customer_pko_counter(id integer PRIMARY KEY,last_number bigint);INSERT INTO tozon_internal.customer_pko_counter VALUES(1,1);`);
 const parents=[...new Set(schema.foreign_keys.filter(f=>HISTORY_ORDER.includes(f.child_table)).map(f=>f.parent_table))];
 for(const p of protection.protected){await db.exec(`CREATE TABLE public.${p.table_name}(id ${parents.includes(p.table_name)?'bigint PRIMARY KEY':'text'})`);}
 for(const p of parents)for(const m of before.import_map.filter(m=>m.table_name===p))await db.query(`INSERT INTO public.${p}(id) VALUES($1) ON CONFLICT DO NOTHING`,[m.target_id]);
 for(const t of before.baseline)for(const f of schema.foreign_keys.filter(f=>f.child_table===t.table_name))await db.query(`INSERT INTO public.${f.parent_table}(id) SELECT DISTINCT (value->>$2)::bigint FROM jsonb_array_elements(convert_from(decode($1,'base64'),'UTF8')::jsonb) WHERE value->>$2 IS NOT NULL ON CONFLICT DO NOTHING`,[t.payload_b64,f.child_columns[0]]);
 for(const name of HISTORY_ORDER){
  const cols=target.columns.filter(c=>c.table_name===name).map(c=>{let type=c.formatted_type||c.data_type,def=c.column_default;if(def?.startsWith('nextval(')){type=type==='bigint'?'bigserial':'serial';def=null;}return `"${c.column_name}" ${type}${c.is_identity==='YES'?' GENERATED '+c.identity_generation+' AS IDENTITY':def?' DEFAULT '+def:''}${c.is_nullable==='NO'?' NOT NULL':''}`;});
  await db.exec(`CREATE TABLE public.${name}(${cols.join(',')})`);
 }
 for(const c of [...target.constraints.filter(c=>c.contype!=='f'),...target.constraints.filter(c=>c.contype==='f')])await db.exec(`ALTER TABLE public.${c.table_name} ADD CONSTRAINT "${c.conname}" ${c.definition}`);
 for(const i of target.indexes)if(!target.constraints.some(c=>c.conname===i.indexname))await db.exec(i.indexdef);
 for(const t of before.baseline)await db.query(`INSERT INTO public.${t.table_name} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::public.${t.table_name},convert_from(decode($1,'base64'),'UTF8')::jsonb)`,[t.payload_b64]);
 for(const name of ['sms_events','sms_messages','tasks','user_notifications']){await db.exec(`CREATE TABLE public.${name}(id integer GENERATED ALWAYS AS IDENTITY)`);for(let i=0;i<before.background[name==='user_notifications'?'notifications':name];i++)await db.exec(`INSERT INTO public.${name} DEFAULT VALUES`);}
 for(const id of new Set(before.import_map.map(r=>r.batch_id)))await db.query(`INSERT INTO tozon_import.batches(id,source_ref) VALUES($1,'yeslzrrcwgcqfxhgbrqk')`,[id]);
 await db.query(`INSERT INTO tozon_import.rows SELECT * FROM jsonb_populate_recordset(NULL::tozon_import.rows,$1::jsonb)`,[JSON.stringify(before.import_map)]);
 const verify=readFileSync('supabase/migrations/'+readdirSync('supabase/migrations').find(n=>n.endsWith('_company_project_legacy_cash_import.sql')),'utf8').match(/CREATE FUNCTION tozon_internal\.is_verified_cash_import[\s\S]*?END \$guard\$;/)[0];await db.exec(verify);
 const migration=readdirSync('supabase/migrations').find(n=>n.endsWith('_company_project_legacy_crm_history_import.sql'));await db.exec(readFileSync('supabase/migrations/'+migration,'utf8'));
 // Typed history rows and all FKs are real; protected parent tables are identity
 // anchors here. The hosted transaction checks full real-table fingerprints.
 const localProtected=(await db.query(fingerprintSQL(protection.protected.map(p=>p.table_name)))).rows[0].fingerprints;
 const localNative=(await db.query(fingerprintSQL(HISTORY_ORDER,{nativeHistory:true}))).rows[0].fingerprints;
 await db.exec(historyImportSQL({...args,protectedFingerprints:localProtected,nativeFingerprints:localNative}));
 const imported=(await db.query('SELECT table_name,count(*)::int rows FROM tozon_import.rows WHERE batch_id=$1 GROUP BY table_name ORDER BY table_name',[batchId])).rows;
 const report={batch_id:batchId,snapshot_at:args.snapshotAt,rows:imported.reduce((n,t)=>n+t.rows,0),tables:imported,typed_history_rehearsal:true,parent_identities_verified:parentMap.length,source_business_fields_preserved:true,immutable_audit_json_preserved:true,protected_hosted_tables:protection.protected.length,protected_hosted_rows:protection.protected.reduce((n,p)=>n+p.rows,0),native_history_rows:protection.native.reduce((n,p)=>n+p.rows,0),sql_bytes:Buffer.byteLength(sql)};
 writeFileSync(root+'/stage37-history-import.sql',sql);writeFileSync(root+'/stage37-history-batch.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}catch(e){console.error(JSON.stringify({message:e.message,code:e.code,table:e.table,constraint:e.constraint}));process.exitCode=1;}finally{await db.close();}
