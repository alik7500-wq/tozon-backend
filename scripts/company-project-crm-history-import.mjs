import {TEST_IMPORT_REF} from './company-project-catalog-import.mjs';
export const HISTORY_ORDER=['deal_audit_logs','deal_source_history','lead_assignment_history','lead_interested_units','lead_notes','lead_status_history','unit_status_history'];
const lit=x=>`'${String(x).replaceAll("'","''")}'`;
const ident=x=>{if(!/^[a-z_0-9]+$/.test(x))throw Error('INVALID_IDENTIFIER');return '"'+x+'"';};
export function fingerprintSQL(names,{nativeHistory=false}={}){
 if(!names.length||new Set(names).size!==names.length)throw Error('FINGERPRINT_TABLES_REQUIRED');
 return `SELECT jsonb_agg(to_jsonb(t) ORDER BY table_name) fingerprints FROM (${names.map(t=>`SELECT ${lit(t)} table_name,count(*)::int rows,md5(coalesce(string_agg(md5((${nativeHistory?"to_jsonb(r)-'source_import_batch_id'":'to_jsonb(r)'})::text),'' ORDER BY (${nativeHistory?"to_jsonb(r)-'source_import_batch_id'":'to_jsonb(r)'})::text),'')) hash FROM public.${ident(t)} r${nativeHistory?' WHERE source_import_batch_id IS NULL':''}`).join(' UNION ALL ')})t`;
}
const probes=`jsonb_build_object('sms_events',(SELECT count(*) FROM public.sms_events),'sms_messages',(SELECT count(*) FROM public.sms_messages),'tasks',(SELECT count(*) FROM public.tasks),'notifications',(SELECT count(*) FROM public.user_notifications),'pko_counter',(SELECT to_jsonb(r) FROM tozon_internal.customer_pko_counter r WHERE id=1))`;
export function historyImportSQL({targetRef,batchId,snapshotAt,tables,parentMap,protectedFingerprints,nativeFingerprints}){
 if(targetRef!==TEST_IMPORT_REF)throw Error('TEST_DESTINATION_REQUIRED');
 if(!/^[0-9a-f-]{36}$/.test(batchId)||!snapshotAt)throw Error('INVALID_BATCH');
 if(tables.length!==HISTORY_ORDER.length||new Set(tables.map(t=>t.table_name)).size!==tables.length||tables.some(t=>!HISTORY_ORDER.includes(t.table_name)))throw Error('HISTORY_TABLE_SET_REQUIRED');
 for(const t of tables)if(t.keys.length!==t.rows||!t.columns.includes('id')||t.columns.some(c=>!/^[a-z_0-9]+$/.test(c)||/password|token|secret|source_import_batch_id/.test(c))||!/^[A-Za-z0-9+/=\s]*$/.test(t.payload_b64))throw Error('INVALID_PAYLOAD_METADATA');
 if(nativeFingerprints.length!==HISTORY_ORDER.length||nativeFingerprints.some(t=>!HISTORY_ORDER.includes(t.table_name)))throw Error('NATIVE_BASELINE_REQUIRED');
 if(protectedFingerprints.some(t=>HISTORY_ORDER.includes(t.table_name)))throw Error('PROTECTED_TARGET_OVERLAP');
 const protectedSQL=fingerprintSQL(protectedFingerprints.map(t=>t.table_name)),nativeSQL=fingerprintSQL(HISTORY_ORDER,{nativeHistory:true});
 let sql=`BEGIN;SET LOCAL TIME ZONE 'UTC';SELECT set_config('tozon.import_batch',${lit(batchId)},true);
 CREATE TEMP TABLE import_crm_history_payload(table_name text,payload jsonb) ON COMMIT DROP;
 CREATE TEMP TABLE import_crm_history_keys(table_name text,source_id text,target_id text) ON COMMIT DROP;
 `;
 for(const t of tables){
  sql+=`INSERT INTO import_crm_history_payload SELECT ${lit(t.table_name)},value FROM jsonb_array_elements(convert_from(decode(${lit(t.payload_b64)},'base64'),'UTF8')::jsonb);\n`;
  sql+=`INSERT INTO import_crm_history_keys SELECT ${lit(t.table_name)},value->>'source_id',value->>'target_id' FROM jsonb_array_elements(${lit(JSON.stringify(t.keys))}::jsonb);\n`;
 }
 sql+=`DO $import$ DECLARE n integer;before_probes jsonb;p jsonb;native jsonb;BEGIN
 IF current_user<>'postgres' THEN RAISE EXCEPTION 'OWNER_IMPORT_TRANSACTION_REQUIRED';END IF;
 IF EXISTS(SELECT 1 FROM tozon_import.batches WHERE id=${lit(batchId)}::uuid) THEN RAISE EXCEPTION 'BATCH_ALREADY_IMPORTED';END IF;
 before_probes:=${probes};
 SELECT fingerprints INTO p FROM (${protectedSQL})q;
 IF p IS DISTINCT FROM ${lit(JSON.stringify(protectedFingerprints))}::jsonb THEN RAISE EXCEPTION 'PROTECTED_BASELINE_CHANGED';END IF;
 SELECT fingerprints INTO native FROM (${nativeSQL})q;
 IF native IS DISTINCT FROM ${lit(JSON.stringify(nativeFingerprints))}::jsonb THEN RAISE EXCEPTION 'NATIVE_BASELINE_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(${lit(JSON.stringify(parentMap))}::jsonb) p(table_name text,source_id text,target_id text,payload_hash text) LEFT JOIN tozon_import.rows r USING(table_name,source_id,target_id,payload_hash) WHERE r.batch_id IS NULL) THEN RAISE EXCEPTION 'PARENT_MAPPING_CHANGED';END IF;
 INSERT INTO tozon_import.batches(id,source_ref,snapshot_at,description) VALUES(${lit(batchId)}::uuid,'yeslzrrcwgcqfxhgbrqk',${lit(snapshotAt)}::timestamptz,'Preserved CRM history; no status replay, assignment or notifications');
 `;
 for(const name of HISTORY_ORDER){
  const t=tables.find(t=>t.table_name===name);
  sql+=`INSERT INTO public.${ident(name)}(${t.columns.map(ident).join(',')},source_import_batch_id) OVERRIDING SYSTEM VALUE SELECT ${t.columns.map(c=>'r.'+ident(c)).join(',')},${lit(batchId)}::uuid FROM jsonb_populate_recordset(NULL::public.${ident(name)},(SELECT coalesce(jsonb_agg(payload),'[]'::jsonb) FROM import_crm_history_payload WHERE table_name=${lit(name)}))r;\n`;
  sql+=`GET DIAGNOSTICS n=ROW_COUNT;IF n<>${t.rows} THEN RAISE EXCEPTION 'IMPORT_COUNT_MISMATCH:${name}';END IF;\n`;
  const actual=`(SELECT jsonb_object_agg(k,rj->k) FROM unnest(ARRAY[${t.columns.map(lit).join(',')}])k)`;
  sql+=`IF EXISTS(SELECT 1 FROM import_crm_history_payload p LEFT JOIN LATERAL(SELECT to_jsonb(r) rj FROM public.${ident(name)} r WHERE r.id::text=p.payload->>'id')d ON true WHERE p.table_name=${lit(name)} AND ${actual} IS DISTINCT FROM p.payload) THEN RAISE EXCEPTION 'IMPORTED_VALUE_DRIFT:${name}';END IF;\n`;
  sql+=`INSERT INTO tozon_import.rows SELECT ${lit(batchId)}::uuid,k.table_name,k.source_id,k.target_id,md5(p.payload::text) FROM import_crm_history_keys k JOIN import_crm_history_payload p ON p.table_name=k.table_name AND p.payload->>'id'=k.target_id WHERE k.table_name=${lit(name)};\n`;
 }
 sql+=`IF p IS DISTINCT FROM (SELECT fingerprints FROM (${protectedSQL})q) THEN RAISE EXCEPTION 'PROTECTED_HISTORY_CHANGED';END IF;
 IF native IS DISTINCT FROM (SELECT fingerprints FROM (${nativeSQL})q) THEN RAISE EXCEPTION 'NATIVE_HISTORY_CHANGED';END IF;
 IF before_probes IS DISTINCT FROM ${probes} THEN RAISE EXCEPTION 'IMPORT_SIDE_EFFECT';END IF;END $import$;\n`;
 for(const name of HISTORY_ORDER)sql+=`DO $seq$ DECLARE seq text;n bigint;previous bigint;BEGIN seq:=pg_get_serial_sequence('public.${name}','id');IF seq IS NOT NULL THEN SELECT max(id) INTO n FROM public.${ident(name)};IF n IS NOT NULL THEN EXECUTE format('SELECT last_value FROM %s',seq) INTO previous;PERFORM setval(seq,greatest(n,previous),true);END IF;END IF;END $seq$;\n`;
 return sql+'COMMIT;\n';
}
