CREATE FUNCTION public.record_missing_service_order_part_cost(
  p_order_id uuid,
  p_item_id uuid,
  p_unit_cost numeric,
  p_operator_id uuid,
  p_operator_pin text,
  p_owner_password text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target_order public.service_orders%ROWTYPE;
  item public.service_order_items%ROWTYPE;
  operator record;
  company uuid;
  actor_name text := 'Proprietário';
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado.';
  END IF;
  IF p_unit_cost IS NULL OR p_unit_cost NOT BETWEEN 0 AND 9999999.99
    OR p_unit_cost <> round(p_unit_cost, 2) THEN
    RAISE EXCEPTION 'Informe um custo unitário válido.';
  END IF;

  SELECT * INTO target_order FROM public.service_orders WHERE id = p_order_id;
  IF NOT FOUND OR target_order.branch_id IS NULL THEN
    RAISE EXCEPTION 'OS não autorizada.';
  END IF;
  company := partner_operations_private.authorize_branch(target_order.branch_id, 'os');
  IF target_order.user_id IS DISTINCT FROM company THEN
    RAISE EXCEPTION 'OS não autorizada.';
  END IF;

  IF p_operator_id IS NULL THEN
    IF auth.uid() IS DISTINCT FROM company THEN
      RAISE EXCEPTION 'Somente proprietário e administrador podem informar o custo.';
    END IF;
    IF NOT partner_owner_private.verify(p_owner_password) THEN
      -- A return commits the failed-attempt counter used by the owner's access.
      RETURN jsonb_build_object('saved', false, 'message', 'Senha da Área do proprietário incorreta ou acesso temporariamente bloqueado.');
    END IF;
  ELSE
    IF p_operator_pin IS NULL OR p_operator_pin = '' THEN
      RAISE EXCEPTION 'Confirme a sessão do administrador.';
    END IF;
    SELECT * INTO operator FROM public.resolve_partner_operator(p_operator_id, p_operator_pin, target_order.branch_id);
    IF operator.role IS DISTINCT FROM 'administrador'
      OR operator.company_id IS DISTINCT FROM company
      OR operator.salesperson_id IS DISTINCT FROM p_operator_id
      OR operator.branch_id IS DISTINCT FROM target_order.branch_id THEN
      RAISE EXCEPTION 'Somente proprietário e administrador podem informar o custo.';
    END IF;
    SELECT name INTO actor_name FROM public.partner_salespeople WHERE id = p_operator_id AND user_id = company;
  END IF;

  -- Use the same order lock as the workflow to serialize against cancellation.
  PERFORM 1 FROM public.service_orders
    WHERE id = p_order_id AND user_id = company AND branch_id = target_order.branch_id
      AND status <> 'cancelada' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A OS foi cancelada ou mudou de filial.';
  END IF;
  SELECT * INTO item FROM public.service_order_items
    WHERE id = p_item_id AND service_order_id = p_order_id AND user_id = company
      AND branch_id = target_order.branch_id FOR UPDATE;
  IF NOT FOUND OR item.product_id IS NOT NULL OR item.stock_consumed IS TRUE THEN
    RAISE EXCEPTION 'Selecione uma peça avulsa desta OS.';
  END IF;

  IF item.manual_cost_recorded THEN
    IF item.unit_cost IS DISTINCT FROM p_unit_cost THEN
      RAISE EXCEPTION 'O custo desta peça já foi registrado. Recarregue os detalhes da OS.';
    END IF;
  ELSE
    UPDATE public.service_order_items
      SET unit_cost = p_unit_cost, manual_cost_recorded = true
      WHERE id = item.id RETURNING * INTO item;

    INSERT INTO public.partner_audit_logs (id, user_id, actor_name, actor_role, action, entity_type, entity_id, details)
    VALUES ('audit-' || gen_random_uuid()::text, company, coalesce(actor_name, 'Administrador'), 'administrador',
      'Custo de peça avulsa registrado', 'service_order', p_order_id::text,
      format('Peça %s (%s), custo unitário: %s', item.product_name, item.id, item.unit_cost));
  END IF;

  RETURN jsonb_build_object('saved', true, 'item_id', item.id, 'unit_cost', item.unit_cost);
END;
$$;

REVOKE ALL ON FUNCTION public.record_missing_service_order_part_cost(uuid, uuid, numeric, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_missing_service_order_part_cost(uuid, uuid, numeric, uuid, text, text)
  TO authenticated;
