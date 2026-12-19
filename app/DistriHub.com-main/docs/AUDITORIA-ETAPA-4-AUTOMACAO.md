# Auditoria — etapa 4: automação do atendimento

## Escopo e estado
- Preparação independente da produção. Nenhuma ativação de canais, alteração de estoque, captura de pagamento, envio de mensagens reais ou chamada à OpenAI/Meta.
- A configuração do assistente, o recebimento/envio simulado e a separação utilizam as RPCs existentes. Os clientes e pedidos usados na nova suíte de regressão são exclusivamente sintéticos e vivem em PGlite.
- O teste integrado atravessa configuração, entrada da conversa, atribuição, vínculo do cliente, consulta de produto, preparação de orçamento idempotente, envio simulado idempotente, inclusão na fila, bloqueio sem pagamento e separação/conferência/liberação.
- A pré-venda é criada como fixture e a confirmação do pagamento é representada por alteração da fixture; **não** é um teste de criação/reserva no PDV nem de um gateway real.

## Monitoramento
- Proprietário, em filial piloto: últimos 30 dias, mensagens de teste da filial e registros externos por filial e empresa, separados por provedor, moeda e natureza do custo (estimado, confirmado ou não apurado).
- O livro-razão privado tem RLS, unicidade de evento por provedor, restrição de empresa/filial e valores não negativos. Não guarda texto de mensagens, telefone, credenciais nem dados bancários. Nenhum papel cliente ou serviço recebe permissão de gravação; a integração futura precisará de um escritor dedicado e restrito.
- Não converte moedas, não presume tarifas, não contabiliza mensagens de teste como consumo de provedores e não representa ausência de registros como custo zero.
- A consulta é somente leitura, usa o gate piloto existente e nunca retorna informações de outra empresa. Nenhum polling foi adicionado.

## Pendências antes de ativar produção
1. Revisar/validar CI, testar em homologação, verificar ausência de conflitos com as etapas anteriores, fazer backup e aprovar explicitamente a migration e a publicação.
2. Autorizar e configurar a integração oficial do WhatsApp e a conta/API de IA em ambiente de homologação. Credenciais exclusivamente no servidor.
3. Implementar transporte oficial, verificação de webhooks, deduplicação e filas, limites de consumo por empresa, permissões de ferramentas, handoff humano, rastreabilidade de falhas, desligamento imediato e escritor restrito de eventos reais com preços verificados e conciliação. Não usar custos de exemplo como dados reais.
4. Validar ponta a ponta com dados isolados e usuários autorizados; liberar somente nas duas filiais piloto após autorização. Cobrança online, venda automática, reserva e disparo de campanhas são entregas separadas, não ativadas por esta mudança.
