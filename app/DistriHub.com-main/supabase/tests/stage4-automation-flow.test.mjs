import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [company, other, branch, sibling, foreign, operator, second, denied, buyer, otherBuyer, quote, wrongBuyer, wrongBranch, operatorAuth, deniedAuth] = Array.from({ length: 15 }, (_, i) => id(i + 1));

const product = id(80);

test('integrated isolated pilot: real chat, profile, quote and picking RPCs; simulated PDV payment; no external usage', async () => {
 const db = new PGlite();
 try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE SCHEMA partner_subscription_private;
      CREATE SCHEMA partner_access_private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        'SELECT nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
      CREATE TABLE partner_profiles(id uuid PRIMARY KEY);
      CREATE TABLE partner_branches(id uuid PRIMARY KEY,user_id uuid,is_active boolean DEFAULT true);
      CREATE TABLE partner_customers(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,name text);
      CREATE TABLE partner_salespeople(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,active boolean,blocked_modules text[],name text,auth_user_id uuid);
      CREATE TABLE partner_sales(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,customer_id uuid,status text,total numeric);
      CREATE TABLE public.partner_products(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,name text,sku text,barcode text,stock integer,control_stock boolean,is_service boolean,sale_price numeric,wholesale_price numeric,premium_price numeric);
      CREATE FUNCTION partner_subscription_private.state(uuid) RETURNS jsonb LANGUAGE sql AS
        'SELECT ''{"can_access":true,"features":["pedidos"]}''::jsonb';
      CREATE FUNCTION partner_subscription_private.require_collaborator_module(text) RETURNS void LANGUAGE plpgsql AS 'BEGIN END';
      CREATE FUNCTION partner_subscription_private.require_operator_module(feature text, staff uuid) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN IF EXISTS (SELECT 1 FROM public.partner_salespeople WHERE id=staff AND feature=ANY(blocked_modules))
      THEN RAISE EXCEPTION 'MODULE_DENIED'; END IF; END $$;
      CREATE FUNCTION partner_access_private.has_branch(staff uuid,company uuid,branch uuid) RETURNS boolean LANGUAGE sql AS
        'SELECT EXISTS(SELECT 1 FROM public.partner_salespeople WHERE id=staff AND user_id=company AND branch_id=branch)';
      CREATE FUNCTION public.resolve_partner_pdv_operator(staff uuid, credential text, branch uuid)
        RETURNS TABLE(company_id uuid,salesperson_id uuid,branch_id uuid,role text) LANGUAGE sql AS $$
          SELECT auth.uid(),null::uuid,branch,'administrador'::text WHERE staff IS NULL
            AND EXISTS(SELECT 1 FROM public.partner_profiles WHERE id=auth.uid())
          UNION ALL SELECT op.user_id,op.id,op.branch_id,'atendente'::text FROM public.partner_salespeople op
           WHERE op.active AND ((staff IS NULL AND op.auth_user_id=auth.uid()) OR
             (staff=op.id AND credential='1234' AND (op.user_id=auth.uid() OR op.auth_user_id=auth.uid())))
        $$;
      CREATE FUNCTION public.update_partner_salesperson_access(uuid,text,text,numeric,text,text,boolean,uuid,uuid,text,text,text[])
        RETURNS text[] LANGUAGE sql AS $$ SELECT ARRAY['suporte','fiscal'] $$;
      INSERT INTO partner_profiles VALUES ('${company}'),('${other}');
      INSERT INTO partner_branches(id,user_id) VALUES ('${branch}','${company}'),('${sibling}','${company}'),('${foreign}','${other}');
      INSERT INTO partner_salespeople VALUES
        ('${operator}','${company}','${branch}',true,'{}','Primeiro','${operatorAuth}'),
        ('${second}','${company}','${branch}',true,'{}','Segundo',NULL),
        ('${denied}','${company}','${branch}',true,'{atendimento}','Bloqueado','${deniedAuth}');
      INSERT INTO partner_customers VALUES
        ('${buyer}','${company}','${branch}','Cliente A'),('${otherBuyer}','${company}','${branch}','Cliente B');
      INSERT INTO partner_sales VALUES
        ('${quote}','${company}','${branch}','${buyer}','aberta',10),
        ('${wrongBuyer}','${company}','${branch}','${otherBuyer}','aberta',20),
        ('${wrongBranch}','${company}','${sibling}','${buyer}','aberta',30);
      ALTER TABLE partner_sales ADD COLUMN sale_number bigint DEFAULT 1, ADD COLUMN customer_name text DEFAULT 'Cliente teste',
        ADD COLUMN items jsonb, ADD COLUMN payment_status text DEFAULT 'pendente', ADD COLUMN payment_method text,
        ADD COLUMN delivery_type text DEFAULT 'retirada', ADD COLUMN delivery_status text DEFAULT 'pendente';
      INSERT INTO partner_products VALUES ('${product}','${company}','${branch}','Produto teste','ABC','123',20,true,false,10,8,9);
      UPDATE partner_sales SET items='[{"product_id":"${product}","quantity":2}]',status='pre_venda' WHERE id='${quote}';
    `);

    for (const migration of [
      '20261123051946_atendimento_chat.sql', '20261123152117_atendimento_recovery.sql',
      '20261216163239_atendimento_pilot_access.sql', '20261216164233_atendimento_fulfillment.sql',
      '20261218033801_distrihub_ai_assistant_profile.sql', '20261218044241_stage4_automation_usage.sql',
    ]) await db.exec(await readFile(new URL('../migrations/'+migration,import.meta.url),'utf8'));
    await db.query("INSERT INTO atendimento_private.channels(company_id,branch_id,provider,address) VALUES ($1,$2,'test','pilot'),($1,$3,'test','pilot-2'),($4,$5,'test','foreign')",
      [company,branch,sibling,other,foreign]);
    const authenticate=async user=>{await db.exec('RESET ROLE; SET ROLE authenticated');await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);};
    const rpc=async(name,action,input={},staff=null,c=company,b=branch)=>(await db.query(
      'SELECT public.'+name+'($1,$2,$3,$4,$5,$6::jsonb) result',[c,b,staff,staff?'1234':null,action,JSON.stringify(input)])).rows[0].result;
    const chat=(action,input={})=>rpc('atendimento_workspace',action,input);
    const pick=(action,input={})=>rpc('pilot_order_workspace',action,input);
    const usage=async(c=company,b=branch)=>(await db.query('SELECT public.distrihub_automation_usage($1,$2) result',[c,b])).rows[0].result;
    await db.exec('SET ROLE service_role');
    const event=(address,external)=>db.query("SELECT public.atendimento_test_event($1,$2,'+5511999990000','Quero dois produtos','incoming')",[address,external]);
    await event('pilot','one'); await event('pilot','one'); await event('foreign','one'); await event('pilot-2','one');
    await assert.rejects(db.query('SELECT * FROM atendimento_private.automation_usage_events'),/permission denied/);
    await authenticate(company);
    assert.deepEqual(await chat('pilot_access'),{enabled:true});
    const profile={name:'Sofia',tone:'friendly',greeting:'Olá!',hours:'8h–18h',business_notes:'Retirada',allow_stock:true,allow_quote:true};
    assert.deepEqual(await rpc('distrihub_ai_profile','save',profile),profile);
    const list=await chat('list');
    assert.equal(list.channel,'test');
    assert.equal(list.rows.length,1);
    const conversationId=list.rows[0].id, context={conversationId};
    await chat('assume',context);
    await chat('link',{...context,targetId:buyer,confirmed:true});
    assert.deepEqual((await pick('lookup',{search:'ABC'})).map(p=>p.id),[product]);
    const prepared=await chat('prepare_quote',{...context,targetId:quote});
    assert.equal(prepared.saleId,quote);
    assert.equal((await chat('prepare_quote',{...context,targetId:quote})).operationId,prepared.operationId);
    const message={...context,requestId:id(99),body:'Orçamento de teste: dois produtos'};
    await chat('test_send',message);await chat('test_send',message);
    assert.equal((await chat('history',context)).filter(m=>m.direction==='outgoing').length,1);
    assert.deepEqual(await pick('enqueue',{saleId:quote,conversationId}),{state:'awaiting_payment',revision:0});
    await assert.rejects(pick('start',{saleId:quote,revision:0}),/PICKING_PAYMENT_REQUIRED/);
    let report=await usage();
    assert.equal(report.pilot_messages,2);
    assert.deepEqual(report.branch_usage,[]);assert.deepEqual(report.company_usage,[]);
    assert.equal((await usage(company,sibling)).pilot_messages,1);
    await assert.rejects(usage(other,foreign),/AUTOMATION_USAGE_DENIED/);
    await assert.rejects(db.query('INSERT INTO atendimento_private.automation_usage_events DEFAULT VALUES'),/permission denied/);
    await db.exec('RESET ROLE');
    // The PDV's existing payment transition is represented by a test fixture update;
    // this does not test a payment gateway or reserve/debit stock.
    await db.query("UPDATE partner_sales SET status='concluida',payment_status='pago',payment_method='pix' WHERE id=$1",[quote]);
    await authenticate(company);
    const run=(action,revision,extra={})=>pick(action,{saleId:quote,revision,...extra});
    assert.equal((await run('start',0)).state,'picking');
    await assert.rejects(run('check',1),/PICKING_INCOMPLETE/);
    assert.equal((await run('set_count',1,{productId:product,quantity:2})).items[0].checked,2);
    assert.equal((await run('check',2)).state,'checking');
    assert.equal((await run('ready',3)).state,'ready');
    assert.equal((await run('release',4)).state,'released');
    await chat('resolve',context);
    await db.exec('RESET ROLE');
    assert.equal((await db.query('SELECT stock FROM partner_products WHERE id=$1',[product])).rows[0].stock,20);

    // These records exist ONLY in the ephemeral database: verify future accounting,
    // without calling providers, assigning fake costs in production or granting a writer.
    const insert=(c,b,provider,eventId,basis,currency,cost,age=0)=>db.query(
      "INSERT INTO atendimento_private.automation_usage_events VALUES ($1,$2,$3,$4,now()-($8 * interval '1 day'),$5,$6,$7)",
      [c,b,provider,eventId,basis,currency,cost,age]);
    await insert(company,branch,'openai','local-1','estimated','USD',0.12);
    await insert(company,branch,'openai','local-2','estimated','USD',0.08);
    await insert(company,branch,'openai','local-3','confirmed','USD',0.3);
    await insert(company,sibling,'meta','local-4','confirmed','BRL',0.9);
    await insert(company,branch,'meta','local-5','unknown',null,null);
    await insert(other,foreign,'meta','local-6','confirmed','BRL',999);
    await insert(company,branch,'meta','local-7','confirmed','BRL',100,31);
    await assert.rejects(insert(company,branch,'openai','local-1','estimated','USD',0.12),/duplicate key/);
    await assert.rejects(insert(company,branch,'meta','invalid','confirmed',null,null),/check constraint/);
    await assert.rejects(insert(company,foreign,'meta','cross','confirmed','BRL',1),/foreign key/);
    await authenticate(company);
    report=await usage();
    assert.deepEqual(report.branch_usage,[
      {provider:'meta',cost_basis:'unknown',currency:null,events:1,amount:null},
      {provider:'openai',cost_basis:'confirmed',currency:'USD',events:1,amount:0.3},
      {provider:'openai',cost_basis:'estimated',currency:'USD',events:2,amount:0.2}
    ]);
    assert.equal(report.company_usage.find(r=>r.currency==='BRL').amount,0.9);
    assert.equal((await usage(company,sibling)).branch_usage.length,1);
    await authenticate(other);
    assert.equal((await usage(other,foreign)).company_usage[0].amount,999);
    await authenticate(operatorAuth); await assert.rejects(usage(),/AUTOMATION_USAGE_DENIED/);
    await db.exec('RESET ROLE; SET ROLE anon');await assert.rejects(usage(),/permission denied/);
 } finally {await db.close();}
});
