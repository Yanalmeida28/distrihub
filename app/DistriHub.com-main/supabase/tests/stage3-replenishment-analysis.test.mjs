import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from '../../node_modules/typescript/lib/typescript.js';

const exports = {};
const source = await readFile(new URL('../../src/lib/replenishmentAnalysis.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports });
const { analyzeReplenishment } = exports;

const product = (id, extras = {}) => ({ id, name:id, sku:id, stock:10, min_stock:2, ...extras });
const sale = (status, entries) => ({ status, items: entries.map(([product_id, quantity, unit_price])=>({product_id,quantity,unit_price})) });
const plain = value => JSON.parse(JSON.stringify(value));

test('ABC preserves ranking, cumulative thresholds, stock and quantity without modifying inputs', () => {
  const products = [product('c'),product('a'),product('n'),product('b')];
  const sales = [sale('concluida',[['a',7,100],['b',2,100],['c',1,100]])];
  const before = plain({products,sales});
  const result = analyzeReplenishment(products,sales);
  assert.deepEqual(plain(result.map(row => [row.id,row.abcClass,row.cumulativePct,row.totalSold,row.revenue,row.stock])), [
    ['a','A',70,7,700,10],['b','B',90,2,200,10],['c','C',100,1,100,10],['n','N',100,0,0,10],
  ]);
  assert.deepEqual({products,sales},before);
});

test('ABC excludes services, non-stock products, unknown items and non-completed sales', () => {
  const products = [product('a'),product('n',{stock:0}),product('service',{is_service:true}),product('untracked',{control_stock:false})];
  const sales = [
    sale('concluida',[['a',2,20],['service',1,1000],['untracked',1,1000],['unknown',1,1000]]),
    sale('aberta',[['n',7,100]]),
    sale('cancelada',[['n',8,100]]),
  ];
  const rows=analyzeReplenishment(products,sales);
  assert.deepEqual(plain(rows.map(row=>[row.id,row.abcClass,row.revenue])),[['a','A',40],['n','N',0]]);
  assert.deepEqual(plain(analyzeReplenishment(products,[]).map(row=>[row.id,row.abcClass,row.cumulativePct])),[['a','N',0],['n','N',0]]);
});
