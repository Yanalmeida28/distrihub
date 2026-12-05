BEGIN;
SET LOCAL lock_timeout = '3s';

DO $migration$
DECLARE
  definition text;
  profile_source text := 'IF existing.user_id<>operator.company_id';
  profile_target text := 'IF desired.branch_id IS DISTINCT FROM existing.branch_id AND';
  legacy_marker text := 'IF v_operator.branch_id IS NULL THEN';
BEGIN
  definition := pg_get_functiondef('partner_cadastros_private.update_customer_profile(uuid,jsonb,uuid,text,uuid)'::regprocedure);
  IF strpos(definition, profile_source) = 0 OR strpos(definition, profile_target) = 0 THEN
    RAISE EXCEPTION 'Validação de filial do cadastro de clientes não localizada.';
  END IF;
  definition := replace(definition, profile_source, $source$
 IF operator.salesperson_id IS NOT NULL AND existing.branch_id IS NOT NULL
   AND NOT partner_access_private.has_branch(operator.salesperson_id, operator.company_id, existing.branch_id)
 THEN RAISE EXCEPTION 'Cliente de outra empresa ou filial.'; END IF;
 $source$ || profile_source);
  definition := replace(definition, profile_target, $target$
 IF operator.salesperson_id IS NOT NULL AND desired.branch_id IS NOT NULL
   AND desired.branch_id IS DISTINCT FROM existing.branch_id
   AND NOT partner_access_private.has_branch(operator.salesperson_id, operator.company_id, desired.branch_id)
 THEN RAISE EXCEPTION 'Filial do cliente não autorizada.'; END IF;
 $target$ || profile_target);
  EXECUTE definition;

  definition := pg_get_functiondef('public.execute_partner_customer_mutation(uuid,text,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,numeric,boolean)'::regprocedure);
  IF strpos(definition, legacy_marker) = 0 THEN
    RAISE EXCEPTION 'Validação de filial da rotina anterior de clientes não localizada.';
  END IF;
  definition := replace(definition, legacy_marker, $legacy$
  IF v_operator.salesperson_id IS NOT NULL AND (
    (v_existing_branch_id IS NOT NULL AND NOT partner_access_private.has_branch(v_operator.salesperson_id, v_operator.company_id, v_existing_branch_id))
    OR (v_operator.branch_id IS NOT NULL AND NOT partner_access_private.has_branch(v_operator.salesperson_id, v_operator.company_id, v_operator.branch_id))
  ) THEN RAISE EXCEPTION 'Acesso negado a filial do cliente.'; END IF;
  $legacy$ || legacy_marker);
  EXECUTE definition;
END
$migration$;

COMMIT;
