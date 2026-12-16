import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

const require = createRequire(import.meta.url);
test('Atendimento pilot stays closed until the server approves the exact active scope', async () => {
  const source = await readFile(new URL('../../src/hooks/useAtendimentoPilot.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const pending = [];
  vm.runInNewContext(outputText, {
    exports, AbortController,
    require: id => id.endsWith('/supabase') ? { supabase: { rpc: (name, args) => ({
      abortSignal: signal => new Promise(resolve => pending.push({ name, args, signal, resolve })),
    }) } } : require(id),
  });
  function Harness(props) {
    return React.createElement('span', null, String(exports.useAtendimentoPilot(props)));
  }
  const base = { enabled: true, authUserId: 'owner', companyId: 'company-a', branchId: 'pilot' };
  let tree;
  const update = async props => act(async () => tree.update(React.createElement(Harness, props)));
  const answer = async (i, data, error = null) => act(async () => pending[i].resolve({ data, error }));
  const visible = text => assert.equal(tree.toJSON().children[0], text);
  await act(async () => { tree = Renderer.create(React.createElement(Harness, base)); });
  try {
    visible('false');
    assert.equal(pending[0].name, 'atendimento_workspace');
    assert.equal(pending[0].args.p_action, 'pilot_access');
    await answer(0, { enabled: true });
    visible('true');
    await update({ ...base, branchId: 'not-pilot' });
    visible('false');
    await update({ ...base, authUserId: 'another-owner', companyId: 'company-b' });
    visible('false');
    assert.equal(pending[1].signal.aborted, true);
    await answer(1, { enabled: true });
    visible('false');
    await answer(2, { enabled: false });
    visible('false');
    await update({ ...base, operatorId: 'staff', credential: 'valid' });
    visible('false');
    await answer(3, { enabled: true });
    visible('true');
    await update({ ...base, operatorId: 'staff', credential: 'changed' });
    visible('false');
    await answer(4, null, { message: 'denied' });
    visible('false');
    await update({ ...base, enabled: false });
    visible('false');
    assert.equal(pending.length, 5);
  } finally {
    act(() => tree.unmount());
  }
});
