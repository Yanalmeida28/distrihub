import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

const require = createRequire(import.meta.url);
const read = name => readFile(new URL(name, import.meta.url), 'utf8');
const compile = text => ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText;
const saas = {};
const catalog = {};
vm.runInNewContext(compile(await read('../../src/lib/planCatalog.ts')), { exports: catalog });
vm.runInNewContext(compile(await read('../../src/lib/saas.ts')), { exports: saas, Date, require: () => ({}) });
const helpers = {};
vm.runInNewContext(compile(await read('../../src/lib/saasAdminControls.ts')), { exports: helpers, Date, require: () => saas });
const overview = {};
vm.runInNewContext(compile(await read('../../src/lib/adminOverview.ts')), { exports: overview, Date, require: () => ({}) });
const responsive = {};
vm.runInNewContext(compile(await read('../../src/components/AdminResponsiveTable.tsx')), { exports: responsive, require });
const source = compile(await read('../../src/components/AdminSaasModule.tsx'));
let renderer;
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()); renderer = null; });
const company = (changes = {}) => ({
  company_id: 'owner', company_name: 'Empresa A', plan_id: 'basico', effective_plan: 'basico', status: 'active',
  billing_mode: 'paid', full_access: false, can_access: true, auto_renew: false, monthly_amount: 49.90,
  paid_until: '2030-01-01T00:00:00Z', admin_access_until: null, trial_ends_at: '2020-01-01T00:00:00Z', features: ['pdv'], ...changes,
});
async function harness({ subscriptions = [company()], mutation, initialCompanyId, branchRequests = [], invoices = [], view = 'subscriptions', initialAccessFilter, initialInvoiceFilter } = {}) {
  const calls = []; const destinations = []; let changed = 0;
  const client = { rpc: async (name, args) => {
    if (name === 'get_saas_admin_overview') return { data: { subscriptions, invoices, jobs: [], branch_requests: branchRequests } };
    calls.push({ name, args });
    return mutation ? mutation(name, args) : { data: { can_access: args.p_status !== 'suspended' } };
  } };
  const exports = {};
  vm.runInNewContext(source, { exports, Date, Error, require: name => {
    if (name === '../lib/supabase') return { supabase: client };
    if (name === '../lib/saas') return saas;
    if (name === '../lib/planCatalog') return catalog;
    if (name === './partner/DeviceSessions') return { DeviceSessions: () => null };
    if (name === '../lib/saasAdminControls') return helpers;
    if (name === '../lib/adminOverview') return overview;
    if (name === './AdminResponsiveTable') return responsive;
    if (name === './AdminActivityModule') return { AdminPendingSummary: ({ onSupport, onPlans }) => React.createElement(React.Fragment, null,
      React.createElement('button', { onClick: onSupport }, 'Conversas aguardando'),
      React.createElement('button', { onClick: onPlans }, 'Planos pendentes')) };
    if (name === './AdminManagementCharts') return { AdminManagementCharts: () => null };
    if (name === '../utils') return { money: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }) };
    return require(name);
  } });
  await act(async () => { renderer = TestRenderer.create(React.createElement(exports.AdminSaasModule, {
    view, initialCompanyId, initialAccessFilter, initialInvoiceFilter, onChanged: () => changed++,
    onNavigate: destination => destinations.push({ ...destination }),
  })); });
  return { calls, destinations, get changed() { return changed; } };
}
const button = label => renderer.root.findAllByType('button').find(node => node.children.join('') === label);
const field = (label, type) => renderer.root.findAllByType('label').find(node => node.children[0] === label).findByType(type);
const reason = async () => act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'Decisão do administrador' } }));
const submit = async () => act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }));

