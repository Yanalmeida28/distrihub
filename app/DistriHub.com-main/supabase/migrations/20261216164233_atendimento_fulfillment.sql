-- Explicit, branch-isolated pilot fulfillment. Commercial payment and stock
-- remain in the existing PDV transaction; this module never changes either.
CREATE SCHEMA picking_private;
REVOKE ALL ON SCHEMA picking_private FROM PUBLIC, anon, authenticated;
CREATE TABLE picking_private.jobs (
  sale_id uuid PRIMARY KEY REFERENCES public.partner_sales(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  stage text NOT NULL DEFAULT 'waiting' CHECK(stage IN ('waiting','picking','checking','ready','released')),
  revision integer NOT NULL DEFAULT 0,
  snapshot jsonb,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(branch_id) REFERENCES public.partner_branches(id) ON DELETE CASCADE
);
CREATE INDEX picking_jobs_scope ON picking_private.jobs(company_id,branch_id,created_at DESC,sale_id);
CREATE TABLE picking_private.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id uuid NOT NULL REFERENCES picking_private.jobs(sale_id) ON DELETE CASCADE,
  auth_user uuid NOT NULL, operator_id uuid,
  action text NOT NULL, revision integer NOT NULL,
  input jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE picking_private.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE picking_private.events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA picking_private FROM PUBLIC, anon, authenticated;

CREATE FUNCTION picking_private.paid(p_status text,p_payment text,p_method text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT COALESCE(p_status='concluida' AND (p_payment='pago' OR (p_payment='pendente' AND p_method='faturado')),false)
$$;
CREATE FUNCTION picking_private.display_state(p_stage text,p_status text,p_payment text,p_method text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN p_status IN ('cancelada','devolucao') OR p_payment='cancelado' THEN 'cancelled'
   WHEN NOT picking_private.paid(p_status,p_payment,p_method) THEN 'awaiting_payment'
   ELSE p_stage END
$$;
CREATE FUNCTION picking_private.authorize(p_company uuid,p_branch uuid,p_operator uuid,p_credential text)
RETURNS TABLE(actor_id uuid, actor_role text) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a record; plan jsonb;
BEGIN
 IF auth.uid() IS NULL OR p_company IS NULL OR p_branch IS NULL THEN RAISE EXCEPTION 'PICKING_DENIED'; END IF;
 SELECT * INTO STRICT a FROM public.resolve_partner_pdv_operator(
   CASE WHEN COALESCE(p_credential,'')='' THEN NULL ELSE p_operator END,p_credential,p_branch);
 IF a.company_id IS DISTINCT FROM p_company OR
   (a.salesperson_id IS NULL AND (auth.uid() IS DISTINCT FROM p_company OR p_operator IS NOT NULL OR COALESCE(p_credential,'')<>'')) OR
   (a.salesperson_id IS NOT NULL AND (a.branch_id IS DISTINCT FROM p_branch OR p_operator IS DISTINCT FROM a.salesperson_id)) OR
   NOT EXISTS(SELECT 1 FROM public.partner_branches WHERE id=p_branch AND user_id=p_company AND is_active) OR
   NOT EXISTS(SELECT 1 FROM atendimento_private.channels WHERE company_id=p_company AND branch_id=p_branch AND provider='test')
 THEN RAISE EXCEPTION 'PICKING_DENIED'; END IF;
 plan:=partner_subscription_private.state(p_company);
 IF NOT COALESCE((plan->>'can_access')::boolean,false) OR NOT COALESCE(plan->'features' ? 'pedidos',false)
 THEN RAISE EXCEPTION 'PICKING_DENIED'; END IF;
 PERFORM partner_subscription_private.require_collaborator_module('pedidos');
 PERFORM partner_subscription_private.require_operator_module('pedidos',a.salesperson_id);
 RETURN QUERY SELECT a.salesperson_id,a.role;
END $$;

CREATE FUNCTION picking_private.workspace(p_company uuid,p_branch uuid,p_operator uuid,p_credential text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor record; sale public.partner_sales; j picking_private.jobs; conversation atendimento_private.conversations;
 target uuid; expected integer; qty integer; updated jsonb; rows jsonb; term text; request_filter text; page integer;
BEGIN
 SELECT * INTO STRICT actor FROM picking_private.authorize(p_company,p_branch,p_operator,p_credential);
 IF p_action='lookup' THEN
   PERFORM partner_subscription_private.require_collaborator_module('atendimento');
   PERFORM partner_subscription_private.require_operator_module('atendimento',actor.actor_id);
   term:=left(trim(COALESCE(p_input->>'search','')),100);
   IF length(term)<2 THEN RETURN '[]'::jsonb; END IF;
   SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.name,q.id),'[]'::jsonb) INTO rows FROM (
     SELECT id,name,sku,barcode,stock,control_stock,is_service,sale_price,wholesale_price,premium_price
     FROM public.partner_products WHERE user_id=p_company AND branch_id=p_branch
       AND strpos(lower(name||' '||COALESCE(sku,'')||' '||COALESCE(barcode,'')),lower(term))>0
     ORDER BY name,id LIMIT 30
   ) q;
   RETURN rows;
 END IF;
 IF p_action='list' THEN
   request_filter:=COALESCE(p_input->>'filter','active');
   IF request_filter NOT IN ('active','waiting','awaiting_payment','picking','checking','ready','released','cancelled','all') THEN RAISE EXCEPTION 'PICKING_FILTER'; END IF;
   page:=COALESCE((p_input->>'page')::integer,0);
   IF page NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'PICKING_PAGE'; END IF;
   SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.sale_id),'[]'::jsonb) INTO rows FROM (
     SELECT j2.sale_id,s.sale_number,s.customer_name,s.delivery_type,
       picking_private.display_state(j2.stage,s.status,s.payment_status,s.payment_method) AS state,
       j2.revision,j2.items,j2.created_at,j2.updated_at
     FROM picking_private.jobs j2 JOIN public.partner_sales s ON s.id=j2.sale_id AND s.user_id=j2.company_id AND s.branch_id=j2.branch_id
     WHERE j2.company_id=p_company AND j2.branch_id=p_branch
       AND CASE request_filter WHEN 'all' THEN true WHEN 'active' THEN picking_private.display_state(j2.stage,s.status,s.payment_status,s.payment_method) NOT IN ('released','cancelled')
         ELSE picking_private.display_state(j2.stage,s.status,s.payment_status,s.payment_method)=request_filter END
     ORDER BY j2.created_at DESC,j2.sale_id LIMIT 51 OFFSET page*50
   ) q;
   RETURN rows;
 END IF;
 target:=(p_input->>'saleId')::uuid;
 SELECT * INTO sale FROM public.partner_sales WHERE id=target AND user_id=p_company AND branch_id=p_branch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PICKING_ORDER_NOT_FOUND'; END IF;
 IF p_action='enqueue' THEN
   IF COALESCE(actor.actor_role,'') NOT IN ('administrador','gerente','caixa','vendedor','atendente') THEN RAISE EXCEPTION 'PICKING_DENIED'; END IF;
   IF p_input ? 'conversationId' THEN
     PERFORM partner_subscription_private.require_collaborator_module('atendimento');
     PERFORM partner_subscription_private.require_operator_module('atendimento',actor.actor_id);
     SELECT * INTO conversation FROM atendimento_private.conversations WHERE id=(p_input->>'conversationId')::uuid
       AND company_id=p_company AND branch_id=p_branch AND state='active'
       AND assignee IS NOT DISTINCT FROM actor.actor_id AND assigned_owner=(actor.actor_id IS NULL)
       AND customer_id IS NOT NULL AND customer_id=sale.customer_id;
     IF NOT FOUND THEN RAISE EXCEPTION 'PICKING_CONVERSATION_DENIED'; END IF;
   END IF;
   IF sale.status<>'pre_venda' AND NOT picking_private.paid(sale.status,sale.payment_status,sale.payment_method) THEN RAISE EXCEPTION 'PICKING_ORDER_INVALID'; END IF;
   IF sale.delivery_status IN ('em_rota','entregue') THEN RAISE EXCEPTION 'PICKING_ORDER_INVALID'; END IF;
   IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(sale.items) x JOIN public.partner_products p ON p.id=(x->>'product_id')::uuid
     AND p.user_id=p_company AND p.branch_id=p_branch WHERE p.is_service IS DISTINCT FROM true) THEN RAISE EXCEPTION 'PICKING_NO_PRODUCTS'; END IF;
   INSERT INTO picking_private.jobs(sale_id,company_id,branch_id) VALUES(target,p_company,p_branch) ON CONFLICT(sale_id) DO NOTHING;
   IF FOUND THEN INSERT INTO picking_private.events(sale_id,auth_user,operator_id,action,revision) VALUES(target,auth.uid(),actor.actor_id,'enqueue',0); END IF;
   SELECT * INTO STRICT j FROM picking_private.jobs WHERE sale_id=target AND company_id=p_company AND branch_id=p_branch;
   RETURN jsonb_build_object('state',picking_private.display_state(j.stage,sale.status,sale.payment_status,sale.payment_method),'revision',j.revision);
 END IF;
 IF COALESCE(actor.actor_role,'') NOT IN ('administrador','gerente','caixa','vendedor','atendente','logistica') THEN RAISE EXCEPTION 'PICKING_DENIED'; END IF;
 SELECT * INTO j FROM picking_private.jobs WHERE sale_id=target AND company_id=p_company AND branch_id=p_branch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PICKING_ORDER_NOT_FOUND'; END IF;
 IF NOT picking_private.paid(sale.status,sale.payment_status,sale.payment_method) THEN RAISE EXCEPTION 'PICKING_PAYMENT_REQUIRED'; END IF;
 expected:=(p_input->>'revision')::integer;
 IF expected IS DISTINCT FROM j.revision THEN RAISE EXCEPTION 'PICKING_STALE'; END IF;
 IF j.stage<>'waiting' AND j.snapshot IS DISTINCT FROM sale.items THEN RAISE EXCEPTION 'PICKING_ORDER_CHANGED'; END IF;
 IF p_action='start' AND j.stage='waiting' THEN
   -- Every sold product must still belong to the same branch. Aggregate
   -- duplicate line items; services do not physically enter picking.
   IF EXISTS (SELECT 1 FROM jsonb_array_elements(sale.items) x
     WHERE NOT EXISTS(SELECT 1 FROM public.partner_products p WHERE p.id=(x->>'product_id')::uuid AND p.user_id=p_company AND p.branch_id=p_branch))
   THEN RAISE EXCEPTION 'PICKING_PRODUCT_UNAVAILABLE'; END IF;
   SELECT COALESCE(jsonb_agg(jsonb_build_object('id',q.id,'name',q.name,'sku',q.sku,'barcode',q.barcode,'quantity',q.quantity,'checked',0) ORDER BY q.name,q.id),'[]'::jsonb)
     INTO updated FROM (SELECT p.id,p.name,p.sku,p.barcode,SUM((x->>'quantity')::integer)::integer quantity
     FROM jsonb_array_elements(sale.items) x JOIN public.partner_products p ON p.id=(x->>'product_id')::uuid
     WHERE p.user_id=p_company AND p.branch_id=p_branch AND p.is_service IS DISTINCT FROM true GROUP BY p.id,p.name,p.sku,p.barcode) q;
   IF jsonb_array_length(updated)=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(updated) x WHERE (x->>'quantity')::integer<=0) THEN RAISE EXCEPTION 'PICKING_NO_PRODUCTS'; END IF;
   j.stage:='picking'; j.snapshot:=sale.items; j.items:=updated;
 ELSIF p_action='set_count' AND j.stage='picking' THEN
   qty:=(p_input->>'quantity')::integer;
   IF qty IS NULL OR qty<0 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(j.items) x WHERE x->>'id'=p_input->>'productId' AND qty<=(x->>'quantity')::integer)
   THEN RAISE EXCEPTION 'PICKING_INVALID_QUANTITY'; END IF;
   SELECT jsonb_agg(CASE WHEN x.value->>'id'=p_input->>'productId' THEN jsonb_set(x.value,'{checked}',to_jsonb(qty)) ELSE x.value END ORDER BY x.ord)
     INTO j.items FROM jsonb_array_elements(j.items) WITH ORDINALITY x(value,ord);
 ELSIF p_action='check' AND j.stage='picking' THEN
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(j.items) x WHERE (x->>'checked')::integer<>(x->>'quantity')::integer) THEN RAISE EXCEPTION 'PICKING_INCOMPLETE'; END IF;
   j.stage:='checking';
 ELSIF p_action='reopen' AND j.stage='checking' THEN j.stage:='picking';
 ELSIF p_action='ready' AND j.stage='checking' THEN j.stage:='ready';
 ELSIF p_action='release' AND j.stage='ready' THEN j.stage:='released';
 ELSE RAISE EXCEPTION 'PICKING_INVALID_TRANSITION'; END IF;
 UPDATE picking_private.jobs SET stage=j.stage,snapshot=j.snapshot,items=j.items,revision=revision+1,updated_at=now() WHERE sale_id=target RETURNING * INTO j;
 INSERT INTO picking_private.events(sale_id,auth_user,operator_id,action,revision,input)
 VALUES(target,auth.uid(),actor.actor_id,p_action,j.revision,CASE WHEN p_action='set_count' THEN jsonb_build_object('productId',p_input->>'productId','quantity',qty) ELSE '{}'::jsonb END);
 RETURN jsonb_build_object('state',j.stage,'revision',j.revision,'items',j.items);
