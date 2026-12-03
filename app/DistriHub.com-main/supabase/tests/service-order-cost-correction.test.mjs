import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('only the owner or authorized administrator can record missing avulsa costs on a completed OS', async () => {
  const db = new PGlite();
  const [owner, admin, manager, technician, branch, otherBranch, order, otherOrder, part, secondPart, stockPart, otherPart] =
    Array.from({ length: 12 }, () => randomUUID());
  try {
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon;
      CREATE SCHEMA auth; CREATE SCHEMA partner_operations_private; CREATE SCHEMA partner_owner_private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('test.actor',true),'')::uuid$$;
      CREATE TABLE service_orders(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,status text,total numeric);
      CREATE TABLE service_order_items(id uuid PRIMARY KEY,service_order_id uuid,user_id uuid,branch_id uuid,
        product_id uuid,product_name text,stock_consumed boolean,manual_cost_recorded boolean,unit_cost numeric,unit_price numeric);
      CREATE TABLE partner_salespeople(id uuid,user_id uuid,name text);
      CREATE TABLE partner_audit_logs(id text,user_id uuid,actor_name text,actor_role text,action text,entity_type text,entity_id text,details text);
      CREATE FUNCTION partner_operations_private.authorize_branch(uuid,text) RETURNS uuid LANGUAGE plpgsql AS $$
      BEGIN
        IF $2 <> 'os' OR ($1 <> '${branch}' AND auth.uid() <> '${owner}') THEN RAISE EXCEPTION 'Filial não autorizada'; END IF;
        RETURN '${owner}';
      END $$;
      CREATE FUNCTION partner_owner_private.verify(text) RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        IF $1 = 'senha-proprietario' AND auth.uid() = '${owner}' THEN RETURN true; END IF;
        PERFORM set_config('test.failed_password','yes', false);
        RETURN false;
      END $$;
      CREATE FUNCTION resolve_partner_operator(uuid,text,uuid)
        RETURNS TABLE(company_id uuid,salesperson_id uuid,role text,branch_id uuid) LANGUAGE sql AS $$
        SELECT '${owner}'::uuid, $1, CASE WHEN $1 = '${admin}' THEN 'administrador' WHEN $1 = '${manager}' THEN 'gerente' ELSE 'tecnico' END, $3
        WHERE $3 = '${branch}' AND $2 = 'credencial' AND auth.uid() IN ($1, '${owner}'::uuid);
      $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT SELECT ON service_order_items TO authenticated;
      INSERT INTO service_orders VALUES
        ('${order}','${owner}','${branch}','finalizada',220),('${otherOrder}','${owner}','${otherBranch}','entregue',150);
      INSERT INTO partner_salespeople VALUES ('${admin}', '${owner}', 'Admin da filial');
      INSERT INTO service_order_items VALUES
        ('${part}','${order}','${owner}','${branch}',NULL,'Tela',false,false,0,200),
        ('${secondPart}','${order}','${owner}','${branch}',NULL,'Dock',false,false,0,20),
        ('${stockPart}','${order}','${owner}','${branch}',gen_random_uuid(),'Bateria',true,false,35,90),
        ('${otherPart}','${otherOrder}','${owner}','${otherBranch}',NULL,'Conector',false,false,0,150);
    `);
    await db.exec(await readFile(new URL('../migrations/20261203024500_record_missing_service_order_part_cost.sql', import.meta.url), 'utf8'));
    const actor = id => db.query("SELECT set_config('test.actor',$1,false)", [id]);
    const save = async ({ amount = 70, operator = null, credential = null, password = null, orderId = order, item = part } = {}) => {
      const result = await db.query('SELECT record_missing_service_order_part_cost($1,$2,$3,$4,$5,$6) AS result',
        [orderId, item, amount, operator, credential, password]);
      return result.rows[0].result;
    };
    await db.exec('SET ROLE authenticated');
    await actor(technician);
    await assert.rejects(save({ operator: technician, credential: 'credencial' }), /Somente proprietário e administrador/);
    await assert.rejects(save(), /Somente proprietário e administrador/);
    await actor(owner);
    await assert.rejects(save({ operator: manager, credential: 'credencial' }), /Somente proprietário e administrador/);
    assert.equal((await save()).saved, false);
    assert.equal((await db.query("SELECT current_setting('test.failed_password') AS failed")).rows[0].failed, 'yes');
    await assert.rejects(save({ password: 'senha-proprietario', amount: -1 }), /custo unitário válido/);
    await assert.rejects(save({ password: 'senha-proprietario', amount: 10.555 }), /custo unitário válido/);
    await assert.rejects(save({ password: 'senha-proprietario', item: stockPart }), /peça avulsa/);
    await assert.rejects(save({ password: 'senha-proprietario', item: otherPart }), /peça avulsa/);
    assert.deepEqual(await save({ password: 'senha-proprietario', amount: 0 }), { saved: true, item_id: part, unit_cost: 0 });
    assert.equal((await save({ password: 'senha-proprietario', amount: 0 })).saved, true);
    await assert.rejects(save({ password: 'senha-proprietario', amount: 10 }), /já foi registrado/);
    await actor(admin);
    await assert.rejects(save({ operator: admin, credential: 'credencial', orderId: otherOrder, item: otherPart }), /Filial não autorizada/);
    await assert.rejects(save({ operator: admin, credential: 'expirada', item: secondPart }), /Somente proprietário e administrador/);
    assert.equal((await save({ operator: admin, credential: 'credencial', amount: 12.9, item: secondPart })).saved, true);
    await assert.rejects(db.query('UPDATE service_order_items SET unit_cost=1'), /permission denied/);

    await db.exec('RESET ROLE');
    const { rows: items } = await db.query('SELECT unit_cost, unit_price, manual_cost_recorded, stock_consumed FROM service_order_items WHERE id IN ($1,$2) ORDER BY unit_price DESC', [part, secondPart]);
    assert.deepEqual(items.map(row => [Number(row.unit_cost), Number(row.unit_price), row.manual_cost_recorded, row.stock_consumed]), [[0, 200, true, false], [12.9, 20, true, false]]);
    const { rows: orders } = await db.query('SELECT status,total FROM service_orders WHERE id=$1', [order]);
    assert.deepEqual(orders, [{ status: 'finalizada', total: '220' }]);
    const { rows: audit } = await db.query('SELECT actor_name FROM partner_audit_logs ORDER BY actor_name');
    assert.deepEqual(audit, [{ actor_name: 'Admin da filial' }, { actor_name: 'Proprietário' }]);
    await db.query("UPDATE service_orders SET status='cancelada' WHERE id=$1", [order]);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(save({ operator: admin, credential: 'credencial', item: secondPart }), /cancelada/);
    await db.exec('SET ROLE anon');
    await assert.rejects(save(), /permission denied/);
  } finally {
    await db.close();
  }
});
