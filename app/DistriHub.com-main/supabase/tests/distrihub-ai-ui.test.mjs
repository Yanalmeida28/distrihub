import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const require=createRequire(import.meta.url);
async function component(path,name,supabase) {
  const source=await readFile(new URL('../../src/components/'+path+'.tsx',import.meta.url),'utf8');
  const exports={};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{
    exports,window:{setTimeout,clearTimeout},require:module=>module.endsWith('/lib/supabase')?{supabase}
      :module.endsWith('/utils')?{money:new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'})}:require(module),
  });
  return exports[name];
}
const button=(r,label)=>r.root.findAllByType('button').find(node=>node.children.includes(label));
const submit=r=>r.root.findByType('form').props.onSubmit({preventDefault(){}});

test('owner interface consults stock and opens persistent history in the selected branch',async()=>{
  const calls=[];
  const Ui=await component('partner/DistriHubAiModule','DistriHubAiModule',{
    rpc:async(name,args)=>{
      calls.push([name,args]);
      if(name==='distrihub_ai_unlock')return {data:'owner-token'};
      if(name==='distrihub_ai_context')return {data:{enabled:true,requestLimit:10,budgetMicrousd:0}};
      return {data:{entries:[{request_id:'result',capability:'stock_read',state:'completed',result_count:1,created_at:'2026-12-13T00:00:00Z'}],monthRequests:1}};
    },
    functions:{invoke:async(name,args)=>{calls.push([name,args.body]);return {data:{products:[{id:'product',name:'Produto A',stockControlled:true,stock:2}],truncated:false}};}},
  });
  let r;
  try {
    await act(async()=>{r=Renderer.create(React.createElement(Ui,{branchId:'branch-a'}));});
    assert.equal(calls.length,0);
    await act(async()=>r.root.findByProps({type:'password'}).props.onChange({target:{value:'test-password'}}));
    await act(async()=>submit(r));
    await act(async()=>r.root.findAllByType('input')[0].props.onChange({target:{value:'Produto'}}));
    await act(async()=>submit(r));
    assert.deepEqual({...calls[2][1]},{action:'stock_read',query:'Produto',branchId:'branch-a',ownerToken:'owner-token'});
    assert.ok(JSON.stringify(r.toJSON()).includes('2 un. disponíveis'));
    await act(async()=>r.root.findAllByType('button').find(node=>node.props.className==='ai-tile'&&node.findAllByType('span').length===0&&node.children.includes('Histórico')).props.onClick());
    await act(async()=>button(r,'Atualizar histórico').props.onClick());
    assert.equal(calls.at(-1)[0],'distrihub_ai_history');
    assert.ok(JSON.stringify(r.toJSON()).includes('Consulta de estoque'));
  } finally {if(r)await act(async()=>r.unmount());}
});

test('Super Admin saves company activation and limits through the protected RPC',async()=>{
  const calls=[];
  const Ui=await component('AdminAiModule','AdminAiModule',{
    rpc:async(name,args)=>{
      calls.push([name,args]);
      return {data:{budgetMicrousd:0,companies:[],usage:[]}};
    },
  });
  let r;
  try {
    await act(async()=>{r=Renderer.create(React.createElement(Ui,{companies:[{user_id:'company',business_name:'Loja'}]}));});
    await act(async()=>button(r,'Configurar acesso').props.onClick());
    await act(async()=>r.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}));
    await act(async()=>r.root.findByProps({type:'number'}).props.onChange({target:{value:'15'}}));
    const companyForm=r.root.findAllByType('form').find(form=>form.findAllByProps({type:'checkbox'}).length);
    await act(async()=>companyForm.props.onSubmit({preventDefault(){}}));
    const save=calls.find(([name])=>name==='distrihub_ai_admin_save');
    assert.deepEqual({...save[1]},{p_company_id:'company',p_enabled:true,p_request_limit:15,p_budget:0});
    assert.ok(JSON.stringify(r.toJSON()).includes('Configuração salva.'));
  } finally {if(r)await act(async()=>r.unmount());}
});
