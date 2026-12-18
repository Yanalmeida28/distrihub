-- Draft only. No integration, webhook, credential, charge or automated sale is enabled.
-- A future trusted server adapter must register real provider usage after approval.
-- Test events are never inserted in this ledger.
CREATE TABLE atendimento_private.automation_usage_events (
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('openai','meta')),
  event_id text NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 200),
  occurred_at timestamptz NOT NULL,
  cost_basis text NOT NULL CHECK (cost_basis IN ('unknown','estimated','confirmed')),
  currency text CHECK (currency IN ('USD','BRL')),
  cost_amount numeric CHECK (cost_amount >= 0 AND cost_amount <= 1000000000),
  PRIMARY KEY(provider,event_id),
  FOREIGN KEY (branch_id,company_id) REFERENCES public.partner_branches(id,user_id) ON DELETE CASCADE,
  CHECK ((cost_basis='unknown' AND currency IS NULL AND cost_amount IS NULL)
    OR (cost_basis IN ('estimated','confirmed') AND currency IS NOT NULL AND cost_amount IS NOT NULL))
);
ALTER TABLE atendimento_private.automation_usage_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON atendimento_private.automation_usage_events FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX automation_usage_company_period ON atendimento_private.automation_usage_events(company_id,occurred_at DESC);

-- Read-only, owner-only, approved pilot scope. Different currencies and
-- confirmed vs estimated values are never added together. Missing prices
-- are reported as unpriced events, not zero-cost events.
CREATE FUNCTION public.distrihub_automation_usage(p_company uuid,p_branch uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  since_at timestamptz := now() - interval '30 days';
  end_at timestamptz := now();
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_company OR p_branch IS NULL THEN
    RAISE EXCEPTION 'AUTOMATION_USAGE_DENIED';
  END IF;
  IF NOT COALESCE((atendimento_private.workspace(p_company,p_branch,NULL,NULL,'pilot_access','{}'::jsonb)->>'enabled')::boolean,false) THEN
    RAISE EXCEPTION 'AUTOMATION_USAGE_DENIED';
  END IF;
  RETURN jsonb_build_object(
    'period_days',30,
    'from',since_at,
    'through',end_at,
    'pilot_messages',(SELECT count(*) FROM atendimento_private.messages
      WHERE company_id=p_company AND branch_id=p_branch AND external_id LIKE 'test:%' AND created_at>=since_at AND created_at<=end_at),
    'branch_usage', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY provider,cost_basis,currency),'[]'::jsonb) FROM (
      SELECT provider,cost_basis,currency,count(*) AS events,sum(cost_amount) AS amount
      FROM atendimento_private.automation_usage_events WHERE company_id=p_company AND branch_id=p_branch
        AND occurred_at>=since_at AND occurred_at<=end_at
      GROUP BY provider,cost_basis,currency
    ) a),
    'company_usage', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY provider,cost_basis,currency),'[]'::jsonb) FROM (
      SELECT provider,cost_basis,currency,count(*) AS events,sum(cost_amount) AS amount
      FROM atendimento_private.automation_usage_events WHERE company_id=p_company
        AND occurred_at>=since_at AND occurred_at<=end_at
      GROUP BY provider,cost_basis,currency
    ) a)
  );
END $$;
REVOKE ALL ON FUNCTION public.distrihub_automation_usage(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.distrihub_automation_usage(uuid,uuid) TO authenticated;
