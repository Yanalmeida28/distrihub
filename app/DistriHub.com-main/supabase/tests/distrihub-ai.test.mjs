import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
async function load(name) {
  const source = readFileSync(new URL('../functions/_shared/'+name+'.ts',import.meta.url),'utf8');
  const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}
const {prepareAiQuote}=await load('distrihubAiQuote');
const {decideBotAction,publicAvailability}=await load('distrihubAiBot');
const product={id:'p',name:'Produto',stock:5,stockControlled:true,retailPrice:19.99,wholesalePrice:10};
test('quote aggregates items and calculates integer cents',()=>{
 const q=prepareAiQuote([product],[{productId:'p',quantity:2},{productId:'p',quantity:1}]);
 assert.equal(q.totalCents,5997);assert.equal(q.items.length,1);assert.equal(q.stockReserved,false);assert.equal(q.requiresApproval,true);
});
test('quote rejects insufficient stock and unknown product',()=>{
 assert.throws(()=>prepareAiQuote([product],[{productId:'p',quantity:6}]),/INSUFFICIENT_STOCK/);
 assert.throws(()=>prepareAiQuote([product],[{productId:'other',quantity:1}]),/PRODUCT_UNAVAILABLE/);
});
test('quote rejects invalid quantities and fractional cents',()=>{
 assert.throws(()=>prepareAiQuote([product],[{productId:'p',quantity:1.5}]),/INVALID_QUANTITY/);
 assert.throws(()=>prepareAiQuote([{...product,retailPrice:1.001}],[{productId:'p',quantity:1}]),/PRECISION/);
});
test('bot fails closed without verified channel, consent or enablement',()=>{
 const valid={intent:'stock',channelVerified:true,companyEnabled:true,customerConsented:true};
 for(const key of ['channelVerified','companyEnabled','customerConsented']) assert.equal(decideBotAction({...valid,[key]:false}).action,'handoff');
 assert.equal(decideBotAction(valid).automaticSend,false);
});
test('public stock output excludes internal stock and wholesale price',()=>{
 const output=publicAvailability(product);assert.deepEqual(output,{name:'Produto',availability:'available',retailPrice:19.99});
 assert.equal(publicAvailability({...product,stockControlled:false}).availability,'confirm_with_seller');
});

const {runAuthorizedAssistant}=await load('distrihubAiService');
test('authorization and quota precede provider invocation',async()=>{
 const calls=[];
 const result=await runAuthorizedAssistant('teste',{
 authorize:async()=>{calls.push('auth');return {companyId:'c',branchId:'b',actorId:'a'}},
 reserve:async()=>{calls.push('reserve');return 'r'},
 provider:async()=>{calls.push('provider');return {text:'ok',inputTokens:2,outputTokens:1}},
 complete:async()=>{calls.push('complete')},
 uncertain:async()=>{calls.push('uncertain')}
 });
 assert.deepEqual(calls,['auth','reserve','provider','complete']);assert.deepEqual(result,{text:'ok'});
});
test('provider is not called if authorization or reservation fails',async()=>{
 for(const stage of ['authorize','reserve']){
 let called=false;
 const deps={authorize:async()=>({companyId:'c',branchId:'b',actorId:'a'}),reserve:async()=>'r',provider:async()=>{called=true},complete:async()=>{},uncertain:async()=>{}};
 deps[stage]=async()=>{throw new Error('blocked')};
 await assert.rejects(runAuthorizedAssistant('teste',deps),/blocked/);assert.equal(called,false);
 }
});
