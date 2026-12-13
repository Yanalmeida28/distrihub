// Server-only adapter. Not an HTTP endpoint. Call only after authorization
// and atomic quota reservation have been implemented and verified.
export type AiResult = { text: string; inputTokens: number; outputTokens: number };
export async function requestOpenAi(question: string, fetcher: typeof fetch = fetch): Promise<AiResult> {
  if (Deno.env.get('DISTRIHUB_AI_ENABLED') !== 'true') throw new Error('AI_DISABLED');
  const key = Deno.env.get('OPENAI_API_KEY');
  const model = Deno.env.get('DISTRIHUB_AI_MODEL');
  if (!key || !model) throw new Error('AI_NOT_CONFIGURED');
  if (typeof question !== 'string' || !question.trim() || question.length > 2000) throw new Error('AI_INVALID_INPUT');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetcher('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model, store: false, max_output_tokens: 600,
        instructions: 'Você é o assistente DistriHub. Responda em português brasileiro. Não invente estoque, preços, dados empresariais ou ações realizadas. Nesta versão não há acesso ao ERP. Não solicite credenciais.',
        input: question.trim(),
      }),
    });
    if (!response.ok) throw new Error(response.status === 429 ? 'AI_RATE_LIMIT' : 'AI_PROVIDER_ERROR');
    const data = await response.json();
    if (data.status !== 'completed') throw new Error('AI_INCOMPLETE');
    const text = (Array.isArray(data.output) ? data.output : []).flatMap((item: {type?: string; content?: {type?: string; text?: string}[]}) =>
      item.type === 'message' && Array.isArray(item.content) ? item.content.filter(part => part.type === 'output_text' && typeof part.text === 'string').map(part => part.text) : []).join('\n').trim();
    const inputTokens = data.usage?.input_tokens;
    const outputTokens = data.usage?.output_tokens;
    if (!text || !Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0) throw new Error('AI_INVALID_RESPONSE');
    return { text, inputTokens, outputTokens };
  } finally {
    clearTimeout(timer);
  }
}
