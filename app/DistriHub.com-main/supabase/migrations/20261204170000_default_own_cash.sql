BEGIN;
SET LOCAL lock_timeout = '3s';

-- All checkout paths use the operator's own drawer. Keep the policy functions
-- so existing public checkout and report RPCs retain their response contract.
CREATE OR REPLACE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT true
$$;

CREATE OR REPLACE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid, p_operator_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT true
$$;

REVOKE EXECUTE ON FUNCTION public.set_partner_operator_only_checkout(boolean,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_partner_individual_operator_cash(uuid,boolean,text) FROM PUBLIC, anon, authenticated;

COMMIT;
