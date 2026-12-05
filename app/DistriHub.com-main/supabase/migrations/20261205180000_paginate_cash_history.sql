BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS partner_cash_sessions_branch_page
  ON public.partner_cash_sessions(user_id,branch_id,opened_at DESC,id DESC);

CREATE FUNCTION partner_cash_private.report_scope(uuid,uuid,text)
RETURNS TABLE(company uuid, actor uuid, operator_role text) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op record;
BEGIN
  PERFORM partner_subscription_private.require_operator_module('caixa',$2);
  PERFORM partner_subscription_private.require_actor('caixa');
  SELECT * INTO op FROM public.resolve_partner_pdv_operator($2,$3,$1);
  IF op.role IS NULL OR op.role NOT IN ('administrador','gerente','caixa','vendedor')
    OR NOT EXISTS (SELECT 1 FROM public.partner_branches b WHERE b.id=$1 AND b.user_id=op.company_id)
  THEN RAISE EXCEPTION 'Filial ou permissão de caixa inválida.' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT op.company_id,COALESCE(op.salesperson_id,op.company_id),op.role;
END;
$$;

CREATE FUNCTION partner_cash_private.report_session_json(s public.partner_cash_sessions, full_report boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE WHEN full_report THEN to_jsonb(s) || jsonb_build_object('history_complete',true)
  ELSE jsonb_build_object('id',s.id,'branch_id',s.branch_id,'actor_key',s.actor_key,
    'operator_id',s.operator_id,'operator_name',s.operator_name,'opened_at',s.opened_at,
    'closed_at',s.closed_at,'history_complete',false) END
$$;

REVOKE ALL ON FUNCTION partner_cash_private.report_scope(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION partner_cash_private.report_session_json(public.partner_cash_sessions,boolean) FROM PUBLIC,anon,authenticated;

-- Operational balances and civil-day totals are independent of history pagination.
CREATE FUNCTION public.read_partner_cash_summary(
  p_branch_id uuid,p_salesperson_id uuid,p_pin text,p_day_start timestamptz,p_day_end timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  op record;
  manage boolean;
BEGIN
  SELECT * INTO op FROM partner_cash_private.report_scope(p_branch_id,p_salesperson_id,p_pin);
  manage := op.operator_role IN ('administrador','gerente');
  IF p_day_start IS NULL OR p_day_end IS NULL OR NOT isfinite(p_day_start) OR NOT isfinite(p_day_end)
    OR p_day_end <= p_day_start OR p_day_end-p_day_start > interval '26 hours'
  THEN RAISE EXCEPTION 'Período do caixa inválido.'; END IF;

  RETURN jsonb_build_object(
    'history_paged',true,'actor_key',op.actor,'can_manage',manage,
    'can_view_overview',op.operator_role='administrador',
    'operator_only',partner_cash_private.checkout_requires_own_cash(op.company,op.actor),
    'sessions',(SELECT COALESCE(jsonb_agg(partner_cash_private.report_session_json(s,manage OR s.actor_key=op.actor)
      ORDER BY s.opened_at DESC,s.id DESC),'[]'::jsonb)
      FROM public.partner_cash_sessions s WHERE s.user_id=op.company AND s.branch_id=p_branch_id AND s.closed_at IS NULL),
    'movements',(SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.created_at DESC,m.id DESC),'[]'::jsonb)
      FROM public.partner_cash_movements m JOIN public.partner_cash_sessions s ON s.id=m.session_id
      WHERE s.user_id=op.company AND s.branch_id=p_branch_id AND s.closed_at IS NULL
      AND (manage OR s.actor_key=op.actor OR m.performed_by=op.actor)),
    'day_totals',(SELECT COALESCE(jsonb_object_agg(d.actor_key,d.amount),'{}'::jsonb) FROM (
      SELECT s.actor_key,sum(CASE WHEN m.kind='venda' THEN 1 ELSE -1 END * round(m.amount,2)) amount
      FROM public.partner_cash_movements m JOIN public.partner_cash_sessions s ON s.id=m.session_id
      WHERE s.user_id=op.company AND s.branch_id=p_branch_id
      AND m.created_at>=p_day_start AND m.created_at<p_day_end
      AND m.kind IN ('venda','estorno','devolucao')
      AND m.payment_method IN ('dinheiro','pix','cartao','cartao_credito','cartao_debito','faturado','credito_rma')
      AND (manage OR s.actor_key=op.actor)
      GROUP BY s.actor_key
    ) d),
    'closed_count',CASE WHEN op.operator_role='administrador' THEN (
      SELECT count(*) FROM public.partner_cash_sessions s WHERE s.user_id=op.company AND s.branch_id=p_branch_id AND s.closed_at IS NOT NULL
    ) ELSE 0 END,
    'operators',CASE WHEN op.operator_role='administrador' THEN (
      SELECT COALESCE(jsonb_object_agg(o.actor_key,o.operator_name),'{}'::jsonb) FROM (
        SELECT DISTINCT ON (s.actor_key) s.actor_key,s.operator_name FROM public.partner_cash_sessions s
        WHERE s.user_id=op.company AND s.branch_id=p_branch_id ORDER BY s.actor_key,s.opened_at DESC,s.id DESC
      ) o
    ) ELSE '{}'::jsonb END
  );
END;
$$;

CREATE FUNCTION public.read_partner_cash_history_page(
  p_branch_id uuid,p_salesperson_id uuid,p_pin text,p_status text,p_actor uuid,p_offset integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  op record;
  manage boolean;
BEGIN
  SELECT * INTO op FROM partner_cash_private.report_scope(p_branch_id,p_salesperson_id,p_pin);
  manage := op.operator_role IN ('administrador','gerente');
  IF p_status IS NULL OR p_status NOT IN ('fechados','todos') OR p_offset IS NULL OR p_offset<0
  THEN RAISE EXCEPTION 'Página do caixa inválida.'; END IF;

  RETURN (
    WITH visible AS MATERIALIZED (
      SELECT s.id,s.opened_at FROM public.partner_cash_sessions s WHERE s.user_id=op.company AND s.branch_id=p_branch_id
      AND (p_status='todos' OR s.closed_at IS NOT NULL)
      AND (p_actor IS NULL OR s.actor_key=p_actor)
      AND (manage OR s.actor_key=op.actor OR s.closed_at IS NULL OR EXISTS (
        SELECT 1 FROM public.partner_cash_movements m WHERE m.session_id=s.id AND m.performed_by=op.actor))
    ), page AS (
      SELECT id,opened_at FROM visible ORDER BY opened_at DESC,id DESC LIMIT 25 OFFSET p_offset
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM visible),
      'sessions',COALESCE(jsonb_agg(
        partner_cash_private.report_session_json(s,manage OR s.actor_key=op.actor)
        || CASE WHEN (manage OR s.actor_key=op.actor) AND s.closed_at IS NOT NULL AND s.closing_totals IS NULL
          THEN jsonb_build_object('closing_totals',partner_cash_private.totals(s.id)) ELSE '{}'::jsonb END
        ORDER BY page.opened_at DESC,page.id DESC),'[]'::jsonb))
    FROM page JOIN public.partner_cash_sessions s ON s.id=page.id
  );
END;
$$;

CREATE FUNCTION public.read_partner_cash_history_report(
  p_branch_id uuid,p_salesperson_id uuid,p_pin text,p_cash_session_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  op record;
  drawer public.partner_cash_sessions%ROWTYPE;
  full_report boolean;
  visible_movements jsonb;
BEGIN
  SELECT * INTO op FROM partner_cash_private.report_scope(p_branch_id,p_salesperson_id,p_pin);
  SELECT s.* INTO drawer FROM public.partner_cash_sessions s
    WHERE s.id=p_cash_session_id AND s.user_id=op.company AND s.branch_id=p_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Caixa indisponível nesta filial.' USING ERRCODE='42501'; END IF;
  full_report := op.operator_role IN ('administrador','gerente') OR drawer.actor_key=op.actor;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.created_at DESC,m.id DESC),'[]'::jsonb)
  INTO visible_movements FROM public.partner_cash_movements m
  WHERE m.session_id=drawer.id AND (full_report OR m.performed_by=op.actor);
  IF NOT full_report AND drawer.closed_at IS NOT NULL AND visible_movements='[]'::jsonb
  THEN RAISE EXCEPTION 'Caixa indisponível nesta filial.' USING ERRCODE='42501'; END IF;

  RETURN jsonb_build_object('session',partner_cash_private.report_session_json(drawer,full_report),
    'movements',visible_movements,
    'sales',(SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.created_at DESC,s.id DESC),'[]'::jsonb)
      FROM public.partner_sales s WHERE s.user_id=op.company AND s.branch_id=p_branch_id
      AND EXISTS (SELECT 1 FROM public.partner_cash_movements m
        WHERE m.session_id=drawer.id AND m.sale_id=s.id AND m.kind='venda' AND (full_report OR m.performed_by=op.actor))));
END;
$$;

REVOKE ALL ON FUNCTION public.read_partner_cash_summary(uuid,uuid,text,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.read_partner_cash_history_page(uuid,uuid,text,text,uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.read_partner_cash_history_report(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_cash_summary(uuid,uuid,text,timestamptz,timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_cash_history_page(uuid,uuid,text,text,uuid,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_cash_history_report(uuid,uuid,text,uuid) TO authenticated;

COMMIT;
