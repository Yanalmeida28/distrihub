ALTER TABLE public.service_order_items
  ADD COLUMN manual_cost_recorded boolean NOT NULL DEFAULT false;

-- Keep the existing authorization, idempotency and stock handling of the OS RPC.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.create_service_order_once(uuid,jsonb)'::regprocedure);
  marker text := 'INSERT INTO public.service_order_items(service_order_id,user_id,product_id,branch_id,product_name,quantity,unit_cost,unit_price,stock_consumed)';
  manual_values text := 'VALUES(p_request_id,company,NULL,branch,btrim(item->>''name''),qty,0,price,false);';
  manual_insert text;
BEGIN
  SELECT marker || match[1] || manual_values INTO manual_insert
  FROM regexp_matches(
    definition,
    'stock_consumed\)([[:space:]]+)VALUES\(p_request_id,company,NULL,branch,btrim\(item->>''name''\),qty,0,price,false\);'
  ) AS match;
  IF manual_insert IS NULL OR strpos(definition, manual_insert) = 0 THEN
    RAISE EXCEPTION 'Não foi possível localizar o registro da peça manual na criação da OS.';
  END IF;
  EXECUTE replace(definition, manual_insert, $replacement$
   IF item ? 'unit_cost' AND (
     jsonb_typeof(item->'unit_cost') IS DISTINCT FROM 'number'
     OR (item->>'unit_cost')::numeric NOT BETWEEN 0 AND 9999999.99
     OR (item->>'unit_cost')::numeric <> round((item->>'unit_cost')::numeric, 2)
   ) THEN
     RAISE EXCEPTION 'Informe um custo unitário válido para a peça manual.';
   END IF;
   INSERT INTO public.service_order_items(
     service_order_id,user_id,product_id,branch_id,product_name,quantity,unit_cost,unit_price,stock_consumed,manual_cost_recorded
   ) VALUES(
     p_request_id,company,NULL,branch,btrim(item->>'name'),qty,coalesce((item->>'unit_cost')::numeric,0),price,false,item ? 'unit_cost'
   );
  $replacement$);
END
$migration$;
