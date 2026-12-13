import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import { distrihubAiHandler, type AiRuntime } from '../_shared/distrihubAiHandler.ts';
import { searchAiStock, readAiQuoteProducts } from '../_shared/distrihubAiStock.ts';
import { requestOpenAi } from '../_shared/distrihubAiOpenAi.ts';

const url=Deno.env.get('SUPABASE_URL')!;
const anon=Deno.env.get('SUPABASE_ANON_KEY')!;
const auth={persistSession:false,autoRefreshToken:false};
const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth});
const caller=(accessToken:string)=>createClient(url,anon,{auth,global:{headers:{Authorization:`Bearer ${accessToken}`}}});

function optionalProvider(): AiRuntime['provider'] {
  if(Deno.env.get('DISTRIHUB_AI_ENABLED')!=='true' || !Deno.env.get('OPENAI_API_KEY') || !Deno.env.get('DISTRIHUB_AI_MODEL')) return;
  const input=Number(Deno.env.get('DISTRIHUB_AI_INPUT_MICROUSD_PER_MILLION'));
  const output=Number(Deno.env.get('DISTRIHUB_AI_OUTPUT_MICROUSD_PER_MILLION'));
  if (![input,output].every(rate=>Number.isSafeInteger(rate)&&rate>0&&rate<=1_000_000_000)) return;
  const cost=(inTokens:number,outTokens:number)=>Math.ceil((inTokens*input+outTokens*output)/1_000_000);
  return {
    reserve:question=>cost(new TextEncoder().encode(question).length+1024,600),
    cost:usage=>cost(usage.inputTokens,usage.outputTokens),
    request:question=>requestOpenAi(question),
  };
}
const origins=['https://distrihub.com.br','https://www.distrihub.com.br'];
const extraOrigin=Deno.env.get('DISTRIHUB_AI_ORIGIN');
if(extraOrigin) origins.push(extraOrigin);

Deno.serve(distrihubAiHandler({
  origins, provider:optionalProvider(),
  authorize:async(accessToken,ownerToken,branchId,capability)=>{
    const client=caller(accessToken);
    const authResult=await client.auth.getUser(accessToken);
    if(authResult.error||!authResult.data.user) throw new Error('AI_UNAUTHORIZED');
    const {data,error}=await client.rpc('distrihub_ai_context',{p_branch_id:branchId,p_token:ownerToken,p_capability:capability});
    if(error) throw new Error(error.message.startsWith('AI_')?error.message:'AI_ACCESS_DENIED');
    if(data?.actorId!==authResult.data.user.id) throw new Error('AI_UNAUTHORIZED');
    return data;
  },
  claim:async(scope,capability,maximum)=>{
    const {data,error}=await admin.rpc('distrihub_ai_claim',{
      p_company_id:scope.companyId,p_branch_id:scope.branchId,p_actor_id:scope.actorId,p_capability:capability,p_reserve:maximum,
    });
    if(error) throw new Error(error.message);
    return data;
  },
  settle:async(id,result)=>{
    const {error}=await admin.rpc('distrihub_ai_settle',{p_request_id:id,p_state:result.state,p_actual:result.actual,
      p_input:result.input??null,p_output:result.output??null,p_result_count:result.count??null});
    if(error) throw new Error(error.message);
  },
  search:(accessToken,scope,query)=>searchAiStock(caller(accessToken),scope,query),
  quoteProducts:(accessToken,scope,ids)=>readAiQuoteProducts(caller(accessToken),scope,ids),
}));
