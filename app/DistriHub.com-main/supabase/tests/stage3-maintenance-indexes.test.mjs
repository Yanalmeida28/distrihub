import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../migrations/20261219040105_stage3_foreign_key_lookup_indexes.sql', import.meta.url), 'utf8');

test('maintenance indexes cover the selected lookup columns without changing records, constraints or RLS', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA atendimento_private;
      CREATE SCHEMA partner_cash_private;
      CREATE SCHEMA partner_operations_private;
      CREATE SCHEMA picking_private;
      CREATE TABLE atendimento_private.audit(id integer PRIMARY KEY, conversation_id uuid);
      CREATE TABLE atendimento_private.conversations(id integer PRIMARY KEY, customer_id uuid, company_id uuid);
      CREATE TABLE atendimento_private.channels(company_id uuid,branch_id uuid, PRIMARY KEY(company_id,branch_id));
      CREATE TABLE atendimento_private.messages(conversation_id uuid,company_id uuid,branch_id uuid,position integer);
      CREATE INDEX atendimento_history ON atendimento_private.messages(conversation_id,position DESC);
      CREATE TABLE partner_cash_private.operator_cash_requirements(company_id uuid,operator_id uuid,PRIMARY KEY(company_id,operator_id));
      CREATE TABLE partner_operations_private.service_schedules(id integer PRIMARY KEY, company_id uuid,branch_id uuid,first_at timestamptz);
      CREATE INDEX service_schedules_branch ON partner_operations_private.service_schedules(company_id,branch_id,first_at);
      CREATE TABLE picking_private.events(id integer PRIMARY KEY,sale_id uuid);
      CREATE TABLE picking_private.jobs(sale_id uuid PRIMARY KEY,company_id uuid,branch_id uuid,created_at timestamptz);
      CREATE INDEX picking_jobs_scope ON picking_private.jobs(company_id,branch_id,created_at DESC,sale_id);
      CREATE TABLE public.partner_price_list_items(price_list_id uuid,user_id uuid,branch_id uuid,product_id uuid,PRIMARY KEY(price_list_id, product_id));
      CREATE INDEX partner_price_list_items_scope ON public.partner_price_list_items(user_id,branch_id);
      ALTER TABLE public.partner_price_list_items ENABLE ROW LEVEL SECURITY;
      INSERT INTO atendimento_private.audit VALUES (1,'11111111-1111-4111-8111-111111111111');
      INSERT INTO public.partner_price_list_items VALUES ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
    `);
    const constraints = async () => (await db.query("select conname,pg_get_constraintdef(oid) as definition from pg_constraint where connamespace in (select oid from pg_namespace where nspname in ('public','atendimento_private','partner_cash_private','partner_operations_private','picking_private')) order by conname")).rows;
    const before = await constraints();
    await db.exec(migration);
    await db.exec(migration);
    const actual = await db.query("select schemaname,tablename,indexname,indexdef from pg_indexes where indexname like 'stg3_%' order by indexname");
    const expected = [
      ['atendimento_private','audit','conversation_id'],
      ['atendimento_private','conversations','customer_id, company_id'],
      ['partner_cash_private','operator_cash_requirements','operator_id'],
      ['partner_operations_private','service_schedules','branch_id'],
      ['picking_private','events','sale_id'],
      ['picking_private','jobs','branch_id'],
      ['public','partner_price_list_items','branch_id'],
      ['public','partner_price_list_items','product_id'],
    ];
    assert.equal(actual.rows.length, expected.length);
    for (const [schema,table,columns] of expected) {
      assert.ok(actual.rows.some(row=>row.schemaname===schema && row.tablename===table && row.indexdef.endsWith('('+columns+')')),schema+'.'+table+' '+columns);
    }
    assert.deepEqual(await constraints(),before);
    assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.partner_price_list_items'::regclass")).rows[0].relrowsecurity,true);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM public.partner_price_list_items")).rows[0].n,1);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM atendimento_private.audit")).rows[0].n,1);
    // Disable sequential scans only in this disposable fixture to establish
    // the index is usable; this is not a production latency benchmark.
    await db.exec('SET enable_seqscan=off');
    const plan=await db.query("EXPLAIN SELECT * FROM atendimento_private.audit WHERE conversation_id='11111111-1111-4111-8111-111111111111'::uuid");
    assert.match(JSON.stringify(plan.rows),/stg3_customer_conversation_audit_idx/);
  } finally { await db.close(); }
});
