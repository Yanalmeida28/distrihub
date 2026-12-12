import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { checkoutCreditDatabase } from './fixtures/checkout_credit_database.mjs';

test('open PDV orders reserve available stock and finalization or deletion settles it exactly once', async () => {
  const db = await checkoutCreditDatabase();
  try {
    const [company, branch, product, untracked] = Array.from({ length: 4 }, () => randomUUID());
    await db.query('INSERT INTO auth.users(id) VALUES($1)', [company]);
    await db.query("INSERT INTO partner_profiles(id,account_name,business_name) VALUES($1,'Dono','Loja')", [company]);
    await db.query("INSERT INTO partner_branches(id,user_id,name) VALUES($1,$2,'Balcão')", [branch, company]);
    await db.query("INSERT INTO partner_products(id,user_id,branch_id,name,stock,is_service) VALUES($1,$3,$4,'Produto',2,false),($2,$3,$4,'Preparado',0,false)", [product, untracked, company, branch]);
    await db.exec(`
      CREATE FUNCTION partner_rma_private.guard_return() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.product_id IS NULL THEN RAISE EXCEPTION 'Reintegração exige produto'; END IF;
        RETURN NEW;
      END $$;
    `);
    await db.exec(await readFile(new URL('../migrations/20261124053715_product_stock_control.sql', import.meta.url), 'utf8'));
    await db.query('UPDATE partner_products SET control_stock=false WHERE id=$1', [untracked]);
    await db.query("SELECT set_config('test.auth_uid',$1,false)", [company]);
    await db.query("SELECT mutate_partner_cash_register('abrir',$1,NULL,NULL,NULL,0,NULL,'',NULL,NULL,$2)", [branch, randomUUID()]);
    const save = (id, quantity, status = 'pre_venda', productId = product) => db.query(
      "SELECT execute_partner_sale_mutation(NULL,NULL,$1,NULL,'Cliente',$2::jsonb,$3,NULL,NULL,$4,$5,$6,'pdv','varejo','balcao',NULL)",
      [id, JSON.stringify([{ product_id: productId, name: 'Produto', quantity, unit_price: 10 }]), quantity * 10,
        status === 'concluida' ? 'dinheiro' : null, branch, status],
    );
    const stock = async () => (await db.query('SELECT stock FROM partner_products WHERE id=$1', [product])).rows[0].stock;
    const legacy = randomUUID();
    await save(legacy, 3);
    assert.equal(await stock(), 2);

    await db.exec(await readFile(new URL('../migrations/20261212133307_reserve_open_pdv_stock.sql', import.meta.url), 'utf8'));
    assert.equal(await stock(), 0);
    await assert.rejects(save(legacy, 3, 'concluida'), /Estoque insuficiente/i);
    assert.equal(await stock(), 0);
    assert.equal((await db.query('SELECT status FROM partner_sales WHERE id=$1', [legacy])).rows[0].status, 'pre_venda');
    await db.query('SELECT execute_partner_sale_delete(NULL,NULL,$1)', [legacy]);
    assert.equal(await stock(), 2);

    const order = randomUUID();
    await save(order, 2);
    await save(order, 2);
    assert.equal(await stock(), 0);
    await assert.rejects(save(randomUUID(), 1), /Estoque insuficiente/i);
    await assert.rejects(save(randomUUID(), 1, 'concluida'), /Estoque insuficiente/i);

    await save(order, 1);
    assert.equal(await stock(), 1);
    await assert.rejects(save(order, 3), /Estoque insuficiente/i);
    assert.equal(await stock(), 1);
    await save(randomUUID(), 1, 'pre_venda', untracked);
    assert.equal((await db.query('SELECT count(*)::int n FROM stock_movements')).rows[0].n, 0);

    await save(order, 1, 'concluida');
    await save(order, 1, 'concluida');
    assert.equal(await stock(), 1);
    assert.equal((await db.query('SELECT count(*)::int n FROM stock_movements WHERE product_id=$1', [product])).rows[0].n, 1);
    assert.equal((await db.query("SELECT count(*)::int n FROM partner_cash_movements WHERE sale_id=$1 AND kind='venda'", [order])).rows[0].n, 1);
    await db.query('SELECT cancel_partner_history_sale($1,$2)', [order, branch]);
    assert.equal(await stock(), 2);
    assert.equal((await db.query('SELECT count(*)::int n FROM partner_stock_reservation_private.reservations')).rows[0].n, 0);
    assert.equal((await db.query("SELECT has_schema_privilege('authenticated', 'partner_stock_reservation_private', 'USAGE') AS allowed")).rows[0].allowed, false);
  } finally {
    await db.close();
  }
});
