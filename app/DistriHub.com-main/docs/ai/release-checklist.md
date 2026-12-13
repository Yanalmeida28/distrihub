# DistriHub IA — bloqueios de publicação

Estado inicial obrigatório: DISTRIHUB_AI_ENABLED=false. Não configurar chave no frontend.
- Validar migração privada em banco de teste; nenhuma alteração no banco de produção sem revisão.
- Implementar autorização de proprietário no servidor, distinguindo sessão PIN; negar quando identidade não puder ser comprovada.
- Validar assinatura, empresa e filial antes de qualquer consulta.
- Implementar reserva atômica de orçamento e reconciliação de consumo.
- Conectar controles administrativos com autorização de super admin.
- Conectar interface ao endpoint; manter demonstração explicitamente identificada.
- Executar npm ci, npm run typecheck, npm run lint, npm test, npm run build e testes Deno das funções.
- Testar isolamento entre empresas, limite concorrente, integração desligada e regressão PDV.
- Não habilitar canais externos ou envio automático.
- Não publicar até aprovação dos testes e revisão da migração.
