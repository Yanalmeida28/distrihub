BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.partner_sales IN SHARE ROW EXCLUSIVE MODE;

CREATE SCHEMA partner_stock_reservation_private;
REVOKE ALL ON SCHEMA partner_stock_reservation_private FROM PUBLIC, anon, authenticated;

CREATE TABLE partner_stock_reservation_private.reservations (
  sale_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES public.partner_products(id) ON DELETE RESTRICT,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (sale_id, product_id)
);
CREATE INDEX ON partner_stock_reservation_private.reservations (product_id);
ALTER TABLE partner_stock_reservation_private.reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE partner_stock_reservation_private.reservations FROM PUBLIC, anon, authenticated;

CREATE FUNCTION partner_stock_reservation_private.reconcile(
  p_sale_id uuid, p_company_id uuid, p_branch_id uuid, p_items jsonb, p_allow_partial boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  requested record;
  product public.partner_products%ROWTYPE;
  desired integer;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) item
    WHERE item->>'product_id' IS NULL OR coalesce(item->>'quantity', '') !~ '^[1-9][0-9]*$'
  ) THEN
    RAISE EXCEPTION 'Itens inválidos para reserva de estoque.';
  END IF;

  FOR requested IN
    WITH desired_items AS (
      SELECT (item->>'product_id')::uuid AS product_id, sum((item->>'quantity')::integer)::integer AS quantity
      FROM jsonb_array_elements(p_items) item
      GROUP BY 1
    ), existing AS (
      SELECT r.product_id, r.quantity
      FROM partner_stock_reservation_private.reservations r
      WHERE r.sale_id = p_sale_id
    )
    SELECT product_id, coalesce(desired_items.quantity, 0) AS needed,
      coalesce(existing.quantity, 0) AS held
    FROM desired_items FULL JOIN existing USING (product_id)
    ORDER BY product_id
  LOOP
    SELECT p.* INTO product FROM public.partner_products p
    WHERE p.id = requested.product_id AND p.user_id = p_company_id AND p.branch_id = p_branch_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produto indisponível nesta filial para reserva de estoque.';
    END IF;

    desired := CASE WHEN product.is_service IS TRUE OR product.control_stock IS FALSE THEN 0 ELSE requested.needed END;
    IF desired > requested.held AND desired - requested.held > product.stock THEN
      IF NOT p_allow_partial THEN
        RAISE EXCEPTION 'Estoque insuficiente para reservar o produto "%".', product.name;
      END IF;
      desired := requested.held + greatest(product.stock, 0);
    END IF;

    IF desired = requested.held THEN CONTINUE; END IF;
    UPDATE public.partner_products
    SET stock = stock + requested.held - desired, updated_at = now()
    WHERE id = product.id;

    IF desired > 0 THEN
      INSERT INTO partner_stock_reservation_private.reservations(sale_id, product_id, quantity)
      VALUES (p_sale_id, product.id, desired)
      ON CONFLICT (sale_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity;
    ELSE
      DELETE FROM partner_stock_reservation_private.reservations
      WHERE sale_id = p_sale_id AND product_id = product.id;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION partner_stock_reservation_private.reconcile(uuid, uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION partner_stock_reservation_private.sync_sale()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'pre_venda' THEN
      PERFORM partner_stock_reservation_private.reconcile(OLD.id, OLD.user_id, OLD.branch_id, '[]'::jsonb);
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'pre_venda' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
      RAISE EXCEPTION 'Não é permitido transferir um pedido em aberto para outra filial ou empresa.';
    END IF;
    IF NEW.status = 'concluida' AND EXISTS (
      SELECT 1 FROM partner_stock_reservation_private.reservations WHERE sale_id = OLD.id
    ) THEN
      RAISE EXCEPTION 'Finalize o pedido pela operação de venda para consumir sua reserva.';
    END IF;
    IF NEW.status IS DISTINCT FROM 'pre_venda' THEN
      PERFORM partner_stock_reservation_private.reconcile(OLD.id, OLD.user_id, OLD.branch_id, '[]'::jsonb);
      RETURN NEW;
    END IF;
    IF NEW.items IS NOT DISTINCT FROM OLD.items THEN RETURN NEW; END IF;
  END IF;

  IF NEW.status = 'pre_venda' THEN
    PERFORM partner_stock_reservation_private.reconcile(NEW.id, NEW.user_id, NEW.branch_id, NEW.items);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION partner_stock_reservation_private.sync_sale() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER reserve_open_pdv_stock
AFTER INSERT OR UPDATE OF id, user_id, branch_id, status, items OR DELETE ON public.partner_sales
FOR EACH ROW EXECUTE FUNCTION partner_stock_reservation_private.sync_sale();

CREATE FUNCTION partner_stock_reservation_private.guard_reserved_product()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
      OR NEW.control_stock IS DISTINCT FROM OLD.control_stock OR NEW.is_service IS DISTINCT FROM OLD.is_service) AND EXISTS (
    SELECT 1 FROM partner_stock_reservation_private.reservations WHERE product_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'Conclua ou exclua os pedidos em aberto antes de transferir o produto ou alterar seu controle de estoque.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION partner_stock_reservation_private.guard_reserved_product() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_reserved_product
BEFORE UPDATE OF user_id, branch_id, control_stock, is_service ON public.partner_products
FOR EACH ROW EXECUTE FUNCTION partner_stock_reservation_private.guard_reserved_product();

-- Finalization already records the physical sale. Make the reserved units
-- available to that same transaction just before its existing stock checks.
DO $migration$
DECLARE
  signature regprocedure := 'partner_cash_private.execute_partner_sale_mutation(uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure;
  anchor text := 'v_should_decrement := p_status=''concluida'' AND (v_existing_user IS NULL OR v_old_status=''pre_venda'');';
  definition text := pg_get_functiondef(signature);
BEGIN
  IF (length(definition) - length(replace(definition, anchor, ''))) <> length(anchor) THEN
    RAISE EXCEPTION 'Não foi possível identificar o ponto de baixa de estoque do PDV.';
  END IF;
  EXECUTE replace(definition, anchor, anchor || $release$
  IF v_should_decrement AND v_old_status = 'pre_venda' THEN
    PERFORM partner_stock_reservation_private.reconcile(v_target_id, v_company_id, p_branch_id, '[]'::jsonb);
  END IF;
$release$);
END;
$migration$;

-- Existing orders get priority by creation time. When historical demand
-- exceeds stock, hold the units that exist and leave the shortage for review.
DO $backfill$
DECLARE
  existing_sale record;
BEGIN
  FOR existing_sale IN
    SELECT id, user_id, branch_id, items FROM public.partner_sales
    WHERE status = 'pre_venda'
    ORDER BY created_at NULLS LAST, id
  LOOP
    PERFORM partner_stock_reservation_private.reconcile(
      existing_sale.id, existing_sale.user_id, existing_sale.branch_id, existing_sale.items, true
    );
  END LOOP;
END;
$backfill$;

COMMIT;
