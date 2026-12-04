import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import TestRenderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

async function compile(file, requires={}, globals={}) {
  const mod={exports:{}};
  vm.runInNewContext(ts.transpileModule(await readFile(new URL(file,import.meta.url),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020},
  }).outputText,{exports:mod.exports,require:name=>requires[name] ?? {},window:{addEventListener(){},removeEventListener(){}},document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},Error,...globals});
  return mod.exports;
}
const helpers=await compile('../../src/lib/checkoutCash.ts');
const managerSession={id:'manager-session',branch_id:'branch',actor_key:'manager',operator_id:'manager',operator_name:'Gerente',closed_at:null,opened_at:'2026-10-17T09:00:00Z'};
const ownerSession={...managerSession,id:'owner-session',actor_key:'owner',operator_id:null,operator_name:'Proprietário'};

test('inactive screens skip cash reads and concurrent active refreshes share one request',async()=>{
  const pending=[];
  const hook=await compile('../../src/hooks/useCheckoutCash.ts',{
    react:React,'../lib/supabase':{supabase:{rpc:()=>new Promise(resolve=>pending.push(resolve))}},
    '../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:error=>error.message},
  });
  let api;
  function Consumer({active}){api=hook.useCheckoutCash('branch',null,null,'Owner','owner',active);return null;}
  let view;
  await act(async()=>{view=TestRenderer.create(React.createElement(Consumer,{active:false}));});
  try {
    assert.equal(pending.length,0);
    await act(async()=>view.update(React.createElement(Consumer,{active:true})));
    const first=api.refresh(),second=api.refresh();
    assert.equal(first,second);assert.equal(pending.length,1);
    await act(async()=>{pending[0]({data:{actor_key:'owner',sessions:[ownerSession]},error:null});await first;});
    assert.equal(api.status,'open');
    await act(async()=>view.update(React.createElement(Consumer,{active:false})));
    assert.equal(pending.length,1);
  } finally {act(()=>view.unmount());}
});

test('focus and visibility share the automatic cash check without skipping the next sale validation',async()=>{
  const windowEvents=new Map(),documentEvents=new Map();
  const events=map=>({addEventListener:(name,callback)=>map.set(name,callback),removeEventListener:name=>map.delete(name)});
  let calls=0;
  const hook=await compile('../../src/hooks/useCheckoutCash.ts',{
    react:React,'../lib/supabase':{supabase:{rpc:async()=>{calls++;return {data:{actor_key:'owner',sessions:[ownerSession]},error:null};}}},
    '../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:error=>error.message},
  },{window:events(windowEvents),document:{...events(documentEvents),visibilityState:'visible'}});
  let api,view;
  function Consumer(){api=hook.useCheckoutCash('branch',null,null,'Owner','owner');return null;}
  await act(async()=>{view=TestRenderer.create(React.createElement(Consumer));});
  try {
    await act(async()=>windowEvents.get('focus')());
    await act(async()=>documentEvents.get('visibilitychange')());
    assert.equal(calls,2);
    await act(async()=>api.assertOpen());
    assert.equal(calls,3);
    await act(async()=>windowEvents.get('distrihub:cash-changed')());
    assert.equal(calls,4);
  } finally { await act(async()=>view.unmount()); }
});

test('checkout shares an open cash in the same branch and still prefers the current operator',()=>{
  const result=helpers.checkoutCash({actor_key:'owner',sessions:[managerSession,{...ownerSession,branch_id:'other'}, {...ownerSession,closed_at:'yesterday'}]},'branch');
  assert.equal(result.current.id,'manager-session');
  assert.equal(result.others[0].id,'manager-session');
  assert.match(helpers.closedCashMessage('Proprietário',result.others.map(s=>s.operator_name)),/Gerente/);
  assert.equal(helpers.checkoutCash({actor_key:'manager',sessions:[managerSession,ownerSession]},'branch').current.id,'manager-session');
});

test('operator selection survives a reload, is isolated by account and never stores a PIN',()=>{
  const values=new Map();
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  new helpers.OperatorSelectionStore(storage,'account').save({branchId:'branch',operatorId:'manager',operatorPin:'9876'});
  const restored=new helpers.OperatorSelectionStore(storage,'account').read();
  assert.equal(restored.branchId,'branch');assert.equal(restored.operatorId,'manager');
  assert.equal(new helpers.OperatorSelectionStore(storage,'other').read(),null);
  assert.ok(![...values.values()].join('').includes('9876'));
  new helpers.OperatorSelectionStore(storage,'account').save({branchId:'branch',operatorId:null});
  assert.equal(new helpers.OperatorSelectionStore(storage,'account').read().operatorId,null);
});

test('explicit supervised destination requires server management permission and an open session in the branch',()=>{
 const snapshot={actor_key:'owner',sessions:[managerSession],can_manage:true};
 assert.equal(helpers.checkoutCash(snapshot,'branch','manager-session').current.id,'manager-session');
 assert.equal(helpers.checkoutCash({...snapshot,can_manage:false},'branch','manager-session').current,null);
 assert.equal(helpers.checkoutCash(snapshot,'other','manager-session').current,null);
 assert.equal(helpers.checkoutCash({...snapshot,sessions:[{...managerSession,closed_at:'now'}]},'branch','manager-session').current,null);
});

