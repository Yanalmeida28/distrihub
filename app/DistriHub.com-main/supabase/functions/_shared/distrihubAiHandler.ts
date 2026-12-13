import { aiSearchTerm, aiUuid } from './distrihubAiStock.ts';
import { prepareAiQuote, type QuoteProduct, type QuoteRequest } from './distrihubAiQuote.ts';
import { runAuthorizedAssistant, type AiScope, type AiUsage } from './distrihubAiService.ts';

type Capability = 'stock_read' | 'price_read' | 'quote_draft' | 'assistant';
type StockProduct = QuoteProduct & {sku:string|null};
type Settlement = {state:'completed'|'failed'|'uncertain'; actual:number|null; input?:number; output?:number; count?:number};
type Provider = { reserve:(question:string)=>number; cost:(usage:AiUsage)=>number; request:(question:string)=>Promise<AiUsage> };
export type AiRuntime = {
  authorize:(accessToken:string, ownerToken:string, branchId:string, capability:Capability)=>Promise<AiScope>;
  claim:(scope:AiScope, capability:Capability, maximum:number)=>Promise<string>;
  settle:(id:string, result:Settlement)=>Promise<void>;
  search:(accessToken:string, scope:AiScope, query:string)=>Promise<{products:StockProduct[];truncated:boolean}>;
  quoteProducts:(accessToken:string, scope:AiScope, ids:string[])=>Promise<QuoteProduct[]>;
  origins:readonly string[];
  provider?:Provider;
};

const messages: Readonly<Record<string,[number,string]>> = {
  AI_INVALID_INPUT:[400,'Confira os dados da consulta.'],
  AI_INVALID_QUERY:[400,'Informe entre 2 e 100 caracteres do nome do produto, sem curingas.'],
  AI_UNAUTHORIZED:[401,'Entre novamente no DistriHub.'],
  AI_OWNER_REQUIRED:[403,'Confirme a senha da Área do proprietário novamente.'],
  AI_BRANCH_UNAVAILABLE:[403,'Selecione uma filial ativa da sua empresa.'],
  AI_DISABLED:[403,'O DistriHub IA está desativado para esta empresa.'],
  AI_ACCESS_DENIED:[403,'Confira o acesso do plano e a sessão do dispositivo.'],
  AI_PROVIDER_DISABLED:[403,'O recurso de perguntas livres está desativado. Use as consultas do ERP.'],
  AI_QUOTA_UNAVAILABLE:[429,'O limite mensal de uso ou orçamento foi atingido.'],
  AI_RATE_LIMIT:[429,'O fornecedor atingiu o limite temporário de uso.'],
  AI_STOCK_UNAVAILABLE:[503,'Não foi possível consultar os produtos. Tente novamente.'],
  QUOTE_INVALID_ITEMS:[400,'Selecione de 1 a 50 itens para o orçamento.'],
  QUOTE_INVALID_QUANTITY:[400,'Informe quantidades inteiras entre 1 e 10.000.'],
  QUOTE_PRODUCT_UNAVAILABLE:[409,'Um dos produtos não está mais disponível nesta filial.'],
  QUOTE_INSUFFICIENT_STOCK:[409,'Um dos produtos não tem saldo suficiente para o orçamento.'],
  QUOTE_PRICE_REQUIRES_REVIEW:[409,'Confira o preço de varejo do produto antes de gerar o orçamento.'],
  QUOTE_INVALID_PRICE:[409,'O preço de um item precisa ser conferido no cadastro.'],
  QUOTE_INVALID_PRICE_PRECISION:[409,'Confira as casas decimais do preço no cadastro.'],
};

async function boundedBody(request:Request):Promise<Record<string,unknown>> {
  const limit=16_384;
  const reader=request.body?.getReader();
  if (!reader || Number(request.headers.get('content-length'))>limit) throw new Error('AI_INVALID_INPUT');
  try {
    const decoder=new TextDecoder();
    let content='',size=0;
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>limit) { await reader.cancel(); throw new Error('AI_INVALID_INPUT'); }
      content+=decoder.decode(value,{stream:true});
    }
    const data=JSON.parse(content+decoder.decode());
    if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error('AI_INVALID_INPUT');
    return data;
  } catch { throw new Error('AI_INVALID_INPUT'); }
  finally { reader.releaseLock(); }
}

