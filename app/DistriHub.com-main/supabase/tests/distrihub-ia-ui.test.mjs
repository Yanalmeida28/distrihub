import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

const require = createRequire(import.meta.url);
const load = async (path, mocks = {}) => {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports, AbortController, require: name => Object.hasOwn(mocks, name) ? mocks[name] : name.endsWith('.css') ? {} : require(name),
  });
  return exports;
};
const tab = (tree, label) => tree.root.findAllByType('button').find(button => button.props.children?.includes?.(label));
const base = { active: true, companyId: 'company', branchId: 'pilot', branchName: 'Filial piloto', operatorId: 'operator', canPick: true };

test('DistriHub IA uses scoped read-only indicators, centralizes actual workflows, and keeps external automation off', async () => {
  const calls = [];
  let pending = [];
  const mocks = {
    './DistriHubAssistantProfile': { default: () => React.createElement('span', {id:'profile'}) },
    '../../lib/supabase': { supabase: { rpc: (name, request) => ({ abortSignal: signal => {
      calls.push({name, request, signal});
      return Promise.resolve({data:{channel:'test',rows:Array(26).fill({})}});
    } }) } },
    '../../lib/pilotOrders': { pilotOrderRequest: (scope, action, args, signal) => {
      calls.push({scope, action, args, signal});
      return args.filter === 'awaiting_payment' ? Promise.resolve([{}]) : args.filter === 'released' ? Promise.reject(new Error('network')) : new Promise(resolve => pending.push(resolve));
    } },
  };
  const { default: Module } = await load('../../src/components/partner/DistriHubIAModule.tsx', mocks);
  let opened = 0;
  const props = {...base, renderConversations: active => React.createElement('span', {id:'chat',active}), renderPicking: active => React.createElement('span', {id:'picking',active}), openOrders:()=>opened++};
  let tree;
  await act(async () => {tree=Renderer.create(React.createElement(Module,props));});
  try {
    assert.equal(calls.length,4);
    assert.ok(calls[0].request.p_company === 'company' && calls[0].request.p_branch === 'pilot' && calls[0].request.p_operator === 'operator');
    assert.ok(calls.slice(1).every(call=>call.action==='list' && call.scope.branchId==='pilot'));
    await act(async()=>{pending.shift()(Array(51).fill({}));});
    let json=JSON.stringify(tree.toJSON());
    assert.ok(json.includes('26+') && json.includes('51+') && json.includes('Não disponível'));
    assert.ok(!json.includes('Liberar cobrança'));
    act(()=>tab(tree,'Atendimento').props.onClick());
    assert.equal(tree.root.findByProps({id:'chat'}).props.active,true);
    assert.equal(calls.length,4);
    act(()=>tab(tree,'Separação').props.onClick());
    assert.equal(tree.root.findByProps({id:'chat'}).props.active,false);
    assert.equal(tree.root.findByProps({id:'picking'}).props.active,true);
    act(()=>tab(tree,'Configurações').props.onClick());
    assert.equal(tree.root.findByProps({id:'picking'}).props.active,false);
    json=JSON.stringify(tree.toJSON());
    assert.equal(tree.root.findAllByProps({id:'profile'}).length,0);
    assert.ok(json.includes('Somente o proprietário'));
    assert.ok(json.includes('Desativado') && json.includes('Não conectado') && json.includes('Manual'));
    act(()=>tab(tree,'Visão geral').props.onClick());
    assert.equal(calls.length,8);
    const payment=tree.root.findAllByType('button').find(button=>button.findAllByType('strong').some(item => item.props.children === 'Pagamento'));
    act(()=>payment.props.onClick());
    assert.equal(opened,1);
    await act(async()=>{tree.update(React.createElement(Module,{...props,active:false}));});
    assert.equal(calls[4].signal.aborted,true);
    await act(async()=>{pending.shift()([{}]);});
    assert.equal(calls.length,8);
    await act(async()=>{tree.update(React.createElement(Module,{...props,active:true,canPick:false,openOrders:undefined}));});
    assert.equal(calls.length,9);
    assert.equal(tab(tree,'Separação'),undefined);
    assert.equal(tree.root.findAllByProps({id:'picking'}).length,0);
  } finally {act(()=>tree.unmount());}
});

