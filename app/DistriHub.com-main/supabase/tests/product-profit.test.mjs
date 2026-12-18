import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

const require = createRequire(import.meta.url);
const exports = {};
const metricsModule = {};
const metricsSource = await readFile(new URL('../../src/lib/productProfit.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(metricsSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { exports: metricsModule });
const source = await readFile(new URL('../../src/components/partner/ProductProfitPreview.tsx', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText, {
  exports, require: name => name === '../../lib/productProfit' ? metricsModule : name === '../../utils' ? { money: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }) } : require(name),
});
const metrics = metricsModule.productProfitMetrics;

test('markup e margem usam bases diferentes: custo 100 e venda 150', () => {
  const result = metrics('100', '150');
  assert.equal(result.grossProfit, 50);
  assert.equal(result.markup, 50);
  assert.ok(Math.abs(result.grossMargin - 33.33333333333333) < 1e-10);
});
test('venda abaixo do custo informa prejuízo e preço igual ao custo informa zero', () => {
  const loss = metrics('100', '80');
  assert.equal(loss.grossProfit, -20); assert.equal(loss.markup, -20); assert.equal(loss.grossMargin, -25);
  const zero = metrics('100', '100');
  assert.equal(zero.grossProfit, 0); assert.equal(zero.markup, 0); assert.equal(zero.grossMargin, 0);
});
test('centavos não acumulam erro; custo zerado ou arredondado a zero não gera margem fictícia', () => {
  assert.equal(metrics('0.10', '0.30').grossProfit, 0.2);
  assert.equal(metrics('0', '50'), null);
  assert.equal(metrics('0.00', '50'), null);
  assert.equal(metrics('0.004', '50'), null);
});
test('campos vazios ou inválidos e preço de atacado não definido não geram lucro fictício', () => {
  for (const [cost, price] of [['', '150'], ['100', ''], ['abc', '150'], ['100', '0'], ['-10', '150'], ['100', '-5'], ['Infinity', '150']]) {
    assert.equal(metrics(cost, price), null);
  }
});
test('varejo, atacado e Premium mostram valores próprios e acompanham alterações do custo', async () => {
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(exports.ProductProfitPreview, { cost: '100', retail: '150', wholesale: '120', premium: '140' })); });
  try {
    const rows = label => renderer.root.findByProps({ 'aria-label': `Rentabilidade no ${label}` }).findAllByType('dd').map(node => node.children.join(''));
    assert.deepEqual(rows('varejo').slice(0, 2), ['50,00%', '33,33%']);
    assert.deepEqual(rows('atacado').slice(0, 2), ['20,00%', '16,67%']);
    assert.deepEqual(rows('premium').slice(0, 2), ['40,00%', '28,57%']);
    assert.equal(rows('premium')[2], new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(40));
    await act(async () => renderer.update(React.createElement(exports.ProductProfitPreview, { cost: '130', retail: '150', wholesale: '120', premium: '140' })));
    assert.match(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no atacado' }).props.className, /is-loss/);
    assert.equal(rows('varejo')[0], '15,38%');
    assert.ok(JSON.stringify(renderer.toJSON()).includes('antes de taxas, impostos, comissões e despesas'));
  } finally { await act(async () => renderer.unmount()); }
});

test('custo ausente ou zero oculta indicadores, Premium vazio não ocupa espaço e empate permanece neutro', async () => {
  let renderer;
  const renderPreview = (cost, premium) => React.createElement(exports.ProductProfitPreview, { cost, retail: '100', wholesale: '', premium });
  await act(async () => { renderer = TestRenderer.create(renderPreview('0', '130')); });
  try {
    const cards = () => renderer.root.findAllByProps({ role: 'group' });
    assert.equal(cards().length, 0);
    assert.match(JSON.stringify(renderer.toJSON()), /Informe um custo válido maior que zero/);
    for (const value of ['', '-10', 'abc']) {
      await act(async () => renderer.update(renderPreview(value, '130')));
      assert.equal(cards().length, 0);
    }
    await act(async () => renderer.update(renderPreview('100', '')));
    assert.equal(cards().length, 2);
    const retail = renderer.root.findByProps({ 'aria-label': 'Rentabilidade no varejo' });
    assert.equal(retail.props.className, 'product-profit-card');
    assert.equal(retail.findAllByType('dd')[0].children[0], '0,00%');
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no atacado' }).findAllByType('dd')[0].children[0], '—');
    await act(async () => renderer.update(renderPreview('100', '0')));
    assert.equal(cards().length, 2);
    await act(async () => renderer.update(renderPreview('100', '80')));
    assert.equal(cards().length, 3);
    assert.match(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no premium' }).props.className, /is-loss/);
    await act(async () => renderer.update(renderPreview('100', '')));
    assert.equal(cards().length, 2);
  } finally { await act(async () => renderer.unmount()); }
});

async function loadCadastros() {
  const cadastros = {};
  const source = await readFile(new URL('../../src/components/partner/CadastrosModule.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source + '\nexports.EditProduct = ProductEditModal; exports.Products = ProductsSubTab;', { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText, {
    exports: cadastros, require: name => {
      if (name === './ReplenishmentSubTab') return { ReplenishmentSubTab: () => null };
      if (name === './ProductProfitPreview') return exports;
      if (name === './ProductPhotoField') return { ProductPhotoField: () => null };
      if (name === './CustomerCnpjLookup') return { CustomerCnpjLookup: () => null };
      if (name === './ProductLabelModal') return { ProductLabelModal: () => null };
      if (name === '../../lib/productNames') return { normalizeProductName: value => String(value ?? '') };
      if (name === '../../hooks/useSessionDraft') return { useSessionDraftState: (_key, initial) => React.useState(initial) };
      if (name === './CustomerPhoto' || name === '../../lib/cadastroXml' || name === './ImportExportModule' || name === '../../lib/saleReturns') return {};
      if (name === '../../utils') return { money: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }) };
      return require(name);
    },
    document: { body: {}, addEventListener() {}, removeEventListener() {} },
    window: { innerWidth: 1024, innerHeight: 768 },
  });
  return cadastros;
}

