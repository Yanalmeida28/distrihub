import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import ts from '../../node_modules/typescript/lib/typescript.js';

const require=createRequire(import.meta.url);
async function load(file,mocks) {
 const source=await readFile(new URL('../../src/components/partner/'+file,import.meta.url),'utf8');
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});
 const exports={};
 vm.runInNewContext(outputText,{exports,AbortController,setTimeout,clearTimeout,require:name=>name.endsWith('.css')?{}:Object.hasOwn(mocks,name)?mocks[name]:require(name)});
 return exports.default;
}
const scope={companyId:'company',branchId:'branch',operatorId:'employee'};
const button=(tree,label)=>tree.root.findAllByType('button').find(el=>el.props.children===label || (Array.isArray(el.props.children)&&el.props.children.includes(label)));

test('picking screen advances only through server-confirmed stages and prevents over-counting',async()=>{
 let row={sale_id:'sale',sale_number:12,customer_name:'Cliente',delivery_type:'entrega',state:'awaiting_payment',revision:0,items:[],created_at:'now'};
 const actions=[];
 const rpc=async(s,action,input)=>{
  assert.equal(s.branchId,'branch');
  if(action==='list')return [row];
  actions.push(action);
  assert.equal(input.revision,row.revision);
  const next={start:'picking',set_count:'picking',check:'checking',ready:'ready',release:'released'}[action];
  row={...row,revision:row.revision+1,state:next,items:action==='start'?[{id:'p',name:'Produto',barcode:'123',quantity:2,checked:0}]:action==='set_count'?[{...row.items[0],checked:input.quantity}]:row.items};
  return {state:row.state,revision:row.revision,items:row.items};
 };
 const Module=await load('PickingModule.tsx',{'../../lib/pilotOrders':{pilotOrderRequest:rpc}});
 let tree;
 await act(async()=>{tree=Renderer.create(React.createElement(Module,{...scope,active:true}));});
 try {
  act(()=>tree.root.findByProps({className:'picking-row btn-secondary'}).props.onClick());
  assert.equal(button(tree,' Iniciar separação'),undefined);
  row={...row,state:'waiting'};
  await act(async()=>button(tree,' Atualizar').props.onClick());
  await act(async()=>button(tree,' Iniciar separação').props.onClick());
  assert.equal(button(tree,' Enviar para conferência').props.disabled,true);
  const add=()=>tree.root.findByProps({'aria-label':'Adicionar Produto'});
  await act(async()=>add().props.onClick());
  act(()=>tree.root.findByType('input').props.onChange({target:{value:'123'}}));
  await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}));
  assert.equal(add().props.disabled,true);
  await act(async()=>button(tree,' Enviar para conferência').props.onClick());
  await act(async()=>button(tree,'Confirmar conferência').props.onClick());
  await act(async()=>button(tree,'Liberar para entrega').props.onClick());
  assert.deepEqual(actions,['start','set_count','set_count','check','ready','release']);
  assert.ok(JSON.stringify(tree.toJSON()).includes('Pedido liberado.'));
 }finally{act(()=>tree.unmount());}
});

test('quote requires linked customer, confirmed stock reservation and explicit freight',async()=>{
 const product={id:'p',name:'Produto',stock:2,control_stock:true,is_service:false,sale_price:10,wholesale_price:8};
 const payload=[];
 const Builder=await load('AtendimentoQuoteBuilder.tsx',{
  '../../lib/pilotOrders':{pilotOrderRequest:async()=>[product]},
  '../../lib/pdv':{customerPriceTable:()=> 'atacado',productTablePrice:p=>p.wholesale_price,pdvTotal:items=>items.reduce((s,i)=>s+i.unit_price*i.quantity,0),validSalePrice:n=>Number.isFinite(n)&&n>=0},
  '../../utils':{money:new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'})},
 });
 let tree;const props={...scope,customer:{id:'buyer',name:'Cliente',customer_type:'atacado'},createPreSale:async order=>{payload.push(order);return {id:'new'};},onCreated:()=>{}};
 await act(async()=>{tree=Renderer.create(React.createElement(Builder,props));});
 try {
  act(()=>tree.root.findByType('input').props.onChange({target:{value:'pro'}}));
  await act(async()=>tree.root.findByType('form').props.onSubmit({preventDefault(){}}));
  act(()=>button(tree,'Adicionar').props.onClick());
  assert.equal(button(tree,'Criar pré-venda').props.disabled,true);
  act(()=>tree.root.findByType('select').props.onChange({target:{value:'entrega'}}));
  act(()=>tree.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}));
  assert.equal(button(tree,'Criar pré-venda').props.disabled,true);
  act(()=>tree.root.findByProps({type:'number'}).props.onChange({target:{value:'5'}}));
  assert.equal(button(tree,'Criar pré-venda').props.disabled,true);
  act(()=>tree.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}));
  await act(async()=>button(tree,'Criar pré-venda').props.onClick());
  assert.equal(payload.length,1);
  assert.equal(payload[0].total,8);assert.equal(payload[0].freight_fee,5);assert.equal(payload[0].branch_id,'branch');
 }finally{act(()=>tree.unmount());}
});