test('DistriHub IA is a pilot-only navigation entry and Atendimento loads only its needed customer directory', async () => {
  const source=await readFile(new URL('../../src/components/PartnerPanel.tsx',import.meta.url),'utf8');
  assert.match(source,/canConfigure=\{identity.authUserId === identity.companyUserId && !identity.salespersonId && !pinOperator\}/);
  assert.match(source,/!atendimentoPilotEnabled \|\| roleBlockedTabs\.includes\('atendimento'\).*\? \['distrihub-ia'/);
  assert.match(source,/atendimentoPilotEnabled && atendimentoBranch && identity\?\.companyUserId && visitedTabs\.has\('distrihub-ia'\)/);
  assert.match(source,/tab\.id !== 'atendimento' && tab\.id !== 'distrihub-ia'/);
  assert.match(source,/moduleItems\(\['distrihub-ia', 'configuracoes', 'atendimento', 'suporte'\]\)/);
  assert.match(source,/title: 'Operação', tabs: \[[^\]]*'distrihub-ia'/);
  const {partnerResources}=await load('../../src/lib/partnerSync.ts');
  for(const scope of ['atendimento','distrihub-ia']){
    const resources=Array.from(partnerResources(scope));
    assert.ok(resources.includes('customers'));
    assert.ok(!resources.includes('sales')&&!resources.includes('products')&&!resources.includes('invoices'));
  }
});


test('assistant profile loads scoped data, previews edits and saves only when requested', async () => {
  const calls=[];
  const {default:Profile} = await load('../../src/components/partner/DistriHubAssistantProfile.tsx', {
    './DistriHubUsageMonitor': { default: () => React.createElement('span', { id: 'usage' }) },
    '../../lib/supabase': {supabase:{rpc:(name, args)=>({abortSignal:async()=>{calls.push({name,args}); return {data:args.p_action==='get'?null:args.p_input};}})}},
  });
  let tree;
  await act(async()=>{tree=Renderer.create(React.createElement(Profile,{...base,operatorId:null}));});
  try {
    assert.equal(calls.length,1);
    assert.equal(calls[0].args.p_branch,'pilot');
    const name=tree.root.findAllByType('input').find(i=>i.props.placeholder==='Ex.: Sofia');
    await act(async()=>name.props.onChange({target:{value:'Sofia'}}));
    assert.match(JSON.stringify(tree.toJSON()), /Sou Sofia/);
    assert.equal(calls.length,1);
    let checks=tree.root.findAllByType('input').filter(i=>i.props.type==='checkbox');
    assert.equal(checks[1].props.disabled,true);
    await act(async()=>checks[0].props.onChange({target:{checked:true}}));
    checks=tree.root.findAllByType('input').filter(i=>i.props.type==='checkbox');
    await act(async()=>checks[1].props.onChange({target:{checked:true}}));
    await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}));
    assert.equal(calls.length,2); assert.equal(calls[1].args.p_input.name,'Sofia');
    assert.equal(calls[1].args.p_input.allow_quote,true);
    assert.equal(calls[1].args.p_input.allow_stock,true);
    assert.match(JSON.stringify(tree.toJSON()), /Personalização salva nesta filial/);
    assert.match(JSON.stringify(tree.toJSON()), /IA desativada/);
  } finally { await act(async()=>tree.unmount()); }
});

test('usage monitor hides stale branch data, distinguishes unpriced usage, and never invents charges', async()=>{
  const pending=[];
  const {default:Monitor}=await load('../../src/components/partner/DistriHubUsageMonitor.tsx',{
    '../../lib/supabase': {supabase:{rpc:(name,args)=>({abortSignal:signal=>new Promise(resolve=>pending.push({name,args,signal,resolve}))})}},
  });
  let tree;
  const props={companyId:'company-a',branchId:'pilot-a'};
  const json=()=>JSON.stringify(tree.toJSON());
  const refresh=()=>tree.root.findAllByType('button').find(b=>b.props.children==='Atualizar');
  const answer=async(index,data,error=null)=>act(async()=>pending[index].resolve({data,error}));
  const empty={period_days:30,pilot_messages:5,branch_usage:[],company_usage:[]};
  await act(async()=>{tree=Renderer.create(React.createElement(Monitor,props));});
  try {
    assert.equal(pending[0].name,'distrihub_automation_usage');
    assert.deepEqual(JSON.parse(JSON.stringify(pending[0].args)),{p_company:'company-a',p_branch:'pilot-a'});
    assert.match(json(),/Carregando consumo/);
    await answer(0,empty);
    assert.match(json(),/Não representa custo zero/);
    assert.ok(!json().includes('R$'));
    await act(async()=>refresh().props.onClick());
    await act(async()=>tree.update(React.createElement(Monitor,{companyId:'company-b',branchId:'pilot-b'})));
    assert.equal(pending[1].signal.aborted,true);
    const cost={provider:'meta',cost_basis:'confirmed',currency:'BRL',events:1,amount:456};
    await answer(1,{...empty,branch_usage:[cost],company_usage:[cost]});
    assert.ok(!json().includes('456'));
    await answer(2,{...empty,branch_usage:[{provider:'meta',cost_basis:'unknown',currency:null,events:1,amount:null}],company_usage:[cost]});
    assert.match(json(),/custo não apurado/);
    assert.match(json(),/confirmado/);
    await act(async()=>refresh().props.onClick());
    await answer(3,null,{message:'denied'});
    assert.match(json(),/Medição indisponível/);
    assert.ok(!json().includes('456'));
  } finally {await act(async()=>tree.unmount());}
});
