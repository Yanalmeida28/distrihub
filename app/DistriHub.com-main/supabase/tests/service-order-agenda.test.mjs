import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('the OS agenda isolates branches, preserves recurring visits and creates one OS per visit', async () => {
  const db = new PGlite();
  const [company, actor, otherActor, branch, otherBranch, customer, otherCustomer, technician, otherTechnician, schedule, weekly, monthly, request] =
    Array.from({ length: 13 }, () => randomUUID());
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE anon;
      CREATE SCHEMA auth;
      CREATE SCHEMA partner_operations_private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
        SELECT nullif(current_setting('test.actor', true), '')::uuid
      $$;
      CREATE TABLE partner_branches (id uuid PRIMARY KEY);
      CREATE TABLE partner_customers (id uuid PRIMARY KEY, user_id uuid, branch_id uuid, name text);
      CREATE TABLE partner_salespeople (id uuid PRIMARY KEY, user_id uuid, branch_id uuid, name text, active boolean, can_access_all_branches boolean);
      CREATE TABLE store_settings_v2 (user_id uuid, personalization jsonb);
      CREATE TABLE service_orders (id uuid PRIMARY KEY, payload jsonb);
      CREATE FUNCTION partner_operations_private.authorize_branch(branch_id uuid, feature text) RETURNS uuid LANGUAGE plpgsql AS $$
      BEGIN
        IF feature <> 'os' OR branch_id <> '${branch}' OR auth.uid() IS DISTINCT FROM '${actor}'::uuid THEN
          RAISE EXCEPTION 'Filial não autorizada.';
        END IF;
        RETURN '${company}';
      END $$;
      CREATE FUNCTION public.create_service_order_once(request_id uuid, payload jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
      BEGIN
        IF payload->>'notes' = 'Falha simulada' THEN RAISE EXCEPTION 'Criação recusada'; END IF;
        INSERT INTO public.service_orders VALUES (request_id, payload);
        RETURN request_id;
      END $$;
      INSERT INTO partner_branches VALUES ('${branch}'), ('${otherBranch}');
      INSERT INTO partner_customers VALUES ('${customer}', '${company}', '${branch}', 'Cliente A'),
        ('${otherCustomer}', '${company}', '${otherBranch}', 'Cliente B');
      INSERT INTO partner_salespeople VALUES ('${technician}', '${company}', '${branch}', 'Técnico A', true, false),
        ('${otherTechnician}', '${company}', '${otherBranch}', 'Técnico B', true, false);
      INSERT INTO store_settings_v2 VALUES ('${company}', '{"business_time_zone":"America/Manaus"}');
    `);
    await db.exec(await readFile(new URL('../migrations/20261207202000_service_order_agenda.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../migrations/20261212045317_fix_service_agenda_active_column.sql', import.meta.url), 'utf8'));
    const setActor = id => db.query("SELECT set_config('test.actor', $1, false)", [id]);
    const rpc = async (action, input = {}, branchId = branch) =>
      (await db.query('SELECT service_order_agenda($1, $2, $3) AS value', [branchId, action, JSON.stringify(input)])).rows[0].value;
    await db.exec('SET ROLE authenticated');
    await setActor(actor);
    const agenda = await rpc('list');
    assert.deepEqual(agenda.technicians, [{ id: technician, name: 'Técnico A' }]);
    const today = agenda.today;
    const shift = days => new Date(Date.parse(today + 'T12:00Z') + days * 86400000).toISOString().slice(0, 10);
    const values = {
      schedule_id: schedule, customer_id: customer, technician_id: technician, equipment: 'Split da recepção',
      description: 'Limpeza preventiva', scheduled_at: today + 'T09:30', frequency: 'once',
    };
    await assert.rejects(rpc('create', { ...values, customer_id: otherCustomer }), /Cliente não autorizado/);
    await assert.rejects(rpc('create', { ...values, technician_id: otherTechnician }), /Responsável não disponível/);
    await assert.rejects(rpc('list', { start: today, end: shift(62) }), /até 62 dias/);
    assert.deepEqual(await rpc('create', values), { schedule_id: schedule });
    assert.deepEqual(await rpc('create', values), { schedule_id: schedule });
    await assert.rejects(rpc('create', { ...values, equipment: 'Outro aparelho' }), /outro agendamento/);
    await rpc('create', { ...values, schedule_id: weekly, frequency: 'weekly' });
    const inWeek = (await rpc('list')).visits.filter(visit => visit.schedule_id === weekly);
    assert.deepEqual(inWeek.map(visit => visit.original_day), [0, 7, 14, 21, 28].map(shift));

    const firstJanuary = `${Number(today.slice(0, 4)) + 1}-01-31`;
    const monthEnd = firstJanuary.slice(0, 4) + '-03-31';
    await rpc('create', { ...values, schedule_id: monthly, frequency: 'monthly', scheduled_at: firstJanuary + 'T09:30' });
    const monthVisits = (await rpc('list', { start: firstJanuary, end: monthEnd })).visits.filter(visit => visit.schedule_id === monthly);
    assert.deepEqual(monthVisits.map(visit => visit.original_day), [firstJanuary, new Date(Date.UTC(Number(firstJanuary.slice(0, 4)), 2, 0)).toISOString().slice(0, 10), monthEnd]);

    await rpc('move', { schedule_id: weekly, original_day: shift(7), scheduled_at: shift(2) + 'T11:00' });
    const moved = (await rpc('list', { start: shift(2), end: shift(2) })).visits;
    assert.deepEqual(moved.map(visit => [visit.original_day, visit.scheduled_at]), [[shift(7), shift(2) + 'T11:00:00']]);
    assert.equal((await rpc('list', { start: shift(7), end: shift(7) })).visits.length, 0);
    await rpc('cancel', { schedule_id: weekly, original_day: shift(14) });
    assert.equal((await rpc('list', { start: shift(14), end: shift(14) })).visits[0].cancelled, true);
    assert.equal((await rpc('list', { start: shift(21), end: shift(21) })).visits[0].cancelled, false);
    await rpc('pause', { schedule_id: weekly, paused: true });
    assert.equal((await rpc('list')).visits.some(visit => visit.schedule_id === weekly), false);
    assert.equal((await rpc('list')).paused[0].id, weekly);
    await rpc('pause', { schedule_id: weekly, paused: false });
    assert.equal((await rpc('list')).visits.some(visit => visit.schedule_id === weekly), true);

    await db.exec('RESET ROLE');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM service_orders')).rows[0].count, 0);
    await db.exec('SET ROLE authenticated');
    const createOrder = {
      schedule_id: schedule, original_day: today, request_id: request,
      order_payload: { branch_id: branch, customer_id: customer, notes: 'Vistoria concluída', labor_total: 75, items: [] },
    };
    await assert.rejects(rpc('generate', { ...createOrder, schedule_id: weekly, original_day: shift(7) }), /dia do atendimento/);
    await assert.rejects(rpc('generate', { ...createOrder, order_payload: { ...createOrder.order_payload, customer_id: otherCustomer } }), /cliente e a filial/);
    await assert.rejects(rpc('generate', { ...createOrder, order_payload: { ...createOrder.order_payload, notes: 'Falha simulada' } }), /Criação recusada/);
    assert.equal((await rpc('list')).visits.find(visit => visit.schedule_id === schedule).order_id, null);
    assert.deepEqual(await rpc('generate', createOrder), { order_id: request });
    assert.deepEqual(await rpc('generate', createOrder), { order_id: request });
    await assert.rejects(rpc('generate', { ...createOrder, request_id: randomUUID() }), /Já existe uma OS/);
    await assert.rejects(rpc('move', { schedule_id: schedule, original_day: today, scheduled_at: shift(1) + 'T12:00' }), /não está disponível/);
    assert.equal((await rpc('list')).visits.find(visit => visit.schedule_id === schedule).order_id, request);
    await assert.rejects(rpc('list', {}, otherBranch), /Filial não autorizada/);
    await setActor(otherActor);
    await assert.rejects(rpc('list'), /Filial não autorizada/);
    await db.exec('SET ROLE anon');
    await assert.rejects(rpc('list'), /permission denied/);
    await db.exec('RESET ROLE');
    const orders = (await db.query('SELECT id, payload FROM service_orders')).rows;
    assert.deepEqual(orders, [{ id: request, payload: createOrder.order_payload }]);
  } finally {
    await db.close();
  }
});