export function distrihubAiHandler(deps:AiRuntime) {
  return async (request:Request):Promise<Response> => {
    const origin=request.headers.get('origin');
    const headers:Record<string,string>={'Cache-Control':'no-store','Content-Type':'application/json','Vary':'Origin'};
    if (origin && deps.origins.includes(origin)) {
      headers['Access-Control-Allow-Origin']=origin;
      headers['Access-Control-Allow-Methods']='POST, OPTIONS';
      headers['Access-Control-Allow-Headers']='authorization, apikey, content-type, x-client-info, x-supabase-api-version';
    }
    const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
    if (origin && !deps.origins.includes(origin)) return json({error:'Origem não permitida.'},403);
    if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
    if (request.method!=='POST') return json({error:'Método não permitido.'},405);
    const accessToken=request.headers.get('authorization')?.match(/^Bearer ([\w.-]+)$/i)?.[1];
    if (!accessToken || accessToken.length>8192) return json({error:messages.AI_UNAUTHORIZED[1]},401);
    try {
      const body=await boundedBody(request);
      const {action,branchId,ownerToken}=body;
      if (typeof branchId!=='string'||!aiUuid.test(branchId)||typeof ownerToken!=='string'||!aiUuid.test(ownerToken)
        || (action!=='stock_read'&&action!=='price_read'&&action!=='quote_draft'&&action!=='assistant')) throw new Error('AI_INVALID_INPUT');
      const scope=await deps.authorize(accessToken,ownerToken,branchId,action);
      if (scope.branchId!==branchId || scope.actorId!==scope.companyId || !aiUuid.test(scope.companyId)) throw new Error('AI_UNAUTHORIZED');
      if (action==='assistant') {
        const provider=deps.provider;
        if (!provider) throw new Error('AI_PROVIDER_DISABLED');
        if(typeof body.question!=='string') throw new Error('AI_INVALID_INPUT');
        const question=body.question.trim();
        return json(await runAuthorizedAssistant(question,{
          authorize:()=>Promise.resolve(scope),
          reserve:()=>deps.claim(scope,action,provider.reserve(question)),
          provider:provider.request,
          complete:(id,usage)=>deps.settle(id,{state:'completed',actual:provider.cost(usage),input:usage.inputTokens,output:usage.outputTokens}),
          uncertain:id=>deps.settle(id,{state:'uncertain',actual:null}),
        }));
      }
      let requests:QuoteRequest[]=[];
      let term='';
      if (action==='quote_draft') {
        if (!Array.isArray(body.items)||body.items.length<1||body.items.length>50) throw new Error('QUOTE_INVALID_ITEMS');
        requests=body.items.map(item=>{
          if (!item || typeof item.productId!=='string'||!aiUuid.test(item.productId)) throw new Error('QUOTE_PRODUCT_UNAVAILABLE');
          if (!Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>10000) throw new Error('QUOTE_INVALID_QUANTITY');
          return {productId:item.productId,quantity:item.quantity};
        });
      } else term=aiSearchTerm(body.query);
      const id=await deps.claim(scope,action,0);
      try {
        if (action==='quote_draft') {
          const products=await deps.quoteProducts(accessToken,scope,[...new Set(requests.map(item=>item.productId))]);
          const quote=prepareAiQuote(products,requests);
          await deps.settle(id,{state:'completed',actual:0,count:quote.items.length});
          return json(quote);
        }
        const {products,truncated}=await deps.search(accessToken,scope,term);
        await deps.settle(id,{state:'completed',actual:0,count:products.length});
        return json({products,truncated});
      } catch(error) {
        await deps.settle(id,{state:'failed',actual:0}).catch(()=>{ /* Keep the claimed attempt on a database outage. */ });
        throw error;
      }
    } catch(error) {
      const code=error instanceof Error ? error.message : '';
      const mapped=Object.hasOwn(messages,code) ? messages[code] : undefined;
      return json({error:mapped?.[1]??'Serviço indisponível. Tente novamente.',code:mapped?code:'AI_UNAVAILABLE'},mapped?.[0]??503);
    }
  };
}
