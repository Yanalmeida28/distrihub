import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [company,other,branch,nonpilot,foreign,product,service,foreignProduct,siblingProduct,buyer,sale,normal,billed,conversation,wrongBuyer,operator,operatorAuth] = Array.from({length:17},(_,i)=>id(i+1));

test('pilot picking isolates branches, enforces payment, exact counts, audit, and dispatch without touching stock', async()=>{
 const db=new PGlite();
 try {
  await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth; CREATE SCHEMA atendimento_private; CREATE SCHEMA partner_subscription_private;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
  CREATE TABLE public.partner_branches(id uuid PRIMARY KEY,user_id uuid,is_active boolean);
  CREATE TABLE public.partner_sales(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,customer_id uuid,sale_number bigint,customer_name text,items jsonb,status text,payment_status text,payment_method text,delivery_type text,delivery_status text);
  CREATE TABLE public.partner_products(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,name text,sku text,barcode text,stock integer,control_stock boolean,is_service boolean,sale_price numeric,wholesale_price numeric,premium_price numeric);
  CREATE TABLE atendimento_private.channels(company_id uuid,branch_id uuid,provider text);
  CREATE TABLE atendimento_private.conversations(id uuid PRIMARY KEY,company_id uuid,branch_id uuid,state text,assignee uuid,assigned_owner boolean,customer_id uuid);
  CREATE FUNCTION partner_subscription_private.state(uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT ''{"can_access":true,"features":["pedidos","atendimento"]}''::jsonb';
  CREATE FUNCTION partner_subscription_private.require_collaborator_module(text) RETURNS void LANGUAGE plpgsql AS 'BEGIN END';
  CREATE FUNCTION partner_subscription_private.require_operator_module(feature text, staff uuid) RETURNS void LANGUAGE plpgsql AS 'BEGIN END';
  CREATE FUNCTION public.resolve_partner_pdv_operator(staff uuid,credential text,branch uuid) RETURNS TABLE(company_id uuid,salesperson_id uuid,role text,branch_id uuid) LANGUAGE sql AS $$
    SELECT auth.uid(),NULL::uuid,'administrador'::text,branch WHERE auth.uid() IN ('${company}','${other}') AND staff IS NULL
    UNION ALL SELECT '${company}'::uuid,'${operator}'::uuid,'logistica'::text,'${branch}'::uuid WHERE auth.uid()='${operatorAuth}' AND staff IS NULL
  $$;
  INSERT INTO public.partner_branches VALUES ('${branch}','${company}',true),('${nonpilot}','${company}',true),('${foreign}','${other}',true);
  INSERT INTO atendimento_private.channels VALUES ('${company}','${branch}','test'),('${other}','${foreign}','test');
  INSERT INTO atendimento_private.conversations VALUES ('${conversation}','${company}','${branch}','active',NULL,true,'${buyer}');
  INSERT INTO public.partner_products VALUES
   ('${product}','${company}','${branch}','Teste físico','ABC','123',20,true,false,10,8,9),
   ('${service}','${company}','${branch}','Teste serviço','SERV',NULL,0,false,true,10,8,9),
   ('${foreignProduct}','${other}','${foreign}','Teste estrangeiro','ABCD',NULL,20,true,false,10,8,9),
   ('${siblingProduct}','${company}','${nonpilot}','Teste outra filial','ABC-2',NULL,20,true,false,10,8,9);
  INSERT INTO public.partner_sales VALUES
    ('${sale}','${company}','${branch}','${buyer}',1,'Teste','[{"product_id":"${product}","quantity":2},{"product_id":"${product}","quantity":1},{"product_id":"${service}","quantity":1}]','pre_venda','pendente',NULL,'entrega','pendente'),
    ('${normal}','${company}','${branch}','${wrongBuyer}',2,'Teste','[{"product_id":"${product}","quantity":1}]','concluida','pago','pix','entrega','pendente'),
    ('${billed}','${company}','${branch}','${buyer}',3,'Teste','[{"product_id":"${product}","quantity":1}]','concluida','pendente','faturado','retirada','pendente');
  `);
  await db.exec(await readFile(new URL('../migrations/20261216164233_atendimento_fulfillment.sql',import.meta.url),'utf8'));
  const auth=async(user=company)=>{await db.exec('RESET ROLE; SET ROLE authenticated'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);};
  const call=async(action,input={},scope={})=>(await db.query('SELECT public.pilot_order_workspace($1,$2,$3,$4,$5,$6::jsonb) result',[scope.company??company,scope.branch??branch,scope.operator??null,null,action,JSON.stringify(input)])).rows[0].result;
  await auth();
  assert.deepEqual((await call('lookup',{search:'abc'})).map(p=>p.id),[product]);
  assert.deepEqual(await call('lookup',{search:'a'}),[]);
  await assert.rejects(call('lookup',{search:'abc'},{branch:nonpilot}),/PICKING_DENIED/);
  await assert.rejects(call('list',{}, {company:other,branch:foreign}),/PICKING_DENIED/);
  await assert.rejects(db.exec('SELECT * FROM picking_private.jobs'),/permission denied/);
  await assert.rejects(call('enqueue',{saleId:normal,conversationId:conversation}),/PICKING_CONVERSATION_DENIED/);
  assert.equal((await call('enqueue',{saleId:sale,conversationId:conversation})).state,'awaiting_payment');
  assert.equal((await call('enqueue',{saleId:sale})).revision,0);
  await assert.rejects(call('start',{saleId:sale,revision:0}),/PICKING_PAYMENT_REQUIRED/);
  assert.equal((await call('list',{filter:'awaiting_payment'})).length,1);
  await db.exec('RESET ROLE');
  await assert.rejects(db.query("UPDATE public.partner_sales SET delivery_status='em_rota' WHERE id=$1",[sale]),/aguardando liberação/);
  await db.query("UPDATE public.partner_sales SET delivery_status='em_rota' WHERE id=$1",[normal]);
  await db.query("UPDATE public.partner_sales SET status='concluida',payment_status='pago',payment_method='pix' WHERE id=$1",[sale]);
  await auth(operatorAuth);
  await assert.rejects(call('list'),/PICKING_DENIED/);
  assert.equal((await call('list',{}, {operator}))[0].state,'waiting');
  await assert.rejects(call('enqueue',{saleId:billed},{operator}),/PICKING_DENIED/);
  const run=(action,revision,input={})=>call(action,{saleId:sale,revision,...input},{operator});
  const started=await run('start',0);
  assert.equal(started.items.length,1); assert.equal(started.items[0].quantity,3);
  await assert.rejects(run('set_count',0,{productId:product,quantity:3}),/PICKING_STALE/);
  await assert.rejects(run('set_count',1,{productId:product,quantity:4}),/PICKING_INVALID_QUANTITY/);
  await assert.rejects(run('check',1),/PICKING_INCOMPLETE/);
  assert.equal((await run('set_count',1,{productId:product,quantity:3})).items[0].checked,3);
  assert.equal((await run('check',2)).state,'checking');
  assert.equal((await run('reopen',3)).state,'picking');
  assert.equal((await run('check',4)).state,'checking');
  assert.equal((await run('ready',5)).state,'ready');
  assert.equal((await run('release',6)).state,'released');
  await assert.rejects(run('release',7),/PICKING_INVALID_TRANSITION/);
  await db.exec('RESET ROLE');
  await db.query("UPDATE public.partner_sales SET delivery_status='em_rota' WHERE id=$1",[sale]);
  assert.equal((await db.query('SELECT stock FROM public.partner_products WHERE id=$1',[product])).rows[0].stock,20);
  assert.equal(Number((await db.query('SELECT count(*) FROM picking_private.events WHERE sale_id=$1',[sale])).rows[0].count),8);
  await auth();
  assert.equal((await call('enqueue',{saleId:billed})).state,'waiting');
  assert.equal((await call('start',{saleId:billed,revision:0})).state,'picking');
  await db.exec('RESET ROLE');
  await db.query("UPDATE public.partner_sales SET status='cancelada' WHERE id=$1",[billed]);
  await auth();
  assert.equal((await call('list',{filter:'cancelled'}))[0].sale_id,billed);
  await assert.rejects(call('ready',{saleId:billed,revision:1}),/PICKING_PAYMENT_REQUIRED/);
  await db.exec('RESET ROLE; SET ROLE anon');
  await assert.rejects(call('list'),/permission denied/);
 } finally {await db.close();}
});
