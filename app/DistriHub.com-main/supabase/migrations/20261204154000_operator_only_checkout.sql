BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE partner_cash_private.operator_only_checkout (
  company_id uuid PRIMARY KEY REFERENCES public.partner_profiles(id) ON DELETE CASCADE
);
ALTER TABLE partner_cash_private.operator_only_checkout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE partner_cash_private.operator_only_checkout FROM PUBLIC, anon, authenticated;

CREATE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM partner_cash_private.operator_only_checkout WHERE company_id = p_company_id
  )
$$;
REVOKE ALL ON FUNCTION partner_cash_private.checkout_requires_own_cash(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.set_partner_operator_only_checkout(p_enabled boolean, p_owner_password text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE company uuid := auth.uid();
BEGIN
  IF company IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'Configuração de caixa inválida.';
  END IF;
  PERFORM partner_subscription_private.require_actor('caixa');
  PERFORM partner_subscription_private.require_access(company, 'caixa');
  IF NOT partner_owner_private.verify(p_owner_password) THEN
    RETURN jsonb_build_object('saved', false, 'message', 'Confirme a senha da Área do proprietário.');
  END IF;

  IF p_enabled THEN
    INSERT INTO partner_cash_private.operator_only_checkout (company_id) VALUES (company) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM partner_cash_private.operator_only_checkout WHERE company_id = company;
  END IF;
  RETURN jsonb_build_object('saved', true, 'operator_only', p_enabled);
END;
$$;
REVOKE ALL ON FUNCTION public.set_partner_operator_only_checkout(boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_partner_operator_only_checkout(boolean,text) TO authenticated;

DO $migration$
DECLARE
  definition text;
  marker text;
BEGIN
  definition := pg_get_functiondef('public.execute_partner_sale_mutation(uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure);
  marker := 'AND closed_at IS NULL ORDER BY (actor_key=v_actor)';
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION 'Seleção de caixa do PDV não localizada.';
  END IF;
  EXECUTE replace(definition, marker, $own$AND closed_at IS NULL
    AND (actor_key=v_actor OR NOT partner_cash_private.checkout_requires_own_cash(op.company_id))
    ORDER BY (actor_key=v_actor)$own$);

  definition := pg_get_functiondef('partner_cash_supervision_private.execute_partner_sale_mutation(uuid,uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure);
  marker := 'WHERE id=p_cash_session_id AND user_id=op.company_id AND branch_id=p_branch_id AND actor_key=v_actor AND closed_at IS NULL FOR UPDATE';
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION 'Seleção de caixa supervisionado do PDV não localizada.';
  END IF;
  EXECUTE replace(definition, marker, $supervised$WHERE id=p_cash_session_id AND user_id=op.company_id AND branch_id=p_branch_id AND actor_key=v_actor AND closed_at IS NULL
    AND (actor_key=COALESCE(op.salesperson_id,op.company_id) OR NOT partner_cash_private.checkout_requires_own_cash(op.company_id)) FOR UPDATE$supervised$);

  definition := pg_get_functiondef('public.read_partner_checkout_cash(uuid,uuid,text,text)'::regprocedure);
  marker := '''sessions'',available);';
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION 'Resposta da consulta de caixa do PDV não localizada.';
  END IF;
  EXECUTE replace(definition, marker, $checkout$'sessions',available)
    || CASE WHEN partner_cash_private.checkout_requires_own_cash(op.company_id)
       THEN '{"operator_only":true}'::jsonb ELSE '{}'::jsonb END;$checkout$);

  definition := pg_get_functiondef('public.read_partner_cash_register(uuid,uuid,text)'::regprocedure);
  marker := '''can_view_overview'',op.role = ''administrador'',';
  IF strpos(definition, marker) = 0 THEN
    RAISE EXCEPTION 'Resposta do relatório de caixas não localizada.';
  END IF;
  EXECUTE replace(definition, marker, $cash$'can_view_overview',op.role = 'administrador',
    'operator_only',partner_cash_private.checkout_requires_own_cash(op.company_id),$cash$);
END
$migration$;

COMMIT;
