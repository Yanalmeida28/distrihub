BEGIN;

-- Keep the existing RPC as the authority for access and operational data.
CREATE FUNCTION public.get_partner_pdv_snapshot(
  p_branch_id uuid,
  p_operational boolean,
  p_known_sales uuid[],
  p_known_invoices uuid[],
  p_products_revision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  snapshot jsonb;
  catalog_revision text;
BEGIN
  snapshot := public.get_partner_pdv_snapshot(p_branch_id, p_operational, p_known_sales, p_known_invoices);
  IF p_operational IS DISTINCT FROM true THEN RETURN snapshot; END IF;

  -- Sort by product ID so equivalent snapshots produce the same revision.
  SELECT pg_catalog.md5(COALESCE(pg_catalog.jsonb_agg(product ORDER BY product->>'id'), '[]'::jsonb)::text)
  INTO catalog_revision
  FROM pg_catalog.jsonb_array_elements(snapshot->'products') AS catalog(product);

  snapshot := snapshot || pg_catalog.jsonb_build_object('products_revision', catalog_revision);
  IF p_products_revision = catalog_revision THEN
    RETURN snapshot - 'products';
  END IF;
  RETURN snapshot;
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_partner_pdv_snapshot(uuid,boolean,uuid[],uuid[],text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_partner_pdv_snapshot(uuid,boolean,uuid[],uuid[],text) TO authenticated;

COMMIT;