test('Super Admin suspende uma empresa pela tela e envia empresa e motivo à RPC autorizada', async () => {
  const h = await harness();
  await act(async () => button('Suspender acesso').props.onClick());
  assert.equal(field('Situação do acesso', 'select').props.value, 'suspended');
  await reason(); await submit();
  assert.equal(h.calls[0].name, 'admin_save_saas_configuration');
  assert.equal(h.calls[0].args.p_company_id, 'owner'); assert.equal(h.calls[0].args.p_status, 'suspended');
  assert.equal(h.calls[0].args.p_reason, 'Decisão do administrador'); assert.equal(h.changed, 1);
  assert.match(JSON.stringify(renderer.toJSON()), /Acesso ao aplicativo bloqueado/);
});
test('isenção e acesso completo são escolhas independentes do administrador', async () => {
  const h = await harness();
  await act(async () => button('Isentar cobrança').props.onClick());
  assert.equal(field('Cobrança da empresa', 'select').props.value, 'exempt');
  const checkbox = renderer.root.findByProps({ type: 'checkbox' });
  assert.equal(checkbox.props.checked, false);
  await act(async () => checkbox.props.onChange({ target: { checked: true } }));
  await reason(); await submit();
  assert.equal(h.calls[0].args.p_billing_mode, 'exempt'); assert.equal(h.calls[0].args.p_full_access, true);
  const suspended = helpers.saasAdminDraft(company({ status: 'suspended', can_access: false }), 'exempt');
  assert.equal(suspended.status, 'suspended');
});
test('ativação de conta vencida prepara prazo visível e não inventa pagamento recebido', async () => {
  const h = await harness({ subscriptions: [company({ status: 'expired', can_access: false, paid_until: null })] });
  await act(async () => button('Ativar acesso').props.onClick());
  assert.ok(field('Liberar acesso até', 'input').props.value);
  await reason(); await submit();
  assert.equal(h.calls[0].args.p_status, 'active'); assert.equal(h.calls[0].args.p_billing_mode, 'paid');
  assert.ok(Date.parse(h.calls[0].args.p_admin_access_until) > Date.now());
  assert.equal('p_paid_until' in h.calls[0].args, false);
});
test('rejeição do servidor preserva o formulário e mostra o motivo sem anunciar sucesso', async () => {
  const h = await harness({ mutation: async () => ({ error: { message: 'Apenas o Super Admin pode alterar assinaturas.' } }) });
  await act(async () => button('Suspender acesso').props.onClick()); await reason(); await submit();
  assert.equal(h.changed, 0); assert.equal(renderer.root.findAllByType('form').length, 1);
  assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /Super Admin/);
});
test('atalho para a empresa abre o formulário uma vez e a atualização não o reabre após salvar', async () => {
  await harness({ initialCompanyId: 'owner' });
  assert.equal(renderer.root.findAllByType('form').length, 1);
  await reason(); await submit();
  assert.equal(renderer.root.findAllByType('form').length, 0);
});
test('busca e filtros localizam empresas isentas ou bloqueadas sem alterar o banco', async () => {
  const h = await harness({ subscriptions: [company(), company({ company_id: 'other', company_name: 'Empresa B', billing_mode: 'exempt', can_access: false, status: 'suspended' })] });
  await act(async () => field('Mostrar', 'select').props.onChange({ target: { value: 'blocked' } }));
  const rows = renderer.root.findByType('tbody').findAllByType('tr');
  assert.equal(rows.length, 1); assert.equal(rows[0].findAllByType('td')[0].children[0], 'Empresa B');
  assert.equal(h.calls.length, 0);
});
test('duas confirmações simultâneas enviam somente uma alteração administrativa', async () => {
  let release;
  const h = await harness({ mutation: () => new Promise(resolve => { release = resolve; }) });
  await act(async () => button('Suspender acesso').props.onClick()); await reason();
  const form = renderer.root.findByType('form'); let first;
  await act(async () => {
    first = form.props.onSubmit({ preventDefault() {} });
    await form.props.onSubmit({ preventDefault() {} });
  });
  assert.equal(h.calls.length, 1);
  await act(async () => { release({ data: { can_access: false } }); await first; });
});

test('salvar sem motivo explica o campo obrigatório e não envia alteração ao banco', async () => {
  const h = await harness();
  await act(async () => button('Gerenciar').props.onClick());
  assert.equal(button('Salvar alterações').props.disabled, false);
  await submit();
  assert.equal(h.calls.length, 0);
  assert.equal(renderer.root.findAllByType('form').length, 1);
  assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /motivo.*5 a 500/);
});

test('plano e acesso salvos voltam do servidor ao atualizar e reabrir o editor', async () => {
  const subscriptions = [company()];
  const h = await harness({ subscriptions, mutation: async (_name, args) => {
    subscriptions[0] = { ...subscriptions[0], plan_id: args.p_plan_id, effective_plan: args.p_plan_id,
      billing_mode: args.p_billing_mode, full_access: args.p_full_access, status: args.p_status,
      admin_access_until: args.p_admin_access_until, can_access: false };
    return { data: subscriptions[0] };
  } });
  await act(async () => button('Gerenciar').props.onClick());
  await act(async () => field('Plano', 'select').props.onChange({ target: { value: 'profissional' } }));
  await act(async () => field('Situação do acesso', 'select').props.onChange({ target: { value: 'suspended' } }));
  await reason(); await submit();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].args.p_plan_id, 'profissional');
  assert.equal(h.changed, 1);
  await act(async () => button('Atualizar').props.onClick());
  await act(async () => button('Gerenciar').props.onClick());
  assert.equal(field('Plano', 'select').props.value, 'profissional');
  assert.equal(field('Situação do acesso', 'select').props.value, 'suspended');
  await act(async () => renderer.unmount()); renderer = null;
  await harness({ subscriptions, initialCompanyId: 'owner' });
  assert.equal(field('Plano', 'select').props.value, 'profissional');
  assert.equal(field('Situação do acesso', 'select').props.value, 'suspended');
});