test('supervised checkout rechecks the selected cash while preserving manager authentication',async()=>{
 let data={actor_key:'owner',sessions:[managerSession],can_manage:true};const calls=[];
 const hook=await compile('../../src/hooks/useCheckoutCash.ts',{react:React,'../lib/supabase':{supabase:{rpc:async(name,args)=>{calls.push({name,args});return {data,error:null};}}},'../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:e=>e.message}});
 let api;function Consumer(){api=hook.useCheckoutCash('branch',null,null,'Gerente','owner',true,'manager-session');return null;}
 let view;await act(async()=>{view=TestRenderer.create(React.createElement(Consumer));});
 try {
  assert.equal(api.status,'open');await act(async()=>api.assertOpen());
  assert.ok(calls.every(c=>c.name==='read_partner_checkout_cash'&&c.args.p_module==='pdv'&&c.args.p_salesperson_id===null&&c.args.p_pin===null));
  data={...data,sessions:[{...managerSession,closed_at:'now'}]};await act(async()=>assert.rejects(api.assertOpen(),/não está aberto/));
 } finally {act(()=>view.unmount());}
});

test('cash availability follows the active module and never requests the management cash report', async () => {
 const calls=[];
 const hook=await compile('../../src/hooks/useCheckoutCash.ts',{
  react:React,'../lib/supabase':{supabase:{rpc:async(name,args)=>{calls.push({name,args});return {data:{actor_key:'owner',sessions:[ownerSession]},error:null};}}},
  '../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:e=>e.message},
 });
 let api;
 function Consumer({module}){api=hook.useCheckoutCash('branch',null,null,'Owner','owner',true,null,module);return null;}
 let view;await act(async()=>{view=TestRenderer.create(React.createElement(Consumer,{module:'pdv'}));});
 try {
  assert.equal(api.status,'open');
  await act(async()=>view.update(React.createElement(Consumer,{module:'pedidos'})));
  await act(async()=>view.update(React.createElement(Consumer,{module:'caixa'})));
  assert.ok(calls.every(call=>call.name==='read_partner_checkout_cash'));
  assert.deepEqual(calls.map(call=>call.args.p_module),['pdv','pedidos','caixa']);
 } finally {act(()=>view.unmount());}
});

test('checkout rechecks shared cash with the real operator credentials and rejects a closed destination',async()=>{
  let data={actor_key:'owner',sessions:[managerSession]};
  const calls=[];
  const hook=await compile('../../src/hooks/useCheckoutCash.ts',{
    react:React,'../lib/supabase':{supabase:{rpc:async(name,args)=>{calls.push({name,args});return {data,error:null};}}},
    '../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:error=>error.message},
  });
  let api;
  function Consumer(){api=hook.useCheckoutCash('branch',null,null,'Proprietário','owner');return React.createElement('div',null,api.message);}
  let view;
  await act(async()=>{view=TestRenderer.create(React.createElement(Consumer));});
  try {
    assert.equal(api.status,'open');
    assert.equal(api.current.id,'manager-session');
    await act(async()=>api.assertOpen());
    data={actor_key:'owner',sessions:[managerSession,ownerSession]};
    await act(async()=>api.assertOpen());assert.equal(api.status,'open');
    data={actor_key:'owner',sessions:[{...ownerSession,closed_at:'now'}]};
    await act(async()=>{await assert.rejects(api.assertOpen(),/não está aberto/);});
    assert.ok(calls.every(call=>call.args.p_salesperson_id===null && call.args.p_branch_id==='branch'));
  } finally {act(()=>view.unmount());}
});

test('a restored owner-selected operator requires a fresh PIN before reading or selling',async()=>{
  let calls=0;
  const hook=await compile('../../src/hooks/useCheckoutCash.ts',{
    react:React,'../lib/supabase':{supabase:{rpc:async()=>{calls++;return {data:null,error:null};}}},
    '../lib/checkoutCash':helpers,'../lib/pdv':{pdvErrorMessage:error=>error.message},
  });
  let api;
  function Consumer(){api=hook.useCheckoutCash('branch','manager',null,'Gerente','owner');return React.createElement('div',null,api.message);}
  let view;
  await act(async()=>{view=TestRenderer.create(React.createElement(Consumer));});
  try {assert.equal(api.status,'authorize');await act(async()=>{await assert.rejects(api.assertOpen(),/Confirme o PIN/);});assert.equal(calls,0);}
  finally {act(()=>view.unmount());}
});

test('separate cash mode never falls back to another operator or managed checkout destination', () => {
  const snapshot = { actor_key: 'owner', can_manage: true, operator_only: true, sessions: [managerSession, ownerSession] };
  assert.equal(helpers.checkoutCash(snapshot, 'branch').current.id, ownerSession.id);
  assert.equal(helpers.checkoutCash({ ...snapshot, sessions: [managerSession] }, 'branch').current, null);
  assert.equal(helpers.checkoutCash(snapshot, 'branch', managerSession.id).current, null);
  assert.equal(helpers.checkoutCash({ ...snapshot, operator_only: false }, 'branch', managerSession.id).current.id, managerSession.id);
});
