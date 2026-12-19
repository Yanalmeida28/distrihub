BEGIN;
SET LOCAL lock_timeout = '3s';

-- Keep the existing company, branch, subscription and uploader requirements.
-- The reference check must not depend on the caller's visibility of customer rows.
CREATE OR REPLACE FUNCTION partner_cadastros_private.can_delete_customer_file(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT CASE
    WHEN partner_cadastros_private.can_access_customer_file(p_path, true) THEN
      NOT EXISTS (
        SELECT 1
        FROM public.partner_customers AS customer
        WHERE customer.photo_url = p_path
      )
    ELSE false
  END;
$function$;

REVOKE ALL ON FUNCTION partner_cadastros_private.can_delete_customer_file(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION partner_cadastros_private.can_delete_customer_file(text)
  TO authenticated;

ALTER POLICY customer_photo_delete_unlinked ON storage.objects
  USING (
    bucket_id = 'customer-photos'
    AND partner_cadastros_private.can_delete_customer_file(storage.objects.name)
  );

-- Legacy gateway RPC: retain server access, but do not accept payment status
-- assertions from a browser. Current subscription and ERP RPCs are unchanged.
REVOKE EXECUTE ON FUNCTION public.record_payment_transaction(uuid,numeric,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_transaction(uuid,numeric,text,text,text)
  TO service_role;

COMMIT;
