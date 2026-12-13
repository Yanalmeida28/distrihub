// Integration contract. Only a trusted server may supply these dependencies.
// No provider call is possible until authorization and quota reservation succeed.
export type AiScope = { companyId:string; branchId:string; actorId:string };
export type AiUsage = { text:string; inputTokens:number; outputTokens:number };
export type AiDependencies = {
 authorize: () => Promise<AiScope>;
 reserve: (scope:AiScope) => Promise<string>;
 provider: (question:string) => Promise<AiUsage>;
 complete: (reservation:string, usage:AiUsage) => Promise<void>;
 uncertain: (reservation:string) => Promise<void>;
};
export async function runAuthorizedAssistant(question:string, deps:AiDependencies) {
 if(typeof question!=='string'||!question.trim()||question.length>2000) throw new Error('AI_INVALID_INPUT');
 const scope=await deps.authorize();
 if(!scope.companyId||!scope.branchId||!scope.actorId) throw new Error('AI_UNAUTHORIZED');
 const reservation=await deps.reserve(scope);
 if(!reservation) throw new Error('AI_QUOTA_UNAVAILABLE');
 try {
   const result=await deps.provider(question.trim());
   if(!result.text||!Number.isSafeInteger(result.inputTokens)||result.inputTokens<0||!Number.isSafeInteger(result.outputTokens)||result.outputTokens<0) throw new Error('AI_INVALID_RESPONSE');
   await deps.complete(reservation,result);
   return {text:result.text};
 } catch(error) {
   // Preserve reserved budget when the provider may have charged.
   await deps.uncertain(reservation);
   throw error;
 }
}
// Production dependencies must implement verified owner identity, branch scope,
// subscription entitlement and atomic budget accounting. Do not expose this
// helper as an endpoint with mock dependencies.
