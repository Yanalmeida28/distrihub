import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const [owner, other, staff, pilot, sibling, disabled, foreign] = Array.from({length:7},(_,i)=>id(i+1));
test('assistant config is owner-only, branch-isolated, validates preferences and never activates automation', async()=>{
 const db=new PGlite();
 try {
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA atendimento_private;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
 CREATE TABLE atendimento_private.channels(company_id uuid,branch_id uuid,provider text,PRIMARY KEY(company_id,branch_id));
 INSERT INTO atendimento_private.channels VALUES ('${owner}','${pilot}','test'),('${owner}','${sibling}','test'),('${owner}','${disabled}','meta'),('${other}','${foreign}','test');
 CREATE FUNCTION atendimento_private.workspace(company uuid,branch uuid,operator uuid,credential text,action text,input jsonb)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('enabled',exists(select 1 from atendimento_private.channels where company_id=company and branch_id=branch and provider='test')) $$;
 `);
 await db.exec(await readFile(new URL('../migrations/20261218033801_distrihub_ai_assistant_profile.sql',import.meta.url),'utf8'));
 const auth=async user=>{await db.exec('RESET ROLE; SET ROLE authenticated');await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);};
 const call=async(action,input={},branch=pilot,company=owner,operator=null)=>(await db.query('SELECT public.distrihub_ai_profile($1,$2,$3,null,$4,$5::jsonb) result',[company,branch,operator,action,JSON.stringify(input)])).rows[0].result;
 const settings={name:'Sofia',tone:'friendly',greeting:'Olá!',hours:'8h–18h',business_notes:'Retirada na loja',allow_stock:true,allow_quote:true};
 await auth(owner);
 assert.equal(await call('get'),null);
 assert.deepEqual(await call('save',settings),settings);
 assert.deepEqual(await call('get'),settings);
 assert.equal(await call('get',{},sibling),null);
 await assert.rejects(call('get',{},foreign,other),/AI_PROFILE_DENIED/);
 await assert.rejects(call('get',{},disabled),/AI_PROFILE_DENIED/);
 await assert.rejects(call('save',{...settings,allow_stock:false}),/AI_PROFILE_INVALID/);
 await assert.rejects(call('save',{...settings,name:''}),/AI_PROFILE_INVALID/);
 await assert.rejects(call('save',{...settings,tone:'whatever'}),/AI_PROFILE_INVALID/);
 await assert.rejects(call('get',{},pilot,owner,staff),/AI_PROFILE_DENIED/);
 await assert.rejects(db.query('SELECT * FROM atendimento_private.assistant_profiles'),/permission denied/);
 await auth(staff);
 await assert.rejects(call('get'),/AI_PROFILE_DENIED/);
 await auth(other);
 assert.equal(await call('get',{},foreign,other),null);
 await assert.rejects(call('get'),/AI_PROFILE_DENIED/);
 await db.exec('RESET ROLE; SET ROLE anon');
 await assert.rejects(call('get'),/permission denied/);
 } finally {await db.close();}
});
