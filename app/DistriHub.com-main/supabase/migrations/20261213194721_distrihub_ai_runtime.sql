BEGIN;
CREATE SCHEMA distrihub_ai;
REVOKE ALL ON SCHEMA distrihub_ai FROM PUBLIC, anon, authenticated;

CREATE TABLE distrihub_ai.company_settings (
  company_id uuid PRIMARY KEY REFERENCES public.partner_profiles(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  monthly_request_limit integer NOT NULL DEFAULT 0 CHECK (monthly_request_limit BETWEEN 0 AND 1000000),
  monthly_budget_microusd bigint NOT NULL DEFAULT 0 CHECK (monthly_budget_microusd BETWEEN 0 AND 1000000000000),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE distrihub_ai.global_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  monthly_budget_microusd bigint NOT NULL DEFAULT 0 CHECK (monthly_budget_microusd BETWEEN 0 AND 1000000000000)
);
INSERT INTO distrihub_ai.global_settings DEFAULT VALUES;
CREATE TABLE distrihub_ai.owner_access (
  token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES public.partner_profiles(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (actor_id, session_id)
);
CREATE INDEX ON distrihub_ai.owner_access (expires_at);

CREATE TABLE distrihub_ai.request_ledger (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES distrihub_ai.company_settings(company_id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  capability text NOT NULL CHECK (capability IN ('stock_read','price_read','quote_draft','assistant')),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','completed','failed','uncertain')),
  reserved_microusd bigint NOT NULL CHECK (reserved_microusd BETWEEN 0 AND 1000000000000),
  actual_microusd bigint CHECK (actual_microusd BETWEEN 0 AND reserved_microusd),
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  result_count integer CHECK (result_count BETWEEN 0 AND 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX ON distrihub_ai.request_ledger (company_id, created_at DESC, request_id DESC);
CREATE INDEX ON distrihub_ai.request_ledger (created_at) WHERE reserved_microusd > 0;
ALTER TABLE distrihub_ai.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE distrihub_ai.global_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE distrihub_ai.owner_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE distrihub_ai.request_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA distrihub_ai FROM PUBLIC, anon, authenticated;

CREATE FUNCTION distrihub_ai.require_owner(p_branch_id uuid, p_token uuid, p_feature text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid := auth.uid();
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM distrihub_ai.owner_access a
    WHERE a.token=p_token AND a.actor_id=actor AND a.expires_at>now()
      AND a.session_id::text=auth.jwt()->>'session_id'
  ) OR EXISTS (SELECT 1 FROM public.partner_salespeople WHERE auth_user_id=actor) THEN
    RAISE EXCEPTION 'AI_OWNER_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.partner_branches WHERE id=p_branch_id AND user_id=actor AND is_active
  ) THEN RAISE EXCEPTION 'AI_BRANCH_UNAVAILABLE'; END IF;
  PERFORM partner_subscription_private.require_access(actor,p_feature);
  RETURN actor;
END;
$$;
REVOKE ALL ON FUNCTION distrihub_ai.require_owner(uuid,uuid,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.distrihub_ai_unlock(p_branch_id uuid, p_password text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid := auth.uid(); session_key uuid := nullif(auth.jwt()->>'session_id','')::uuid; access_token uuid;
BEGIN
  IF actor IS NULL OR session_key IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.partner_branches WHERE id=p_branch_id AND user_id=actor AND is_active
  ) OR EXISTS (SELECT 1 FROM public.partner_salespeople WHERE auth_user_id=actor) THEN
    RAISE EXCEPTION 'AI_OWNER_REQUIRED';
  END IF;
  PERFORM partner_subscription_private.require_access(actor,'pdv');
  -- Returning null preserves the existing rate-limit counter on bad passwords.
  IF NOT partner_owner_private.verify(p_password) THEN RETURN NULL; END IF;
  DELETE FROM distrihub_ai.owner_access WHERE expires_at <= now();
  INSERT INTO distrihub_ai.owner_access(actor_id,session_id,expires_at)
    VALUES(actor,session_key,now()+interval '15 minutes')
  ON CONFLICT(actor_id,session_id) DO UPDATE SET token=gen_random_uuid(), expires_at=excluded.expires_at
  RETURNING token INTO access_token;
  RETURN access_token;
END;
$$;

CREATE FUNCTION public.distrihub_ai_context(p_branch_id uuid, p_token uuid, p_capability text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; settings distrihub_ai.company_settings;
BEGIN
  IF p_capability IS NULL OR p_capability NOT IN ('settings','history','stock_read','price_read','quote_draft','assistant') THEN
    RAISE EXCEPTION 'AI_INVALID_INPUT';
  END IF;
  actor := distrihub_ai.require_owner(p_branch_id,p_token,CASE WHEN p_capability='quote_draft' THEN 'pedidos' ELSE 'pdv' END);
  SELECT * INTO settings FROM distrihub_ai.company_settings WHERE company_id=actor;
  IF p_capability NOT IN ('settings','history') AND NOT coalesce(settings.enabled,false) THEN RAISE EXCEPTION 'AI_DISABLED'; END IF;
  RETURN jsonb_build_object('companyId',actor,'actorId',actor,'branchId',p_branch_id,
    'enabled',coalesce(settings.enabled,false),'requestLimit',coalesce(settings.monthly_request_limit,0),
    'budgetMicrousd',coalesce(settings.monthly_budget_microusd,0));
END;
$$;

CREATE FUNCTION public.distrihub_ai_history(p_branch_id uuid, p_token uuid, p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid := distrihub_ai.require_owner(p_branch_id,p_token,'pdv'); cursor_time timestamptz;
BEGIN
  IF p_before IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM distrihub_ai.request_ledger
    WHERE request_id=p_before AND company_id=actor AND branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'AI_INVALID_INPUT'; END IF;
  END IF;
  RETURN jsonb_build_object(
    'entries', (SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY page.created_at DESC,page.request_id DESC),'[]')
      FROM (SELECT request_id, capability, state, result_count, created_at FROM distrihub_ai.request_ledger
        WHERE company_id=actor AND branch_id=p_branch_id AND (cursor_time IS NULL OR (created_at,request_id)<(cursor_time,p_before))
        ORDER BY created_at DESC,request_id DESC LIMIT 21) page),
    'monthRequests', (SELECT count(*) FROM distrihub_ai.request_ledger
      WHERE company_id=actor AND branch_id=p_branch_id AND created_at>=date_trunc('month',now(),'UTC'))
  );
END;
$$;

CREATE FUNCTION public.distrihub_ai_claim(p_company_id uuid, p_branch_id uuid, p_actor_id uuid, p_capability text, p_reserve bigint)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE settings distrihub_ai.company_settings; global_budget bigint; used bigint; spent numeric; global_spent numeric;
  period timestamptz := date_trunc('month',now(),'UTC'); new_id uuid;
BEGIN
  IF p_company_id IS DISTINCT FROM p_actor_id OR p_capability IS NULL OR p_reserve IS NULL
    OR p_capability NOT IN ('stock_read','price_read','quote_draft','assistant') OR p_reserve NOT BETWEEN 0 AND 1000000000000
    OR (p_capability='assistant') IS DISTINCT FROM (p_reserve>0) THEN RAISE EXCEPTION 'AI_INVALID_INPUT'; END IF;
  IF p_reserve>0 THEN
    SELECT monthly_budget_microusd INTO global_budget FROM distrihub_ai.global_settings WHERE singleton FOR UPDATE;
  END IF;
  SELECT * INTO settings FROM distrihub_ai.company_settings WHERE company_id=p_company_id FOR UPDATE;
  IF NOT FOUND OR NOT settings.enabled THEN RAISE EXCEPTION 'AI_DISABLED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.partner_branches WHERE id=p_branch_id AND user_id=p_company_id AND is_active)
    THEN RAISE EXCEPTION 'AI_BRANCH_UNAVAILABLE'; END IF;
  SELECT count(*),coalesce(sum(coalesce(actual_microusd,reserved_microusd)),0) INTO used,spent
    FROM distrihub_ai.request_ledger WHERE company_id=p_company_id AND created_at>=period;
  IF used>=settings.monthly_request_limit THEN RAISE EXCEPTION 'AI_QUOTA_UNAVAILABLE'; END IF;
  IF p_reserve>0 THEN
    SELECT coalesce(sum(coalesce(actual_microusd,reserved_microusd)),0) INTO global_spent
      FROM distrihub_ai.request_ledger WHERE created_at>=period AND reserved_microusd>0;
    IF spent+p_reserve>settings.monthly_budget_microusd OR global_spent+p_reserve>global_budget
      THEN RAISE EXCEPTION 'AI_QUOTA_UNAVAILABLE'; END IF;
  END IF;
  INSERT INTO distrihub_ai.request_ledger(company_id,actor_id,branch_id,capability,reserved_microusd)
    VALUES(p_company_id,p_actor_id,p_branch_id,p_capability,p_reserve) RETURNING request_id INTO new_id;
  RETURN new_id;
END;
$$;

CREATE FUNCTION public.distrihub_ai_settle(p_request_id uuid,p_state text,p_actual bigint,p_input bigint,p_output bigint,p_result_count integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('completed','failed','uncertain')
    OR (p_state='completed' AND p_actual IS NULL)
    OR (p_state='uncertain' AND p_actual IS NOT NULL) THEN RAISE EXCEPTION 'AI_INVALID_INPUT'; END IF;
  UPDATE distrihub_ai.request_ledger SET state=p_state,actual_microusd=p_actual,input_tokens=p_input,
    output_tokens=p_output,result_count=p_result_count,completed_at=now()
    WHERE request_id=p_request_id AND state='reserved'
      AND (p_state<>'failed' OR reserved_microusd=0);
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_RESERVATION_UNAVAILABLE'; END IF;
END;
$$;

CREATE FUNCTION public.distrihub_ai_admin()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE period timestamptz := date_trunc('month',now(),'UTC');
BEGIN
  IF auth.uid() IS NULL OR public.is_super_admin() IS NOT TRUE THEN RAISE EXCEPTION 'AI_UNAUTHORIZED'; END IF;
  RETURN jsonb_build_object(
    'budgetMicrousd',(SELECT monthly_budget_microusd FROM distrihub_ai.global_settings WHERE singleton),
    'companies',(SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') FROM distrihub_ai.company_settings s),
    'usage',(SELECT coalesce(jsonb_agg(to_jsonb(u)),'[]') FROM (
      SELECT company_id,count(*) AS requests,coalesce(sum(coalesce(actual_microusd,reserved_microusd)),0) AS charged_microusd,
        count(*) FILTER (WHERE state IN ('reserved','uncertain') AND reserved_microusd>0) AS pending_provider
      FROM distrihub_ai.request_ledger WHERE created_at>=period GROUP BY company_id
    ) u)
  );
END;
$$;

CREATE FUNCTION public.distrihub_ai_admin_save(p_company_id uuid,p_enabled boolean,p_request_limit integer,p_budget bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_super_admin() IS NOT TRUE THEN RAISE EXCEPTION 'AI_UNAUTHORIZED'; END IF;
  IF p_company_id IS NULL THEN
    UPDATE distrihub_ai.global_settings SET monthly_budget_microusd=p_budget WHERE singleton;
  ELSE
    INSERT INTO distrihub_ai.company_settings(company_id,enabled,monthly_request_limit,monthly_budget_microusd)
      VALUES(p_company_id,p_enabled,p_request_limit,p_budget)
    ON CONFLICT(company_id) DO UPDATE SET enabled=excluded.enabled,monthly_request_limit=excluded.monthly_request_limit,
      monthly_budget_microusd=excluded.monthly_budget_microusd,updated_at=now();
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.distrihub_ai_unlock(uuid,text),public.distrihub_ai_context(uuid,uuid,text),
  public.distrihub_ai_history(uuid,uuid,uuid), public.distrihub_ai_admin(),
  public.distrihub_ai_admin_save(uuid,boolean,integer,bigint),
  public.distrihub_ai_claim(uuid,uuid,uuid,text,bigint),public.distrihub_ai_settle(uuid,text,bigint,bigint,bigint,integer)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.distrihub_ai_unlock(uuid,text),public.distrihub_ai_context(uuid,uuid,text),
  public.distrihub_ai_history(uuid,uuid,uuid),public.distrihub_ai_admin(),
  public.distrihub_ai_admin_save(uuid,boolean,integer,bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.distrihub_ai_claim(uuid,uuid,uuid,text,bigint),
  public.distrihub_ai_settle(uuid,text,bigint,bigint,bigint,integer) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
