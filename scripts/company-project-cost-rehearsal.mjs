import {PGlite} from '@electric-sql/pglite';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {COST_ORDER,costImportSQL} from './company-project-cost-import.mjs';
import {TEST_IMPORT_REF} from './company-project-catalog-import.mjs';
const root=resolve(process.argv[2]),read=n=>JSON.parse(readFileSync(root+'/'+n));
const schema=read('schema.json'),fresh=read('stage36-target.json'),before=read('stage36-before.json');
const source=new PGlite(root+'/staging-pg'),referenced=new Set(),tables=[];
await source.query('CREATE TEMP TABLE cost_payload AS SELECT * FROM staged_rows WHERE table_name=ANY($1::text[])',[COST_ORDER]);
const unknown=(await source.query(`SELECT count(*)::int n FROM cost_payload c CROSS JOIN LATERAL jsonb_array_elements(c.payload->'shares') s WHERE c.table_name='cost_expense_allocations' AND NOT EXISTS(SELECT 1 FROM staging_identity_map m WHERE m.table_name='buildings' AND m.source_id=s->'building_id')`)).rows[0].n;
if(unknown)throw Error('SHARE_BUILDING_MISSING');
await source.exec(`UPDATE cost_payload c SET payload=jsonb_set(c.payload,'{shares}',(SELECT jsonb_agg(s.value||jsonb_build_object('building_id',m.staged_id) ORDER BY s.ordinality) FROM jsonb_array_elements(c.payload->'shares') WITH ORDINALITY s JOIN staging_identity_map m ON m.table_name='buildings' AND m.source_id=s.value->'building_id')) WHERE c.table_name='cost_expense_allocations'`);
const missingEntities=[];
for(const [table,kind,parent] of [['cost_audit','BASIS','buildings'],['cost_audit','ALLOCATION','expenses'],['cost_material_audit','USAGE','cost_material_usages'],['cost_material_audit','PAYMENT','cost_material_payment_links']]){
 const missing=(await source.query(`SELECT payload->>'id' audit_id,payload->>'entity_id' source_entity_id FROM cost_payload c WHERE table_name=$1 AND payload->>'entity'=$2 AND NOT EXISTS(SELECT 1 FROM staging_identity_map m WHERE m.table_name=$3 AND m.source_id=c.payload->'entity_id')`,[table,kind,parent])).rows;
 if(table==='cost_material_audit'&&missing.length)throw Error('MATERIAL_AUDIT_ENTITY_MISSING');
 for(const m of missing)missingEntities.push({table,kind,parent,...m});
 await source.query(`UPDATE cost_payload c SET payload=(c.payload||jsonb_build_object('source_entity_id',c.payload->'entity_id'))||jsonb_build_object('entity_id',coalesce((SELECT m.staged_id FROM staging_identity_map m WHERE m.table_name=$3 AND m.source_id=c.payload->'entity_id'),'null'::jsonb)) WHERE c.table_name=$1 AND c.payload->>'entity'=$2`,[table,kind,parent]);
 if(!COST_ORDER.includes(parent))for(const r of (await source.query(`SELECT DISTINCT payload->>'entity_id' id FROM cost_payload WHERE table_name=$1 AND payload->>'entity'=$2 AND payload->>'entity_id' IS NOT NULL`,[table,kind])).rows)referenced.add(parent+'|'+r.id);
}
for(const r of (await source.query(`SELECT DISTINCT s->>'building_id' id FROM cost_payload c CROSS JOIN LATERAL jsonb_array_elements(c.payload->'shares') s WHERE c.table_name='cost_expense_allocations'`)).rows)referenced.add('buildings|'+r.id);
for(const fk of schema.foreign_keys.filter(f=>COST_ORDER.includes(f.child_table))){
 const child=fk.child_columns[0],parent=fk.parent_columns[0];
 const r=(await source.query(`SELECT count(*)::int n FROM cost_payload c LEFT JOIN staged_rows p ON p.table_name=$2 AND p.payload->>$4=c.payload->>$3 WHERE c.table_name=$1 AND c.payload->>$3 IS NOT NULL AND p.ordinal IS NULL`,[fk.child_table,fk.parent_table,child,parent])).rows[0];
 if(r.n)throw Error('FK_PROJECTION_MISSING:'+fk.name);
 if(!COST_ORDER.includes(fk.parent_table))for(const r of (await source.query(`SELECT DISTINCT payload->>$2 id FROM cost_payload WHERE table_name=$1 AND payload->>$2 IS NOT NULL`,[fk.child_table,child])).rows)referenced.add(fk.parent_table+'|'+r.id);
}
for(const name of COST_ORDER){
 const pk_column=schema.primary_keys.find(p=>p.table_name===name).columns[0];
 const row=(await source.query(`SELECT encode(convert_to(jsonb_agg(payload ORDER BY ordinal)::text,'UTF8'),'base64') payload_b64,count(*)::int rows FROM cost_payload WHERE table_name=$1`,[name])).rows[0];
 const keys=(await source.query(`SELECT s.payload->>$2 source_id,d.payload->>$2 target_id FROM source_rows s JOIN cost_payload d USING(table_name,ordinal) WHERE s.table_name=$1 ORDER BY s.ordinal`,[name,pk_column])).rows;
 const extra=name.endsWith('audit')?['source_entity_id']:[];
 tables.push({table_name:name,...row,keys,pk_column,columns:[...schema.tables.find(t=>t.table_name===name).columns.map(c=>c.name),...extra]});
 const refs=new Set([pk_column,...schema.foreign_keys.filter(f=>f.child_table===name).flatMap(f=>f.child_columns),...extra]);
 if(name.endsWith('audit'))refs.add('entity_id');if(name==='cost_expense_allocations')refs.add('shares');
 if((await source.query(`SELECT count(*)::int n FROM source_rows s JOIN cost_payload d USING(table_name,ordinal) WHERE s.table_name=$1 AND (s.payload-$2::text[]) IS DISTINCT FROM (d.payload-$2::text[])`,[name,[...refs]])).rows[0].n)throw Error('BUSINESS_FIELD_DRIFT:'+name);
}
if((await source.query(`SELECT count(*)::int n FROM source_rows s JOIN cost_payload d USING(table_name,ordinal) CROSS JOIN LATERAL jsonb_array_elements(s.payload->'shares') WITH ORDINALITY a CROSS JOIN LATERAL jsonb_array_elements(d.payload->'shares') WITH ORDINALITY b WHERE s.table_name='cost_expense_allocations' AND a.ordinality=b.ordinality AND (a.value-'building_id') IS DISTINCT FROM (b.value-'building_id')`)).rows[0].n)throw Error('SHARE_WEIGHT_DRIFT');
const totals={
 weighted_allocations:(await source.query(`SELECT m.source_id#>>'{}' building_id,e.payload->>'currency' currency,e.payload->>'status' status,sum((e.payload->>'amount_minor')::numeric*(s->>'weight')::numeric/w.total)::text amount_minor FROM cost_payload c JOIN staged_rows e ON e.table_name='expenses' AND e.payload->'id'=c.payload->'expense_id' CROSS JOIN LATERAL jsonb_array_elements(c.payload->'shares') s CROSS JOIN LATERAL (SELECT sum((v->>'weight')::numeric) total FROM jsonb_array_elements(c.payload->'shares') v)w JOIN staging_identity_map m ON m.table_name='buildings' AND m.staged_id=s->'building_id' WHERE c.table_name='cost_expense_allocations' AND c.payload->>'mode' IN ('DIRECT','SHARED') GROUP BY 1,2,3 ORDER BY 1,2,3`)).rows,
 material_usages:(await source.query(`SELECT m.source_id#>>'{}' building_id,c.payload->>'material_kind' material_kind,c.payload->>'currency' currency,c.payload->>'status' status,sum((c.payload->>'quantity')::numeric)::text quantity,sum((c.payload->>'amount')::numeric)::text amount FROM cost_payload c JOIN staging_identity_map m ON m.table_name='buildings' AND m.staged_id=c.payload->'building_id' WHERE c.table_name='cost_material_usages' GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`)).rows,
 payments:(await source.query(`SELECT payload->>'status' status,sum((payload->>'paid_amount')::numeric)::text paid_amount,sum((payload->>'cash_usd_minor')::numeric)::text cash_usd_minor FROM cost_payload WHERE table_name='cost_material_payment_links' GROUP BY 1 ORDER BY 1`)).rows
};
await source.close();
const parentMap=before.import_map.filter(r=>referenced.has(r.table_name+'|'+r.target_id)).map(({table_name,source_id,target_id,payload_hash})=>({table_name,source_id,target_id,payload_hash}));
if(parentMap.length!==referenced.size)throw Error('PARENT_LEDGER_MISSING');
const batchId=randomUUID(),sql=costImportSQL({targetRef:TEST_IMPORT_REF,batchId,snapshotAt:read('source-manifest.json').snapshot_at,tables,baseline:before.baseline||[],parentMap,protectedHashes:before.protected_hashes});
if(Buffer.byteLength(sql)>1950000)throw Error('PRIVATE_CHUNK_STAGING_REQUIRED');
const db=new PGlite();
try{
 await db.exec(`SET TIME ZONE 'UTC';CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA tozon_internal;CREATE SCHEMA tozon_import;
 CREATE TABLE tozon_import.batches(id uuid PRIMARY KEY,source_ref text,snapshot_at timestamptz,description text,created_at timestamptz DEFAULT now());
 CREATE TABLE tozon_import.rows(batch_id uuid REFERENCES tozon_import.batches(id),table_name text,source_id text,target_id text,payload_hash text,PRIMARY KEY(batch_id,table_name,source_id),UNIQUE(table_name,target_id));
 CREATE TABLE users(id integer PRIMARY KEY);CREATE TABLE buildings(id integer PRIMARY KEY);
 CREATE TABLE tozon_internal.customer_pko_counter(id integer PRIMARY KEY,last_number bigint);INSERT INTO tozon_internal.customer_pko_counter VALUES(1,1);`);
 for(const b of new Set(before.import_map.map(r=>r.batch_id)))await db.query(`INSERT INTO tozon_import.batches(id,source_ref) VALUES($1,'yeslzrrcwgcqfxhgbrqk')`,[b]);
 await db.query(`INSERT INTO tozon_import.rows SELECT * FROM jsonb_populate_recordset(NULL::tozon_import.rows,$1::jsonb)`,[JSON.stringify(before.import_map)]);
 for(const name of ['users','buildings'])for(const r of before.import_map.filter(r=>r.table_name===name))await db.query(`INSERT INTO ${name} VALUES($1)`,[r.target_id]);
 const create=async(name,cols)=>{
  const parts=cols.map(c=>{let type=c.data_type==='ARRAY'?'text[]':c.data_type,def=c.column_default;if(def?.startsWith('nextval(')){type=type==='bigint'?'bigserial':'serial';def=null;}return `"${c.column_name}" ${type}${c.is_identity==='YES'?' GENERATED ALWAYS AS IDENTITY':def?' DEFAULT '+def:''}${c.is_nullable==='NO'?' NOT NULL':''}`;});
  await db.exec(`CREATE TABLE public.${name}(${parts.join(',')})`);
 };
 const old=read('target-before-stage32.json'),cash=read('stage34-target.json'),stock=read('stage35-target.json');
 const protectedTables=['payments','expenses','construction_warehouses','construction_materials','construction_documents','construction_stock_entries','construction_settlement_entries','construction_price_corrections','construction_expense_settlement_audit','construction_report_receipts'];
 for(const name of protectedTables){
  const cols=(name==='payments'||name==='expenses'?cash.columns:stock.columns).filter(c=>c.table_name===name).map(c=>({...c,...(name==='construction_expense_settlement_audit'&&c.column_name==='expense_id'?{is_nullable:'YES'}:{})}));
  cols.push({column_name:'source_import_batch_id',data_type:'uuid'});if(name==='construction_expense_settlement_audit')cols.push({column_name:'source_expense_id',data_type:'integer'});
  await create(name,cols);await db.exec(`ALTER TABLE public.${name} ADD PRIMARY KEY(${name==='construction_report_receipts'?'receipt_id':'id'})`);
 }
 for(const name of ['payments','expenses'])await db.query(`INSERT INTO public.${name} SELECT * FROM jsonb_populate_recordset(NULL::public.${name},convert_from(decode($1,'base64'),'UTF8')::jsonb)`,[readFileSync(root+'/stage35-current-'+name+'.b64','utf8')]);
 for(const t of read('stage35-baseline.json').tables)await db.query(`INSERT INTO public.${t.table_name} SELECT * FROM jsonb_populate_recordset(NULL::public.${t.table_name},convert_from(decode($1,'base64'),'UTF8')::jsonb)`,[t.payload_b64]);
 const previousSQL=readFileSync(root+'/stage35-stock-import.sql','utf8'),previousBatch=read('stage35-stock-batch.json').batch_id;
 const payloads=[...previousSQL.matchAll(/INSERT INTO import_stock_payload SELECT '([^']+)',value FROM jsonb_array_elements\(convert_from\(decode\('([^']+)'/g)];if(payloads.length!==8)throw Error('PREVIOUS_STOCK_PAYLOADS_MISSING');
 for(const m of payloads)await db.query(`INSERT INTO public.${m[1]} SELECT * FROM jsonb_populate_recordset(NULL::public.${m[1]},(SELECT jsonb_agg(value||jsonb_build_object('source_import_batch_id',$2::uuid)) FROM jsonb_array_elements(convert_from(decode($1,'base64'),'UTF8')::jsonb)))`,[m[2],previousBatch]);
 await create('construction_settings',old.columns.filter(c=>c.table_name==='construction_settings'));await db.query(`INSERT INTO construction_settings SELECT * FROM jsonb_populate_record(NULL::construction_settings,$1::jsonb)`,[JSON.stringify(before.settings)]);
 for(const name of ['sms_events','sms_messages','tasks','user_notifications']){await db.exec(`CREATE TABLE ${name}(id integer GENERATED ALWAYS AS IDENTITY)`);for(let i=0;i<before.background[name==='user_notifications'?'notifications':name];i++)await db.exec(`INSERT INTO ${name} DEFAULT VALUES`);}
 for(const name of COST_ORDER)await create(name,fresh.columns.filter(c=>c.table_name===name));
 for(const c of [...fresh.constraints.filter(c=>c.contype!=='f'),...fresh.constraints.filter(c=>c.contype==='f')])await db.exec(`ALTER TABLE public.${c.table_name} ADD CONSTRAINT "${c.conname}" ${c.definition}`);
 for(const idx of fresh.indexes)if(!fresh.constraints.some(c=>c.conname===idx.indexname))await db.exec(idx.indexdef);
 const verify=readFileSync('supabase/migrations/'+readdirSync('supabase/migrations').find(n=>n.endsWith('_company_project_legacy_cash_import.sql')),'utf8').match(/CREATE FUNCTION tozon_internal\.is_verified_cash_import[\s\S]*?END \$guard\$;/)[0];await db.exec(verify);
 const migration=readdirSync('supabase/migrations').find(n=>n.endsWith('_company_project_legacy_cost_import.sql'));await db.exec(readFileSync('supabase/migrations/'+migration,'utf8'));
 await db.exec(sql);
 const actual={
  weighted_allocations:(await db.query(`SELECT m.source_id building_id,e.currency,e.status,sum(e.amount_minor::numeric*(s->>'weight')::numeric/w.total)::text amount_minor FROM cost_expense_allocations c JOIN expenses e ON e.id=c.expense_id CROSS JOIN LATERAL jsonb_array_elements(c.shares) s CROSS JOIN LATERAL (SELECT sum((v->>'weight')::numeric) total FROM jsonb_array_elements(c.shares)v)w JOIN tozon_import.rows m ON m.table_name='buildings' AND m.target_id=s->>'building_id' WHERE c.source_import_batch_id=$1 AND c.mode IN ('DIRECT','SHARED') GROUP BY 1,2,3 ORDER BY 1,2,3`,[batchId])).rows,
  material_usages:(await db.query(`SELECT m.source_id building_id,c.material_kind,c.currency,c.status,sum(c.quantity)::text quantity,sum(c.amount)::text amount FROM cost_material_usages c JOIN tozon_import.rows m ON m.table_name='buildings' AND m.target_id=c.building_id::text WHERE c.source_import_batch_id=$1 GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,[batchId])).rows,
  payments:(await db.query(`SELECT status,sum(paid_amount)::text paid_amount,sum(cash_usd_minor::numeric)::text cash_usd_minor FROM cost_material_payment_links WHERE source_import_batch_id=$1 GROUP BY 1 ORDER BY 1`,[batchId])).rows
 };
 if(JSON.stringify(actual)!==JSON.stringify(totals))throw Error('NUMERIC_COST_TOTAL_DRIFT');
 const imported=(await db.query(`SELECT table_name,count(*)::int rows FROM tozon_import.rows WHERE batch_id=$1 GROUP BY table_name ORDER BY table_name`,[batchId])).rows;
 const report={batch_id:batchId,snapshot_at:read('source-manifest.json').snapshot_at,rows:imported.reduce((n,t)=>n+t.rows,0),tables:imported,typed_rehearsal:true,exact_numeric_totals:true,source_business_fields_preserved:true,share_weights_preserved:true,unresolved_source_audit_entities:missingEntities.length,protected_rows:before.protected_hashes.length,sql_bytes:Buffer.byteLength(sql)};
 writeFileSync(root+'/stage36-cost-import.sql',sql);writeFileSync(root+'/stage36-cost-batch.json',JSON.stringify(report,null,2)+'\n');writeFileSync(root+'/stage36-source-totals.json',JSON.stringify(totals,null,2)+'\n');writeFileSync(root+'/stage36-source-issues.json',JSON.stringify(missingEntities,null,2)+'\n');console.log(JSON.stringify(report));
}catch(e){console.error(JSON.stringify({message:e.message,code:e.code,table:e.table,constraint:e.constraint}));process.exitCode=1;}finally{await db.close();}
