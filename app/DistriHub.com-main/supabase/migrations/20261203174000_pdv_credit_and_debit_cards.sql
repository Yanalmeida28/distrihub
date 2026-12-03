BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.partner_cash_movements
  DROP CONSTRAINT partner_cash_movements_payment_method_check,
  ADD CONSTRAINT partner_cash_movements_payment_method_check CHECK (
    payment_method IN ('dinheiro', 'pix', 'cartao', 'cartao_credito', 'cartao_debito', 'faturado', 'credito_rma')
  ) NOT VALID;

ALTER TABLE public.rma_requests_v2
  DROP CONSTRAINT rma_requests_v2_refund_method_check,
  ADD CONSTRAINT rma_requests_v2_refund_method_check CHECK (
    refund_method IN ('dinheiro', 'pix', 'cartao', 'cartao_credito', 'cartao_debito')
  ) NOT VALID;

-- Keep the existing authorization, idempotency and stock/cash transaction.
DO $migration$
DECLARE
  target regprocedure;
  definition text;
  updated text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.execute_partner_sale_mutation(uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure,
    'partner_cash_supervision_private.execute_partner_sale_mutation(uuid,uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure,
    'partner_cash_private.execute_partner_sale_mutation(uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure,
    'partner_history_private.execute_cancel(uuid,text,uuid,text,uuid,uuid,text,jsonb,numeric,text,text,text,uuid,text,text,text,text,uuid,numeric,jsonb)'::regprocedure,
    'public.record_partner_cash_refund(uuid,uuid,text,uuid,uuid,numeric,text,uuid,text,uuid,text)'::regprocedure,
    'partner_cash_supervision_private.record_partner_cash_refund(uuid,uuid,text,uuid,uuid,numeric,text,uuid,text,uuid,text)'::regprocedure,
    'partner_rma_private.record_cash_refund(uuid,uuid,text,uuid,uuid,numeric,text,uuid,text,uuid,text)'::regprocedure,
    'public.record_partner_rma_refund(uuid,numeric,text,text,uuid,uuid,text)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(target);
    updated := regexp_replace(definition, $match$NOT IN \('dinheiro', *'pix', *'cartao'$match$,
      $methods$NOT IN ('dinheiro','pix','cartao','cartao_credito','cartao_debito'$methods$, 'g');
    IF updated = definition THEN
      RAISE EXCEPTION 'Não foi possível ampliar as formas de pagamento em %', target;
    END IF;
    updated := replace(updated, 'jsonb_array_length(v_payments)>4', 'jsonb_array_length(v_payments)>6');
    updated := replace(updated, 'jsonb_array_length(v_payments)>3', 'jsonb_array_length(v_payments)>5');
    updated := replace(updated, 'Informe duas ou tres formas de pagamento', 'Confira a quantidade de formas de pagamento');
    EXECUTE updated;
  END LOOP;

  definition := pg_get_functiondef('partner_cash_private.totals(uuid)'::regprocedure);
  IF strpos(definition, 'SELECT jsonb_build_object(') = 0 THEN
    RAISE EXCEPTION 'Não foi possível localizar os totais do caixa';
  END IF;
  EXECUTE replace(definition, 'SELECT jsonb_build_object(', $totals$
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'cartao_credito', sum(amount * CASE WHEN kind IN ('estorno', 'devolucao') THEN -1 ELSE 1 END)
        FILTER (WHERE payment_method = 'cartao_credito'),
      'cartao_debito', sum(amount * CASE WHEN kind IN ('estorno', 'devolucao') THEN -1 ELSE 1 END)
        FILTER (WHERE payment_method = 'cartao_debito')
    )) || jsonb_build_object($totals$);
END
$migration$;

COMMIT;
