BEGIN;
SET LOCAL lock_timeout = '3s';

-- Keep the full snapshot available to installed clients during rollout.
DO $migration$
DECLARE
  source text := pg_get_functiondef('public.read_partner_cash_register(uuid,uuid,text)'::regprocedure);
  result_marker text := 'RETURN jsonb_build_object(''sessions'',v_sessions';
  sale_payload text := 'jsonb_agg(to_jsonb(ps) ORDER BY ps.created_at DESC)';
BEGIN
  IF strpos(source, result_marker) = 0 OR strpos(source, sale_payload) = 0 THEN
    RAISE EXCEPTION 'Contrato do relatório do Caixa não encontrado.';
  END IF;
  source := replace(source, 'public.read_partner_cash_register(', 'public.read_partner_cash_summary(');
  source := replace(source, sale_payload, 'jsonb_agg(to_jsonb(ps) - ''items'' ORDER BY ps.created_at DESC)');
  source := replace(source, result_marker, 'RETURN jsonb_build_object(''items_separate'',true,''sessions'',v_sessions');
  EXECUTE source;
END
$migration$;

REVOKE ALL ON FUNCTION public.read_partner_cash_summary(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_cash_summary(uuid,uuid,text) TO authenticated;

CREATE FUNCTION public.read_partner_cash_report_items(
  p_branch_id uuid, p_salesperson_id uuid, p_pin text, p_cash_session_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  op record;
  actor uuid;
  cash public.partner_cash_sessions%ROWTYPE;
  can_manage boolean;
BEGIN
  PERFORM partner_subscription_private.require_operator_module('caixa',p_salesperson_id);
  PERFORM partner_subscription_private.require_actor('caixa');
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;

  SELECT * INTO op FROM public.resolve_partner_pdv_operator(p_salesperson_id,p_pin,p_branch_id);
  IF op.role IS NULL OR op.role NOT IN ('administrador','gerente','caixa','vendedor') THEN
    RAISE EXCEPTION 'Sem permissão para acessar o caixa';
  END IF;
  actor := COALESCE(op.salesperson_id,op.company_id);
  can_manage := op.role IN ('administrador','gerente');

  SELECT * INTO cash FROM public.partner_cash_sessions
  WHERE id=p_cash_session_id AND user_id=op.company_id AND branch_id=p_branch_id;
  IF NOT FOUND OR NOT (can_manage OR cash.actor_key=actor OR cash.closed_at IS NULL OR EXISTS (
    SELECT 1 FROM public.partner_cash_movements m WHERE m.session_id=cash.id AND m.performed_by=actor
  )) THEN
    RAISE EXCEPTION 'Caixa indisponível nesta filial.';
  END IF;

  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'items',s.items)), '[]'::jsonb)
    FROM public.partner_sales s
    WHERE s.user_id=op.company_id AND s.branch_id=p_branch_id AND EXISTS (
      SELECT 1 FROM public.partner_cash_movements m WHERE m.session_id=cash.id AND m.sale_id=s.id
      AND m.kind='venda' AND (can_manage OR cash.actor_key=actor OR m.performed_by=actor)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.read_partner_cash_report_items(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_cash_report_items(uuid,uuid,text,uuid) TO authenticated;

COMMIT;