test('resposta sem confirmação preserva o rascunho e não anuncia salvamento', async () => {
  const h = await harness({ mutation: async () => ({ data: null, error: null }) });
  await act(async () => button('Gerenciar').props.onClick()); await reason(); await submit();
  assert.equal(h.changed, 0);
  assert.equal(renderer.root.findAllByType('form').length, 1);
  assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /não confirmou/);
});

test('editor envia adicionais e cortesias separadamente sem registrar pagamento', async () => {
  const h = await harness({ subscriptions: [company({ plan_id: 'enterprise', effective_plan: 'enterprise' })] });
  await act(async () => button('Gerenciar').props.onClick());
  await act(async () => field('Filiais adicionais pagas (Enterprise)', 'input').props.onChange({ target: { value: '2', valueAsNumber: 2 } }));
  await act(async () => field('Filiais de cortesia', 'input').props.onChange({ target: { value: '1', valueAsNumber: 1 } }));
  assert.match(JSON.stringify(renderer.toJSON()), /329,70/);
  await reason(); await submit();
  assert.equal(h.calls[0].args.p_extra_branches, 2); assert.equal(h.calls[0].args.p_courtesy_branches, 1);
  assert.equal('p_paid_until' in h.calls[0].args, false);
});
test('revisão de solicitação vincula decisão ao pedido e à quantidade mostrada', async () => {
  const h = await harness({ subscriptions: [company({ plan_id: 'enterprise', effective_plan: 'enterprise' })],
    branchRequests: [{ id: 'request-1', company_id: 'owner', extra_branches: 2, status: 'pending' }] });
  await act(async () => button('Revisar solicitação').props.onClick());
  assert.equal(field('Filiais adicionais pagas (Enterprise)', 'input').props.value, 2);
  assert.ok(button('Aprovar solicitação e preparar cobrança'));
  await reason(); await submit();
  assert.equal(h.calls[0].args.p_request_id, 'request-1'); assert.equal(h.calls[0].args.p_extra_branches, 2);
});

test('os cartões da Visão geral direcionam para as pendências correspondentes', async () => {
  const h = await harness({ view: 'overview' });
  for (const card of renderer.root.findAllByProps({ className: 'admin-financial-kpi admin-overview-shortcut' })) {
    await act(async () => card.props.onClick());
  }
  await act(async () => button('Conversas aguardando').props.onClick());
  await act(async () => button('Planos pendentes').props.onClick());
  assert.deepEqual(h.destinations, [
    { tab: 'assinaturas', filter: 'expiring' },
    { tab: 'faturas', filter: 'pending' },
    { tab: 'suporte', filter: 'pending' },
    { tab: 'planos' },
  ]);
  assert.equal(h.calls.length, 0);
});

test('a lista de acessos aplica o filtro de vencimento desde a abertura', async () => {
  const dueTomorrow = new Date(Date.now() + 86400000).toISOString();
  await harness({ initialAccessFilter: 'expiring', subscriptions: [
    company(), company({ company_id: 'other', company_name: 'Empresa B', paid_until: dueTomorrow }),
  ] });
  assert.equal(field('Mostrar', 'select').props.value, 'expiring');
  const rows = renderer.root.findByType('tbody').findAllByType('tr');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].findAllByType('td')[0].children[0], 'Empresa B');
});

test('a lista de faturas abre somente com cobranças pendentes e permite limpar o filtro', async () => {
  await harness({ view: 'invoices', initialInvoiceFilter: 'pending', invoices: [
    { id: 'pending-invoice', company_name: 'Empresa B', status: 'pending', amount: 50 },
    { id: 'paid-invoice', company_name: 'Empresa A', status: 'paid', amount: 50 },
  ] });
  const status = field('Status', 'select');
  assert.equal(status.props.value, 'pending');
  const rows = () => renderer.root.findByType('tbody').findAllByType('tr');
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].findAllByType('td')[0].children[0], 'Empresa B');
  await act(async () => status.props.onChange({ target: { value: 'all' } }));
  assert.equal(rows().length, 2);
});
