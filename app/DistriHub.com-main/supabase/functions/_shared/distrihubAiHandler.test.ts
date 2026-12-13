import { distrihubAiHandler, type AiRuntime } from './distrihubAiHandler.ts';

const company='11111111-1111-4111-8111-111111111111';
const branch='22222222-2222-4222-8222-222222222222';
const product='33333333-3333-4333-8333-333333333333';
const origin='https://distrihub.com.br';
function check(condition:unknown,message='unexpected result'):asserts condition {if(!condition)throw new Error(message);}
function fixture() {
  const calls:string[]=[];
  const item={id:product,name:'Produto',sku:'A',stock:2,stockControlled:true,retailPrice:12.34,wholesalePrice:8};
  const deps:AiRuntime={
    origins:[origin],
    authorize:async()=>{calls.push('authorize');return {actorId:company,companyId:company,branchId:branch};},
    claim:async(_scope,_action,amount)=>{calls.push('reserve:'+amount);return 'request';},
    settle:async(_id,result)=>{calls.push('settle:'+result.state);},
    search:async()=>{calls.push('search');return {products:[item],truncated:false};},
    quoteProducts:async()=>{calls.push('quote');return [item];},
  };
  const send=(body:Record<string,unknown>,caller=origin,token='fake.jwt.token')=>distrihubAiHandler(deps)(new Request('http://localhost',{
    method:'POST',headers:{origin:caller,authorization:`Bearer ${token}`},body:JSON.stringify({branchId:branch,ownerToken:company,...body}),
  }));
  return {deps,send,calls};
}

Deno.test('disabled OpenAI does not reserve or perform network operations; local queries remain available',async()=>{
  const {send,calls}=fixture();
  check((await send({action:'assistant',question:'teste'})).status===403);
  check(calls.join()==='authorize');
  const stock=await send({action:'stock_read',query:'produto'});
  check(stock.status===200);
  check((await stock.json()).products[0].stock===2);
  const price=await send({action:'price_read',query:'produto'});
  check((await price.json()).products[0].retailPrice===12.34);
  check(calls.join().includes('authorize,reserve:0,search,settle:completed'));
});

Deno.test('drafts calculate retail price from fresh data; insufficient stock only settles a failed local operation',async()=>{
  const {send,calls}=fixture();
  const quote=await send({action:'quote_draft',items:[{productId:product,quantity:2,price:1}]});
  const result=await quote.json();
  check(quote.status===200&&result.totalCents===2468&&result.stockReserved===false);
  check((await send({action:'quote_draft',items:[{productId:product,quantity:3}]})).status===409);
  check(calls.at(-1)==='settle:failed');
});

Deno.test('origin, authentication, scope and quota fail before a provider or ERP read',async()=>{
  const {deps,send,calls}=fixture();
  check((await send({action:'stock_read',query:'produto'},'https://outside.example')).status===403);
  check((await send({action:'stock_read',query:'produto'},origin,'')).status===401);
  check(calls.length===0);
  deps.authorize=async()=>{throw new Error('AI_OWNER_REQUIRED');};
  check((await send({action:'stock_read',query:'produto'})).status===403);
  check(calls.length===0);
  deps.authorize=async()=>({companyId:company,actorId:company,branchId:branch});
  deps.provider={reserve:()=>50,cost:()=>10,request:async()=>{calls.push('provider');throw new Error('timeout');}};
  deps.claim=async()=>{throw new Error('AI_QUOTA_UNAVAILABLE');};
  check((await send({action:'assistant',question:'teste'})).status===429);
  check(calls.length===0);
  deps.claim=async()=>{calls.push('claim');return 'id';};
  check((await send({action:'assistant',question:'teste'})).status===503);
  check(calls.join()==='claim,provider,settle:uncertain');
});
