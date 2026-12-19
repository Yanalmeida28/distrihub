BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Small relations confirmed by the maintenance audit. These indexes only
-- support lookups; constraints, policies, records and RPCs remain unchanged.
CREATE INDEX IF NOT EXISTS stg3_customer_conversation_audit_idx
  ON atendimento_private.audit (conversation_id);
CREATE INDEX IF NOT EXISTS stg3_conversations_customer_company_idx
  ON atendimento_private.conversations (customer_id, company_id);
CREATE INDEX IF NOT EXISTS stg3_operator_cash_requirements_operator_idx
  ON partner_cash_private.operator_cash_requirements (operator_id);
CREATE INDEX IF NOT EXISTS stg3_service_schedules_branch_idx
  ON partner_operations_private.service_schedules (branch_id);
CREATE INDEX IF NOT EXISTS stg3_picking_events_sale_idx
  ON picking_private.events (sale_id);
CREATE INDEX IF NOT EXISTS stg3_picking_jobs_branch_idx
  ON picking_private.jobs (branch_id);
CREATE INDEX IF NOT EXISTS stg3_price_list_items_branch_idx
  ON public.partner_price_list_items (branch_id);
CREATE INDEX IF NOT EXISTS stg3_price_list_items_product_idx
  ON public.partner_price_list_items (product_id);

-- Avoid duplicating the channels primary key (company_id, branch_id).
-- Messages and price list items already have leading indexes on conversation_id
-- and price_list_id, respectively. Review additional composite indexes with
-- measured real workload before adding their write and storage overhead.

COMMIT;
