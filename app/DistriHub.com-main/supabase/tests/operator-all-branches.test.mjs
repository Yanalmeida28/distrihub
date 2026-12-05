import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../migrations/20261029204344_optional_operator_all_branches.sql', import.meta.url), 'utf8');
const ids = Array.from({ length: 10 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
const [owner, other, a, b, foreign, admin, manager, seller, adminAuth, inactive] = ids;
test('all-branch access is explicit, owner-authorized, role-bound, tenant-isolated and revocable', async () => {
 const db = new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.actor',true),'')::uuid $$;
   CREATE TABLE public.partner_profiles(id uuid PRIMARY KEY);
   CREATE TABLE public.partner_branches(id uuid PRIMARY KEY,user_id uuid,name text,is_active boolean DEFAULT true);
   CREATE TABLE public.partner_salespeople(id uuid PRIMARY KEY,user_id uuid,auth_user_id uuid,name text,role text,active boolean,branch_id uuid,pin_hash text);
   CREATE TABLE public.partner_audit_logs(id text,user_id uuid,actor_name text,actor_role text,action text,entity_type text,entity_id text,details text);
   CREATE FUNCTION public.verify_partner_salesperson_pin(text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT md5($1)=$2 $$;
   INSERT INTO partner_profiles VALUES ('${owner}'),('${other}');
   INSERT INTO partner_branches VALUES ('${a}','${owner}','Atacado',true),('${b}','${owner}','Varejo',true),('${foreign}','${other}','Outra empresa',true);
   INSERT INTO partner_salespeople VALUES ('${admin}','${owner}','${adminAuth}','Amanda','administrador',true,'${a}',md5('1234')),
    ('${manager}','${owner}',NULL,'Gerente','gerente',true,'${a}',md5('9876')),
    ('${seller}','${owner}',NULL,'Vendedor','vendedor',true,'${a}',md5('4567')),
    ('${inactive}','${owner}',NULL,'Amanda','administrador',false,'${b}',md5('9999'));`);
  await db.exec(migration);
  const actor = id => db.query("select set_config('test.actor',$1,false)", [id]);
  const resolve = async (id,pin,branch=null) => (await db.query('select * from public.resolve_partner_pdv_operator($1,$2,$3)',[id,pin,branch])).rows[0];
  const grant = async (id,allowed) => (await db.query('select public.set_partner_salesperson_branch_access($1,$2) as ok',[id,allowed])).rows[0].ok;
  await actor(owner);
  assert.equal((await resolve(null,null,b)).branch_id,b);
  assert.equal((await resolve(admin,'1234')).branch_id,a);
  await assert.rejects(resolve(admin,'1234',b),/filial/);
  await assert.rejects(resolve(manager,'9876',b),/filial/);
  assert.equal(await grant(admin,true),true);
  assert.equal((await resolve(admin,'1234',b)).branch_id,b);
  assert.equal((await resolve(admin,'1234',b)).role,'administrador');
  assert.equal(await grant(manager,true),true);
  assert.equal((await resolve(manager,'9876',b)).branch_id,b);
  await assert.rejects(resolve(admin,'wrong',b),/PIN/);
  await assert.rejects(resolve(admin,'1234',foreign),/filial/);
  await assert.rejects(resolve(inactive,'9999',b),/inativo/);
  await assert.rejects(grant(seller,true),/administrador ou gerente/);
  const directory=(await db.query('select public.list_partner_operator_directory() as data')).rows[0].data;
  assert.equal(directory.length,4);
  assert.equal(directory.find(row=>row.id===admin).branch_name,'Atacado');
  assert.equal(directory.find(row=>row.id===inactive).branch_name,'Varejo');
  assert.equal(directory.find(row=>row.id===inactive).active,false);
  assert.ok(directory.every(row=>!('pin_hash' in row)&&!('email' in row)));
  const scope=(await db.query('select public.read_partner_operator_branch_access($1,$2) as data',[admin,'1234'])).rows[0].data;
  assert.equal(scope.can_access_all_branches,true);
  assert.deepEqual(scope.branches.map(row=>row.id).sort(),[a,b].sort());
  await actor(adminAuth);
  assert.equal((await resolve(null,null,b)).branch_id,b);
  assert.equal((await db.query('select public.partner_employee_can_access_branch($1,$2) as ok',[owner,b])).rows[0].ok,true);
  assert.equal((await db.query('select public.list_partner_operator_directory() as data')).rows[0].data.length,1);
  await assert.rejects(grant(admin,true),/proprietário/);
  await actor(other);await assert.rejects(grant(admin,true),/empresa/);
  await actor(owner);assert.equal(await grant(admin,false),false);
  await assert.rejects(resolve(admin,'1234',b),/filial/);
  assert.equal(await grant(admin,true),true);
  await db.query("update partner_salespeople set role='caixa' where id=$1",[admin]);
  assert.equal((await db.query('select can_access_all_branches as allowed from partner_salespeople where id=$1',[admin])).rows[0].allowed,false);
  await assert.rejects(resolve(admin,'1234',b),/filial/);
  await db.query('update partner_branches set is_active=false where id=$1',[b]);
  await assert.rejects(resolve(manager,'9876',b),/filial/);
  await actor('');await assert.rejects(resolve(admin,'1234',a),/autenticado/);
  assert.equal((await db.query("select has_function_privilege('anon','public.list_partner_operator_directory()','EXECUTE') as ok")).rows[0].ok,false);
 } finally { await db.close(); }
});

test('staff administration keeps actions within authorized branches and omits PIN data from replies', async () => {
 const db = new PGlite();
 const sql = (query,args=[])=>db.query(query,args);
 const session = id=>sql("SELECT set_config('test.actor',$1,false)",[id]);
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
   CREATE SCHEMA extensions; CREATE SCHEMA partner_subscription_private;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('test.actor',true),'')::uuid$$;
   CREATE FUNCTION extensions.crypt(text,text) RETURNS text LANGUAGE sql AS $$SELECT md5($1)$$;
   CREATE FUNCTION extensions.gen_salt(text) RETURNS text LANGUAGE sql AS $$SELECT $1$$;
   CREATE FUNCTION partner_subscription_private.require_actor(text) RETURNS void LANGUAGE sql AS $$SELECT$$;
   CREATE FUNCTION partner_subscription_private.require_operator_module(text,uuid) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN IF EXISTS(SELECT 1 FROM public.partner_salespeople WHERE id=$2 AND $1=ANY(blocked_modules)) THEN RAISE EXCEPTION 'Módulo bloqueado'; END IF; END$$;
   CREATE FUNCTION partner_subscription_private.require_collaborator_module(text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN IF EXISTS(SELECT 1 FROM public.partner_salespeople WHERE auth_user_id=auth.uid() AND $1=ANY(blocked_modules)) THEN RAISE EXCEPTION 'Módulo bloqueado'; END IF; END$$;
   CREATE TABLE partner_profiles(id uuid PRIMARY KEY);
   CREATE TABLE partner_branches(id uuid PRIMARY KEY,user_id uuid,name text,is_active boolean DEFAULT true);
   CREATE TABLE partner_salespeople(id uuid PRIMARY KEY,user_id uuid,auth_user_id uuid,name text,role text,
     active boolean,branch_id uuid,pin text,pin_hash text,commission_rate numeric,phone text,email text,
     created_at timestamptz DEFAULT now(), blocked_modules text[] NOT NULL DEFAULT '{}',
     pin_configured boolean GENERATED ALWAYS AS (pin_hash IS NOT NULL) STORED);
   CREATE TABLE partner_audit_logs(id text,user_id uuid,actor_name text,actor_role text,action text,entity_type text,entity_id text,details text);
   CREATE FUNCTION public.verify_partner_salesperson_pin(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT md5($1)=$2$$;
   INSERT INTO partner_profiles VALUES ('${owner}'),('${other}');
   INSERT INTO partner_branches VALUES ('${a}','${owner}','Atacado',true),('${b}','${owner}','Varejo',true),('${foreign}','${other}','Outra empresa',true);
   INSERT INTO partner_salespeople(id,user_id,auth_user_id,name,role,active,branch_id,pin_hash) VALUES
     ('${admin}','${owner}','${adminAuth}','Gerente','gerente',true,'${a}',md5('4321')),
     ('${manager}','${owner}',NULL,'Vendedor B','vendedor',true,'${b}',md5('4321')),
     ('${seller}','${owner}',NULL,'Vendedor A','vendedor',true,'${a}',md5('4321')),
     ('${inactive}','${other}',NULL,'Outra empresa','vendedor',true,'${foreign}',md5('4321'));`);
  await db.exec(migration);
  await db.exec(await readFile(new URL('./fixtures/staff_administration_production.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../migrations/20261205170000_scope_staff_administration.sql',import.meta.url),'utf8'));

  const change = async (id,branch,op=null,pin=null)=> (await sql(
   "SELECT to_jsonb(execute_partner_salesperson_mutation($1,'Atualizado','vendedor',0,NULL,NULL,true,$2,$3,$4,NULL)) AS data",[id,branch,op,pin])).rows[0].data;
  const remove = (id)=>sql('SELECT execute_partner_salesperson_delete(NULL,NULL,$1)',[id]);
  const changePin = id=>sql("SELECT set_partner_salesperson_pin($1,'1234')",[id]);
  const modules = async (operator,pin,blocked)=> (await sql(
   "SELECT to_jsonb(update_partner_salesperson_access($1,'Atualizado','vendedor',0,NULL,NULL,true,$2,$3,$4,NULL,$5)) AS data",
   [seller,a,operator,pin,blocked])).rows[0].data;

  await session(adminAuth);
  await assert.rejects(change(manager,a), /filial do colaborador/);
  await assert.rejects(change(seller,b), /filial/);
  await assert.rejects(remove(manager), /filial do colaborador/);
  await assert.rejects(changePin(manager), /filial do colaborador/);
  await assert.rejects(remove(inactive), /empresa/);
  const saved = await change(seller,a);
  assert.equal(saved.pin_hash,null);
  assert.equal(saved.pin,null);
  assert.equal(saved.pin_configured,true);
  await changePin(seller);
  assert.equal((await sql('SELECT branch_id,name FROM partner_salespeople WHERE id=$1',[manager])).rows[0].name,'Vendedor B');

  await session(owner);
  await assert.rejects(change(manager,a,admin,'4321'), /filial do colaborador/);
  await assert.rejects(modules(admin,'4321',['pdv']), /Área do proprietário/);
  assert.deepEqual((await modules(admin,'4321',[])).blocked_modules,[]);
  const ownerSaved=await modules(null,null,['pdv']);
  assert.deepEqual(ownerSaved.blocked_modules,['pdv']);
  assert.equal(ownerSaved.pin_hash,null);
  assert.equal(ownerSaved.pin_configured,true);
  assert.equal((await sql('SELECT pin_hash=md5($2) AS saved FROM partner_salespeople WHERE id=$1',[seller,'1234'])).rows[0].saved,true);

  await sql("UPDATE partner_salespeople SET blocked_modules=ARRAY['administrativo'] WHERE id=$1",[admin]);
  await assert.rejects(change(seller,a,admin,'4321'), /Módulo bloqueado/);
  await session(adminAuth);
  await assert.rejects(change(seller,a), /Módulo bloqueado/);
  await assert.rejects(remove(seller), /Módulo bloqueado/);
  await session(owner);
  await sql("UPDATE partner_salespeople SET blocked_modules='{}' WHERE id=$1",[admin]);
  await sql('SELECT set_partner_salesperson_branch_access($1,true)',[admin]);
  await session(adminAuth);
  await changePin(manager);
  assert.equal((await change(manager,b)).branch_id,b);
  await remove(manager);
  assert.equal((await sql('SELECT count(*)::int AS count FROM partner_salespeople WHERE id=$1',[manager])).rows[0].count,0);
 } finally {await db.close();}
});