test('indicadores na edição atualizam Premium sem alterar os preços enviados ao salvar o produto', async () => {
  const cadastros = await loadCadastros();
  let saved;
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(cadastros.EditProduct, {
    product: { id: 'product', name: 'Produto', cost_price: 100, sale_price: 150, wholesale_price: 120, premium_price: 140, stock: 10, min_stock: 5, branch_id: 'branch' },
    categories: [], suppliers: [], onAddSupplier: async () => {}, saving: false, error: null, onClose: () => {}, onSave: async payload => { saved = payload; },
  })); });
  try {
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no varejo' }).findAllByType('dd')[0].children[0], '50,00%');
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no premium' }).findAllByType('dd')[0].children[0], '40,00%');
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Preço Premium' }).props.onChange({ target: { value: '130' } }));
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no premium' }).findAllByType('dd')[0].children[0], '30,00%');
    await act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.equal(saved.cost_price, 100); assert.equal(saved.sale_price, 150); assert.equal(saved.wholesale_price, 120);
    assert.equal(saved.stock, 10); assert.equal(saved.premium_price, 130);
    assert.equal('markup' in saved, false); assert.equal('grossMargin' in saved, false);
  } finally { await act(async () => renderer.unmount()); }
});

test('novo cadastro calcula as três tabelas e salva somente os preços digitados', async () => {
  const cadastros = await loadCadastros();
  let renderer, saved;
  await act(async () => { renderer = TestRenderer.create(React.createElement(cadastros.Products, {
    products: [], allProducts: [], branches: [], selectedBranchId: 'branch', categories: [], suppliers: [], segment: 'assistencia',
    onAddSupplier: async () => {}, onAddProduct: async payload => { saved = payload; }, findProductDuplicates: async () => [],
    onUpdateProduct: async () => {}, onDeleteProduct: async () => {},
  })); });
  try {
    await act(async () => renderer.root.findByProps({ className: 'module-action-btn' }).props.onClick());
    assert.match(JSON.stringify(renderer.toJSON()), /Informe um custo válido maior que zero/);
    const field = name => renderer.root.findAllByType('label').find(item => item.children[0] === name).findByType('input');
    await act(async () => {
      renderer.root.findByProps({ placeholder: 'Nome do produto ou serviço' }).props.onChange({ target: { value: 'Produto' } });
      field('Preço de Custo').props.onChange({ target: { value: '100' } });
      field('Preço Varejo').props.onChange({ target: { value: '150' } });
      field('Preço Atacado').props.onChange({ target: { value: '120' } });
      renderer.root.findByProps({ 'aria-label': 'Preço Premium' }).props.onChange({ target: { value: '130' } });
    });
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Rentabilidade no premium' }).findAllByType('dd')[1].children[0], '23,08%');
    await act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.equal(saved.cost_price, 100); assert.equal(saved.sale_price, 150);
    assert.equal(saved.wholesale_price, 120); assert.equal(saved.premium_price, 130);
  } finally { await act(async () => renderer.unmount()); }
});

test('profit preview has space after Premium in both product forms without theme-specific or mobile overrides', async () => {
  const css = await readFile(new URL('../../src/index.css', import.meta.url), 'utf8');
  const form = await readFile(new URL('../../src/components/partner/CadastrosModule.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.partner-panel \.product-edit-body > \.product-profit-preview\s*\{\s*margin-block:\s*14px;\s*\}/);
  assert.match(css, /\.partner-panel \.product-entry-form > \.product-form-section > \.product-profit-preview\s*\{\s*margin-top:\s*6px;\s*\}/);
  assert.equal([...form.matchAll(/<label>Preço Premium \(opcional\).*?<\/label>\s*<ProductProfitPreview/g)].length, 2);
});
