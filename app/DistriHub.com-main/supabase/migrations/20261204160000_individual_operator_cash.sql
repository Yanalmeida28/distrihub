BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE partner_cash_private.operator_cash_requirements (
  company_id uuid NOT NULL REFERENCES public.partner_profiles(id) ON DELETE CASCADE,
  operator_id uuid NOT NULL REFERENCES public.partner_salespeople(id) ON DELETE CASCADE,
  PRIMARY KEY (company_id, operator_id)
);
ALTER TABLE partner_cash_private.operator_cash_requirements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE partner_cash_private.operator_cash_requirements FROM PUBLIC, anon, authenticated;

CREATE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid, p_operator_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT partner_cash_private.checkout_requires_own_cash(p_company_id) OR EXISTS (
    SELECT 1 FROM partner_cash_private.operator_cash_requirements
    WHERE company_id = p_company_id AND operator_id = p_operator_id
  )
$$;
REVOKE ALL ON FUNCTION partner_cash_private.checkout_requires_own_cash(uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.set_partner_individual_operator_cash(
  p_operator_id uuid, p_enabled boolean, p_owner_password text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE company uuid := auth.uid();
BEGIN
  IF company IS NULL OR p_operator_id IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'Selecione um colaborador para configurar o caixa.';
  END IF;
  PERFORM partner_subscription_private.require_actor('caixa');
  PERFORM partner_subscription_private.require_access(company, 'caixa');
  IF NOT partner_owner_private.verify(p_owner_password) THEN
    RETURN jsonb_build_object('saved', false, 'message', 'Confirme a senha da Área do proprietário.');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.partner_salespeople
    WHERE user_id = company AND id = p_operator_id AND (active OR NOT p_enabled)
  ) THEN
    RAISE EXCEPTION 'Colaborador indisponível nesta conta.';
  END IF;

  IF p_enabled THEN
    INSERT INTO partner_cash_private.operator_cash_requirements (company_id, operator_id)
    VALUES (company, p_operator_id) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM partner_cash_private.operator_cash_requirements
    WHERE company_id = company AND operator_id = p_operator_id;
  END IF;
  RETURN jsonb_build_object('saved', true, 'operator_id', p_operator_id, 'operator_only', p_enabled);
END;
$$;
REVOKE ALL ON FUNCTION public.set_partner_individual_operator_cash(uuid,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_partner_individual_operator_cash(uuid,boolean,text) TO authenticated;

DO $migration$
DECLARE
  definition text;
  marker text;
BEGIN
  definition := pg_get_functiondef('public.execute_partner_sale_mutation(uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure);
  marker := '(actor_key=v_actor OR NOT partner_cash_private.checkout_requires_own_cash(op.company_id))';
  IF strpos(definition, marker) = 0 THEN RAISE EXCEPTION 'Seleção de caixa do PDV não localizada.'; END IF;
  EXECUTE replace(definition, marker, $normal$(actor_key=v_actor OR (
    NOT partner_cash_private.checkout_requires_own_cash(op.company_id, v_actor)
    AND NOT partner_cash_private.checkout_requires_own_cash(op.company_id, actor_key)))$normal$);

  definition := pg_get_functiondef('partner_cash_supervision_private.execute_partner_sale_mutation(uuid,uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure);
  marker := '(actor_key=COALESCE(op.salesperson_id,op.company_id) OR NOT partner_cash_private.checkout_requires_own_cash(op.company_id))';
  IF strpos(definition, marker) = 0 THEN RAISE EXCEPTION 'Seleção de caixa supervisionado não localizada.'; END IF;
  EXECUTE replace(definition, marker, $supervised$(actor_key=COALESCE(op.salesperson_id,op.company_id) OR (
    NOT partner_cash_private.checkout_requires_own_cash(op.company_id, COALESCE(op.salesperson_id,op.company_id))
    AND NOT partner_cash_private.checkout_requires_own_cash(op.company_id, actor_key)))$supervised$);

  definition := pg_get_functiondef('public.read_partner_checkout_cash(uuid,uuid,text,text)'::regprocedure);
  marker := 's.branch_id=p_branch_id AND s.closed_at IS NULL;';
  IF strpos(definition, marker) = 0 THEN RAISE EXCEPTION 'Consulta de caixa do PDV não localizada.'; END IF;
  definition := replace(definition, marker, $checkout$s.branch_id=p_branch_id AND s.closed_at IS NULL
    AND (s.actor_key=COALESCE(op.salesperson_id,op.company_id) OR (
         NOT partner_cash_private.checkout_requires_own_cash(op.company_id, COALESCE(op.salesperson_id,op.company_id))
         AND NOT partner_cash_private.checkout_requires_own_cash(op.company_id, s.actor_key)));$checkout$);
  EXECUTE replace(definition, 'CASE WHEN partner_cash_private.checkout_requires_own_cash(op.company_id)',
    'CASE WHEN partner_cash_private.checkout_requires_own_cash(op.company_id, COALESCE(op.salesperson_id,op.company_id))');

  definition := pg_get_functiondef('public.read_partner_cash_register(uuid,uuid,text)'::regprocedure);
  marker := '''operator_only'',partner_cash_private.checkout_requires_own_cash(op.company_id),';
  IF strpos(definition, marker) = 0 THEN RAISE EXCEPTION 'Relatório de caixas não localizado.'; END IF;
  EXECUTE replace(definition, marker, $report$
    'operator_only',partner_cash_private.checkout_requires_own_cash(op.company_id, v_actor),
    'operator_only_company',partner_cash_private.checkout_requires_own_cash(op.company_id),
    'operator_only_ids',CASE WHEN op.role IN ('administrador','gerente') THEN (
      SELECT COALESCE(jsonb_agg(operator_id), '[]'::jsonb)
      FROM partner_cash_private.operator_cash_requirements WHERE company_id = op.company_id
    ) ELSE '[]'::jsonb END,$report$);
END
$migration$;

COMMIT;
