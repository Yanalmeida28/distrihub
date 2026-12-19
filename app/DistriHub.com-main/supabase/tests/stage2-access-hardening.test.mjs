import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../migrations/20261219035842_stage2_access_hardening.sql', import.meta.url), 'utf8');
const owner = '11111111-1111-4111-8111-111111111111';
const employee = '22222222-2222-4222-8222-222222222222';
const outsider = '33333333-3333-4333-8333-333333333333';
const customer = '44444444-4444-4444-8444-444444444444';
const branch = '55555555-5555-4555-8555-555555555555';
const second = '66666666-6666-4666-8666-666666666666';
const path = employee + '/' + customer + '/linked.webp';
const pending = employee + '/' + customer + '/pending.webp';

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA partner_cadastros_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
      $$ SELECT nullif(current_setting('test.actor',true),'')::uuid $$;
    CREATE TABLE public.partner_customers(id uuid primary key, user_id uuid, branch_id uuid, name text, photo_url text);
    CREATE TABLE public.partner_salespeople(user_id uuid, auth_user_id uuid, branch_id uuid, active boolean, blocked_modules text[]);
    ALTER TABLE public.partner_customers ENABLE ROW LEVEL SECURITY;
    CREATE POLICY fixture_customer_rows ON public.partner_customers FOR SELECT TO authenticated
      USING (user_id=auth.uid());
    CREATE TABLE storage.objects(name text primary key,bucket_id text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION partner_cadastros_private.can_manage(uuid,uuid) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
      SELECT auth.uid()=$1 OR EXISTS(
        SELECT 1 FROM public.partner_salespeople sp
        WHERE sp.user_id=$1 AND sp.auth_user_id=auth.uid() AND sp.branch_id=$2
          AND sp.active AND NOT ('cadastros'=ANY(sp.blocked_modules))
      );
    $$;
    CREATE FUNCTION public.partner_has_saas_access(uuid,text) RETURNS boolean
    LANGUAGE sql AS $$ SELECT current_setting('test.blocked',true) IS DISTINCT FROM 'true' $$;
    CREATE FUNCTION partner_cadastros_private.can_access_customer_file(p_path text,p_write boolean DEFAULT false)
    RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
    DECLARE folder text[]:=string_to_array(p_path,'/'); c public.partner_customers%ROWTYPE;
    BEGIN
      IF auth.uid() IS NULL OR coalesce(folder[2],'') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RETURN false; END IF;
      SELECT * INTO c FROM public.partner_customers WHERE id=folder[2]::uuid;
      RETURN FOUND AND public.partner_has_saas_access(c.user_id,'cadastros')
        AND partner_cadastros_private.can_manage(c.user_id,c.branch_id)
        AND (folder[1]=auth.uid()::text OR (NOT p_write AND c.photo_url=p_path));
    END $$;
    CREATE POLICY customer_photo_read_authorized ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id='customer-photos' AND partner_cadastros_private.can_access_customer_file(name));
    CREATE POLICY customer_photo_insert_authorized ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id='customer-photos' AND partner_cadastros_private.can_access_customer_file(name,true));
    CREATE POLICY customer_photo_update_authorized ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id='customer-photos' AND partner_cadastros_private.can_access_customer_file(name,true))
      WITH CHECK (bucket_id='customer-photos' AND partner_cadastros_private.can_access_customer_file(name,true));
    CREATE POLICY customer_photo_delete_unlinked ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id='customer-photos' AND partner_cadastros_private.can_access_customer_file(name,true)
        AND NOT EXISTS(SELECT 1 FROM public.partner_customers WHERE photo_url=name));
    CREATE FUNCTION public.record_payment_transaction(uuid,numeric,text,text,text) RETURNS uuid
      LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT $1 $$;
    REVOKE EXECUTE ON FUNCTION public.record_payment_transaction(uuid,numeric,text,text,text) FROM PUBLIC,anon;
    GRANT EXECUTE ON FUNCTION public.record_payment_transaction(uuid,numeric,text,text,text) TO authenticated,service_role;
    CREATE FUNCTION public.apply_saas_payment(text,text,text,numeric,text,timestamptz,timestamptz) RETURNS boolean
      LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT true $$;
    REVOKE EXECUTE ON FUNCTION public.apply_saas_payment(text,text,text,numeric,text,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
    GRANT EXECUTE ON FUNCTION public.apply_saas_payment(text,text,text,numeric,text,timestamptz,timestamptz) TO service_role;
    GRANT USAGE ON SCHEMA auth,storage,partner_cadastros_private TO authenticated;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
    GRANT SELECT ON partner_customers TO authenticated;
    INSERT INTO partner_customers VALUES ('${customer}','${owner}','${branch}','Fixture','${path}');
    INSERT INTO partner_salespeople VALUES ('${owner}','${employee}','${branch}',true,'{}');
    INSERT INTO storage.objects VALUES ('${path}','customer-photos'),('${pending}','customer-photos');
  `);
  const login = async (actor, role = 'authenticated') => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('test.actor',$1,false)", [actor]);
    await db.exec('SET ROLE ' + role);
  };
  return { db, login };
}

test('customer file cleanup protects a linked photo even when the customer row is hidden by RLS', async () => {
  const { db, login } = await fixture();
  try {
    await login(employee);
    assert.equal((await db.query('SELECT * FROM partner_customers')).rows.length, 0);
    // Reproduce the pre-migration behavior solely in the disposable fixture.
    await db.exec('BEGIN');
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[path])).rows.length,1);
    await db.exec('ROLLBACK');
    await db.exec('RESET ROLE');
    await db.exec(migration);
    await login(employee);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[path])).rows.length,0);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[pending])).rows.length,1);
    await login(owner);
    assert.equal((await db.query('SELECT name FROM storage.objects')).rows[0].name,path);
    await login(outsider);
    assert.equal((await db.query('SELECT name FROM storage.objects')).rows.length,0);
    assert.equal((await db.query('SELECT partner_cadastros_private.can_delete_customer_file($1) AS allowed',[path])).rows[0].allowed,false);
    await login(employee);
    await db.exec('RESET ROLE; UPDATE public.partner_customers SET photo_url=NULL; SET ROLE authenticated');
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[path])).rows.length,1);
  } finally { await db.close(); }
});

test('photo access retains uploader, branch, blocked-module, subscription and anonymous guards', async () => {
  const { db, login } = await fixture();
  try {
    await db.exec(migration);
    await login(owner);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[pending])).rows.length,0);
    await login(employee);
    await db.exec(`RESET ROLE; UPDATE public.partner_salespeople SET branch_id='${second}'; SET ROLE authenticated`);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[pending])).rows.length,0);
    await db.exec(`RESET ROLE; UPDATE public.partner_salespeople SET branch_id='${branch}', blocked_modules=ARRAY['cadastros']; SET ROLE authenticated`);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[pending])).rows.length,0);
    await db.exec("RESET ROLE; UPDATE public.partner_salespeople SET blocked_modules='{}'; SET ROLE authenticated");
    await db.query("SELECT set_config('test.blocked','true',false)");
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[pending])).rows.length,0);
    await db.query("SELECT set_config('test.blocked','false',false)");
    const fresh=employee+'/'+customer+'/new.webp';
    await db.query("INSERT INTO storage.objects VALUES($1,'customer-photos')",[fresh]);
    assert.equal((await db.query('DELETE FROM storage.objects WHERE name=$1 RETURNING name',[fresh])).rows.length,1);
    await db.exec('RESET ROLE');
    assert.equal((await db.query("SELECT has_function_privilege('anon','partner_cadastros_private.can_delete_customer_file(text)','EXECUTE') AS allowed")).rows[0].allowed,false);
  } finally { await db.close(); }
});

test('legacy gateway execution is server-only and subscription payment grants stay unchanged', async () => {
  const { db, login } = await fixture();
  try {
    const signature = 'public.record_payment_transaction(uuid,numeric,text,text,text)';
    const check = async(role, fn) => (await db.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",[role,fn])).rows[0].allowed;
    assert.equal(await check('authenticated',signature),true);
    await db.exec(migration);
    await db.exec(migration); // safely repeatable
    assert.equal(await check('authenticated',signature),false);
    assert.equal(await check('anon',signature),false);
    assert.equal(await check('service_role',signature),true);
    const current = 'public.apply_saas_payment(text,text,text,numeric,text,timestamptz,timestamptz)';
    assert.equal(await check('service_role',current),true);
    assert.equal(await check('authenticated',current),false);
    await login(employee);
    await assert.rejects(db.query("SELECT public.record_payment_transaction($1,100,'approved','fixture',NULL)",[customer]),/permission denied/);
    await login('', 'service_role');
    assert.equal((await db.query("SELECT public.record_payment_transaction($1,100,'approved','fixture',NULL) AS id",[customer])).rows[0].id,customer);
  } finally { await db.close(); }
});
