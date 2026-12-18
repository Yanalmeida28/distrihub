import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from '../../node_modules/typescript/lib/typescript.js';

const exports = {};
vm.runInNewContext(ts.transpileModule(await readFile(new URL('../../src/lib/storeTheme.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports });

function luminance(hex) {
  const channels = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a, b) {
  const levels = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (levels[0] + 0.05) / (levels[1] + 0.05);
}

test('cores inválidas usam padrão; hexadecimal curto é expandido', () => {
  assert.equal(exports.normalizeColor('red'), '#3193e5');
  assert.equal(exports.normalizeColor(null), '#3193e5');
  assert.equal(exports.normalizeColor('#ABC'), '#aabbcc');
});

test('texto mantém contraste em cores claras, escuras e saturadas', () => {
  for (const color of ['#ffffff', '#000000', '#ffff00', '#00ff00', '#ff0000', '#3193e5', '#5fd0d1', '#e3829b']) {
    const theme = exports.storeTheme(color, color);
    assert.equal(theme['--dh-blue'], color);
    assert.ok(contrast(color, theme['--dh-on-primary']) >= 4.5);
    assert.ok(contrast(color, theme['--store-nav-text']) >= 4.5);
    assert.ok(contrast(theme['--dh-blue-hover'], theme['--dh-on-primary-hover']) >= 4.5);
    assert.ok(contrast('#102638', theme['--dh-accent-text']) >= 4.5);
  }
});

test('destaques suaves acompanham a cor escolhida', () => {
  assert.equal(exports.storeTheme('#199863')['--dh-blue-soft'], 'rgba(25,152,99,0.08)');
});

test('white-theme edit and restock modal headers use readable foreground on white', async () => {
  const css = await readFile(new URL('../../src/components/partner/WhitePanelTheme.css', import.meta.url), 'utf8');
  assert.match(css, /\.partner-panel\[data-panel-theme="white"\] \.modal-header h4\s*\{\s*color:\s*var\(--panel-theme-text\);\s*\}/);
  const foreground = css.match(/--panel-theme-text:\s*(#[a-f0-9]{6});/i)?.[1];
  const rawSurface = css.match(/--panel-theme-surface:\s*(#[a-f0-9]{3,6});/i)?.[1];
  const surface = exports.normalizeColor(rawSurface);
  assert.ok(foreground && rawSurface && contrast(foreground, surface) >= 4.5);
});

test('product model and price highlights are scoped to white theme with adequate contrast', async () => {
  const css = await readFile(new URL('../../src/components/partner/WhitePanelTheme.css', import.meta.url), 'utf8');
  assert.match(css, /\.partner-panel\[data-panel-theme="white"\] \.product-list-table :is\(\.product-code-highlight, \.product-price-highlight\)\s*\{\s*color:\s*var\(--panel-theme-accent\);\s*\}/);
  const accent=css.match(/--panel-theme-accent:\s*(#[a-f0-9]{6});/i)?.[1];
  assert.ok(accent && contrast(accent, '#ffffff') >= 4.5);
  assert.ok(contrast(accent, '#e7f0ff') >= 4.5);
});

test('profitability gains, losses and missing-cost notice use contrasting colors in the white theme', async () => {
  const css = await readFile(new URL('../../src/components/partner/WhitePanelTheme.css', import.meta.url), 'utf8');
  const prefix = '.partner-panel[data-panel-theme="white"] ';
  for (const [selector, token] of [
    ['.product-profit-card.is-profit .product-profit-total dd', 'success'],
    ['.product-profit-card .product-profit-loss', 'danger'],
    ['.product-profit-preview > .product-profit-cost-notice', 'warning'],
  ]) {
    assert.ok(css.includes(prefix + selector + ' { color: var(--panel-theme-' + token + '); }'));
    const foreground = css.match(new RegExp('--panel-theme-' + token + ':\\s*(#[a-f0-9]{6});', 'i'))?.[1];
    assert.ok(foreground && contrast(foreground, '#ffffff') >= 4.5);
  }
});
