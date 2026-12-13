# Validação do DistriHub IA

A Central começa desativada por empresa. O Super Admin pode habilitar o acesso local e definir o limite mensal de consultas. O proprietário confirma a senha e opera na filial selecionada. O histórico registra a operação, o resultado e a data da consulta. O orçamento é uma prévia calculada com preços e estoque atuais.

## Homologação

1. Aplicar a migração `20261213194721_distrihub_ai_runtime.sql` a um projeto Supabase de homologação e publicar a Edge Function `distrihub-ai` no mesmo projeto. A função valida a sessão pelo Supabase Auth e confirma o acesso à empresa e à filial no banco.
2. Manter `DISTRIHUB_AI_ENABLED=false`. Para uma origem de homologação adicional, configurar `DISTRIHUB_AI_ORIGIN` na Edge Function. Usar a origem exata, incluindo protocolo.
3. Com um Super Admin e contas de teste de duas empresas, conferir ativação, limites, confirmação do proprietário, isolamento por filial, pesquisa de estoque e preço, prévia de orçamento e paginação do histórico. Conferir que a sessão de operador com PIN fica sem acesso à Central.
4. Confirmar que o PDV, os pedidos e o caixa continuam operando no ambiente de homologação. Conferir que a prévia de orçamento mantém os saldos de estoque e caixa.
5. Executar `npm ci`, `npm ci --prefix supabase/tests`, `npm test`, `npm run typecheck`, `npm run lint -- --max-warnings 0` e `npm run build`. Para a Edge Function, executar `deno check supabase/functions/distrihub-ai/index.ts` e `deno test supabase/functions/_shared/distrihubAiHandler.test.ts`.

## Ativação futura da OpenAI

A chave deve ser cadastrada como segredo da Edge Function. O adaptador também exige `DISTRIHUB_AI_MODEL`, `DISTRIHUB_AI_INPUT_MICROUSD_PER_MILLION`, `DISTRIHUB_AI_OUTPUT_MICROUSD_PER_MILLION` e `DISTRIHUB_AI_ENABLED=true`. Os valores de tarifa são inteiros em milionésimos de dólar por milhão de tokens. Os orçamentos mensais global e por empresa precisam ser positivos. Esta versão mantém a integração externa desativada na interface e prepara o caminho no servidor. WhatsApp e Telegram permanecem desativados.