END $$;

CREATE FUNCTION public.pilot_order_workspace(p_company uuid,p_branch uuid,p_operator uuid,p_credential text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT picking_private.workspace(p_company,p_branch,p_operator,p_credential,p_action,p_input);
$$;
REVOKE ALL ON FUNCTION public.pilot_order_workspace(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pilot_order_workspace(uuid,uuid,uuid,text,text,jsonb) TO authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA picking_private FROM PUBLIC,anon,authenticated;

-- Only explicitly enqueued sales are guarded; normal PDV sales and the
-- existing stock/reservation and financial flows are untouched.
CREATE FUNCTION picking_private.guard_delivery() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j picking_private.jobs;
BEGIN
 IF NEW.delivery_status IS DISTINCT FROM OLD.delivery_status AND NEW.delivery_status IN ('em_rota','entregue') THEN
   SELECT * INTO j FROM picking_private.jobs WHERE sale_id=NEW.id AND company_id=NEW.user_id AND branch_id=NEW.branch_id;
   IF FOUND AND (j.stage<>'released' OR j.snapshot IS DISTINCT FROM NEW.items OR NOT picking_private.paid(NEW.status,NEW.payment_status,NEW.payment_method)) THEN
     RAISE EXCEPTION 'Pedido aguardando liberação na central de separação.';
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION picking_private.guard_delivery() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER picking_guard_expediting BEFORE UPDATE OF delivery_status ON public.partner_sales
FOR EACH ROW EXECUTE FUNCTION picking_private.guard_delivery();
