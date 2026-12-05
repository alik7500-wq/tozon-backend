import {PGlite} from '@electric-sql/pglite';
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
// Rehydrate an archived PostgreSQL JSONB projection without parsing its monetary
// payloads through JavaScript. The original archive remains unchanged.
const root=resolve(process.argv[2]);
if(!process.argv[2]||existsSync(root+'/staging-pg'))throw Error('NEW_STAGING_DIRECTORY_REQUIRED');
const manifest=JSON.parse(readFileSync(root+'/source-manifest.json'));
const db=new PGlite(root+'/staging-pg');
try{
 await db.exec('CREATE TABLE source_rows(table_name text,ordinal bigint,payload jsonb,PRIMARY KEY(table_name,ordinal));CREATE TABLE staged_rows(LIKE source_rows INCLUDING ALL);');
 for(const t of manifest.tables){
  const payload=readFileSync(root+'/source/'+t.table_name+'.json','utf8');
  if(createHash('md5').update(payload).digest('hex')!==t.md5)throw Error('SOURCE_CHECKSUM_MISMATCH:'+t.table_name);
  await db.query('INSERT INTO source_rows SELECT $1,ordinality,value FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY',[t.table_name,payload]);
  if((await db.query('SELECT count(*)::int n FROM source_rows WHERE table_name=$1',[t.table_name])).rows[0].n!==t.rows)throw Error('SOURCE_COUNT_MISMATCH');
 }
 const lines=readFileSync(root+'/staged-rows.jsonl','utf8').trim().split('\n');
 await db.query("INSERT INTO staged_rows SELECT r->>'table_name',(r->>'ordinal')::bigint,r->'payload' FROM jsonb_array_elements($1::jsonb) r",['['+lines.join(',')+']']);
 if((await db.query('SELECT count(*)::int n FROM staged_rows')).rows[0].n!==manifest.tables.reduce((n,t)=>n+t.rows,0))throw Error('STAGING_COUNT_MISMATCH');
 if((await db.query('SELECT count(*)::int n FROM source_rows s FULL JOIN staged_rows d USING(table_name,ordinal) WHERE s.ordinal IS NULL OR d.ordinal IS NULL')).rows[0].n)throw Error('STAGING_KEYS_MISMATCH');
 await db.exec("CREATE TABLE staging_identity_map AS SELECT s.table_name,s.ordinal,s.payload->'id' source_id,d.payload->'id' staged_id FROM source_rows s JOIN staged_rows d USING(table_name,ordinal) WHERE s.payload ? 'id'");
 console.log(JSON.stringify({verified_source_tables:manifest.tables.length,restored_staging_rows:lines.length}));
}finally{await db.close();}
