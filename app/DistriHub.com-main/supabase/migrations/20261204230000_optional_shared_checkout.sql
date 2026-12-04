BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE partner_cash_private.shared_checkout (
  company_id uuid PRIMARY KEY REFERENCES public.partner_profiles(id) ON DELETE CASCADE
);
ALTER TABLE partner_cash_private.shared_checkout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE partner_cash_private.shared_checkout FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM partner_cash_private.shared_checkout WHERE company_id = p_company_id
  )
$$;

CREATE OR REPLACE FUNCTION partner_cash_private.checkout_requires_own_cash(p_company_id uuid, p_operator_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT partner_cash_private.checkout_requires_own_cash(p_company_id)
$$;

CREATE FUNCTION public.read_partner_shared_checkout() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE company uuid := auth.uid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.partner_profiles WHERE id = company)
    OR EXISTS (SELECT 1 FROM public.partner_salespeople WHERE auth_user_id = company) THEN
    RAISE EXCEPTION 'Somente o proprietário pode consultar esta configuração.' USING ERRCODE = '42501';
  END IF;
  RETURN NOT partner_cash_private.checkout_requires_own_cash(company);
END;
$$;

CREATE FUNCTION public.set_partner_shared_checkout(p_enabled boolean, p_owner_password text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE company uuid := auth.uid();
BEGIN
  -- Apply the same ownership check as the read endpoint before verifying credentials.
  PERFORM public.read_partner_shared_checkout();
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Selecione o modo de caixa.'; END IF;
  IF partner_owner_private.verify(p_owner_password) IS NOT TRUE THEN
    -- Returning NULL allows the existing password-attempt counters to persist.
    RETURN NULL;
  END IF;

  IF p_enabled THEN
    INSERT INTO partner_cash_private.shared_checkout (company_id) VALUES (company) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM partner_cash_private.shared_checkout WHERE company_id = company;
  END IF;
  RETURN p_enabled;
END;
$$;

REVOKE ALL ON FUNCTION public.read_partner_shared_checkout() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_partner_shared_checkout(boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_partner_shared_checkout() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_partner_shared_checkout(boolean,text) TO authenticated;

COMMIT;
