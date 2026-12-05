BEGIN;
SET LOCAL lock_timeout = '3s';

DO $migration$
DECLARE
  definition text;
  marker text;
  module_start text := E'\nBEGIN\n';
BEGIN
  definition := pg_get_functiondef('public.execute_partner_salesperson_mutation(uuid,text,text,numeric,text,text,boolean,uuid,uuid,text,text)'::regprocedure);
  IF strpos(definition, module_start) = 0 OR strpos(definition, 'SELECT sp.user_id, sp.role') = 0
    OR strpos(definition, 'WHERE sp.id = v_target_id;') = 0
    OR strpos(definition, 'IF p_new_pin IS NOT NULL THEN') = 0
    OR strpos(definition, 'RETURN v_result;') = 0 THEN
    RAISE EXCEPTION 'Contrato de alteração de colaborador não localizado.';
  END IF;
  definition := replace(definition, module_start, $modules$
BEGIN
  PERFORM partner_subscription_private.require_collaborator_module('administrativo');
  PERFORM partner_subscription_private.require_operator_module('administrativo',p_operator_id);
$modules$);
  definition := replace(definition, 'v_existing_role text;', 'v_existing_role text; v_source_branch uuid;');
  definition := replace(definition, 'SELECT sp.user_id, sp.role', 'SELECT sp.user_id, sp.role, sp.branch_id');
  definition := replace(definition, 'INTO v_existing_user_id, v_existing_role', 'INTO v_existing_user_id, v_existing_role, v_source_branch');
  definition := replace(definition, 'WHERE sp.id = v_target_id;', 'WHERE sp.id = v_target_id FOR UPDATE;');
  definition := replace(definition, 'IF p_new_pin IS NOT NULL THEN', $guard$
  IF v_operator.salesperson_id IS NOT NULL AND (
    (v_existing_user_id IS NOT NULL AND NOT partner_access_private.has_branch(v_operator.salesperson_id,v_operator.company_id,v_source_branch))
    OR NOT partner_access_private.has_branch(v_operator.salesperson_id,v_operator.company_id,p_branch_id)
  ) THEN RAISE EXCEPTION 'Acesso negado à filial do colaborador.' USING ERRCODE='42501'; END IF;
  IF p_new_pin IS NOT NULL THEN$guard$);
  EXECUTE replace(definition, 'RETURN v_result;', 'v_result.pin := NULL; v_result.pin_hash := NULL; RETURN v_result;');

  definition := pg_get_functiondef('public.execute_partner_salesperson_delete(uuid,text,uuid)'::regprocedure);
  marker := 'IF v_target.id = v_operator.salesperson_id THEN';
  IF strpos(definition, module_start) = 0 OR strpos(definition, marker) = 0 OR strpos(definition, 'SELECT id, user_id, name, role INTO v_target') = 0
    OR strpos(definition, 'WHERE id = p_salesperson_id AND user_id = v_operator.company_id;') = 0 THEN
    RAISE EXCEPTION 'Contrato de exclusão de colaborador não localizado.';
  END IF;
  definition := replace(definition, module_start, $modules$
BEGIN
  PERFORM partner_subscription_private.require_collaborator_module('administrativo');
  PERFORM partner_subscription_private.require_operator_module('administrativo',p_operator_id);
$modules$);
  definition := replace(definition, 'SELECT id, user_id, name, role INTO v_target', 'SELECT id, user_id, name, role, branch_id INTO v_target');
  definition := replace(definition, E'INTO v_target\n  FROM public.partner_salespeople WHERE id = p_salesperson_id AND user_id = v_operator.company_id;',
    E'INTO v_target\n  FROM public.partner_salespeople WHERE id = p_salesperson_id AND user_id = v_operator.company_id FOR UPDATE;');
  EXECUTE replace(definition, marker, $guard$
  IF v_operator.salesperson_id IS NOT NULL
    AND NOT partner_access_private.has_branch(v_operator.salesperson_id,v_operator.company_id,v_target.branch_id)
  THEN RAISE EXCEPTION 'Acesso negado à filial do colaborador.' USING ERRCODE='42501'; END IF;
  IF v_target.id = v_operator.salesperson_id THEN$guard$);

  definition := pg_get_functiondef('public.set_partner_salesperson_pin(uuid,text)'::regprocedure);
  marker := 'IF v_target.role = ''administrador'' THEN';
  IF strpos(definition, marker) = 0 OR strpos(definition, 'AND COALESCE(sp.active, true) = true;') = 0 THEN
    RAISE EXCEPTION 'Contrato de alteração de PIN não localizado.';
  END IF;
  definition := regexp_replace(definition, '(WHERE sp.id = p_salesperson_id[^;]*);', '\1 FOR UPDATE;', 'g');
  EXECUTE replace(definition, marker, $guard$
    IF NOT partner_access_private.has_branch(v_actor.id,v_actor.user_id,v_target.branch_id)
    THEN RAISE EXCEPTION 'Acesso negado à filial do colaborador.' USING ERRCODE='42501'; END IF;
    IF v_target.role = 'administrador' THEN$guard$);

  definition := pg_get_functiondef('public.update_partner_salesperson_access(uuid,text,text,numeric,text,text,boolean,uuid,uuid,text,text,text[])'::regprocedure);
  marker := 'PERFORM public.execute_partner_salesperson_mutation(';
  IF strpos(definition, marker) = 0 OR strpos(definition, 'RETURN result;') = 0 THEN
    RAISE EXCEPTION 'Contrato de gestão de módulos não localizado.';
  END IF;
  definition := replace(definition, marker, $guard$
 IF p_operator_id IS NOT NULL THEN
  SELECT * INTO result FROM public.partner_salespeople WHERE id=p_salesperson_id AND user_id=auth.uid() FOR UPDATE;
  IF result.blocked_modules IS DISTINCT FROM p_blocked_modules THEN
   RAISE EXCEPTION 'Entre na Área do proprietário para alterar os módulos da equipe.' USING ERRCODE='42501';
  END IF;
 END IF;
 PERFORM public.execute_partner_salesperson_mutation($guard$);
  EXECUTE replace(definition, 'RETURN result;', 'result.pin := NULL; result.pin_hash := NULL; RETURN result;');
END
$migration$;

COMMIT;
