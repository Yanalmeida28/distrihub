-- Baseline definitions for the four staff write routines. No application records.
CREATE OR REPLACE FUNCTION public.execute_partner_salesperson_delete(p_operator_id uuid, p_operator_pin text, p_salesperson_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator record;
  v_target record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Nao autenticado.';
  END IF;

  SELECT * INTO v_operator FROM public.resolve_partner_operator(p_operator_id, p_operator_pin, NULL);

  IF v_operator.role NOT IN ('administrador','gerente') THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores ou gerentes podem excluir colaboradores.';
  END IF;

  SELECT id, user_id, name, role INTO v_target
  FROM public.partner_salespeople WHERE id = p_salesperson_id AND user_id = v_operator.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Colaborador nao encontrado nesta empresa.';
  END IF;
  IF v_target.id = v_operator.salesperson_id THEN
    RAISE EXCEPTION 'Nao e possivel excluir o proprio operador em uso.';
  END IF;

  -- Gerente nao pode excluir um administrador.
  IF v_operator.role = 'gerente' AND v_target.role = 'administrador' THEN
    RAISE EXCEPTION 'Acesso negado: gerentes nao podem excluir a conta de um administrador.';
  END IF;

  DELETE FROM public.partner_salespeople WHERE id = p_salesperson_id AND user_id = v_operator.company_id;

  INSERT INTO public.partner_audit_logs(id, user_id, actor_name, actor_role, action, entity_type, entity_id, details)
  VALUES (
    'audit-' || gen_random_uuid()::text,
    v_operator.company_id,
    'Administrador',
    v_operator.role,
    'Colaborador Excluido',
    'colaborador',
    p_salesperson_id::text,
    'Colaborador ' || v_target.name || ' removido'
  );

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.execute_partner_salesperson_mutation(p_salesperson_id uuid, p_name text, p_role text, p_commission_rate numeric, p_phone text, p_email text, p_is_active boolean, p_branch_id uuid, p_operator_id uuid, p_operator_pin text, p_new_pin text DEFAULT NULL::text)
 RETURNS partner_salespeople
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator record;
  v_target_id uuid := COALESCE(p_salesperson_id, pg_catalog.gen_random_uuid());
  v_existing_user_id uuid;
  v_existing_role text;
  v_pin_hash text;
  v_result public.partner_salespeople;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Nao autenticado.';
  END IF;
  IF p_name IS NULL OR pg_catalog.btrim(p_name) = '' THEN
    RAISE EXCEPTION 'Nome do colaborador e obrigatorio.';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('administrador','gerente','caixa','vendedor','tecnico','atendente','logistica') THEN
    RAISE EXCEPTION 'Funcao/permissao invalida.';
  END IF;

  SELECT * INTO v_operator
  FROM public.resolve_partner_operator(p_operator_id, p_operator_pin, p_branch_id);

  IF v_operator.role NOT IN ('administrador','gerente') THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores ou gerentes podem gerenciar colaboradores.';
  END IF;

  IF p_branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.partner_branches b
    WHERE b.id = p_branch_id AND b.user_id = v_operator.company_id
  ) THEN
    RAISE EXCEPTION 'Filial informada nao pertence a esta empresa.';
  END IF;

  SELECT sp.user_id, sp.role
    INTO v_existing_user_id, v_existing_role
  FROM public.partner_salespeople sp
  WHERE sp.id = v_target_id;

  IF p_salesperson_id IS NOT NULL AND NOT FOUND THEN
    RAISE EXCEPTION 'Colaborador nao encontrado nesta empresa.';
  END IF;

  IF v_existing_user_id IS NOT NULL AND v_existing_user_id <> v_operator.company_id THEN
    RAISE EXCEPTION 'Acesso negado: colaborador pertence a outra empresa.';
  END IF;

  IF v_operator.role = 'gerente' THEN
    IF p_role = 'administrador' THEN
      RAISE EXCEPTION 'Acesso negado: apenas o administrador (dono) pode criar ou promover a administrador.';
    END IF;
    IF v_existing_role = 'administrador' THEN
      RAISE EXCEPTION 'Acesso negado: gerentes nao podem alterar a conta de um administrador.';
    END IF;
  END IF;

  IF p_new_pin IS NOT NULL THEN
    IF p_new_pin !~ '^[0-9]{4,8}$' THEN
      RAISE EXCEPTION 'PIN deve conter entre 4 e 8 digitos numericos.';
    END IF;
    v_pin_hash := extensions.crypt(p_new_pin, extensions.gen_salt('bf'));
  END IF;

  IF v_existing_user_id IS NULL THEN
    INSERT INTO public.partner_salespeople (
      id, user_id, name, role, commission_rate, branch_id, active, email, phone, pin, pin_hash, created_at
    ) VALUES (
      v_target_id,
      v_operator.company_id,
      pg_catalog.btrim(p_name),
      p_role,
      COALESCE(p_commission_rate, 0),
      p_branch_id,
      COALESCE(p_is_active, true),
      NULLIF(pg_catalog.btrim(COALESCE(p_email, '')), ''),
      NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
      NULL,
      v_pin_hash,
      pg_catalog.now()
    );
  ELSE
    UPDATE public.partner_salespeople
    SET name = pg_catalog.btrim(p_name),
        role = p_role,
        commission_rate = COALESCE(p_commission_rate, commission_rate),
        branch_id = p_branch_id,
        active = COALESCE(p_is_active, active),
        email = CASE WHEN p_email IS NULL THEN email ELSE NULLIF(pg_catalog.btrim(p_email), '') END,
        phone = CASE WHEN p_phone IS NULL THEN phone ELSE NULLIF(pg_catalog.btrim(p_phone), '') END,
        pin = CASE WHEN p_new_pin IS NOT NULL THEN NULL ELSE pin END,
        pin_hash = COALESCE(v_pin_hash, pin_hash)
    WHERE id = v_target_id AND user_id = v_operator.company_id;
  END IF;

  SELECT * INTO v_result
  FROM public.partner_salespeople
  WHERE id = v_target_id AND user_id = v_operator.company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nao foi possivel salvar o colaborador.';
  END IF;

  INSERT INTO public.partner_audit_logs (
    id, user_id, actor_name, actor_role, action, entity_type, entity_id, details
  ) VALUES (
    'audit-' || pg_catalog.gen_random_uuid()::text,
    v_operator.company_id,
    COALESCE((SELECT name FROM public.partner_salespeople WHERE id = v_operator.salesperson_id), 'Administrador'),
    v_operator.role,
    CASE WHEN v_existing_user_id IS NULL THEN 'Colaborador Criado' ELSE 'Colaborador Atualizado' END,
    'colaborador', v_target_id::text,
    'Colaborador ' || pg_catalog.btrim(p_name) || ' (' || p_role || ')'
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_partner_salesperson_pin(p_salesperson_id uuid, p_pin text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_auth uuid := (SELECT auth.uid());
  v_target public.partner_salespeople%ROWTYPE;
  v_actor public.partner_salespeople%ROWTYPE;
  v_owner_profile_exists boolean;
BEGIN PERFORM partner_subscription_private.require_actor('administrativo');
  IF v_auth IS NULL THEN
    RAISE EXCEPTION 'Nao autenticado';
  END IF;

  IF p_salesperson_id IS NULL THEN
    RAISE EXCEPTION 'Colaborador invalido';
  END IF;

  IF p_pin IS NULL OR p_pin !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'PIN deve conter exatamente 4 digitos';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.partner_profiles pp
    WHERE pp.id = v_auth
  )
  INTO v_owner_profile_exists;

  /* Administrador/dono: pode configurar o PIN de qualquer colaborador da propria empresa. */
  IF v_owner_profile_exists THEN
    SELECT sp.*
      INTO v_target
    FROM public.partner_salespeople sp
    WHERE sp.id = p_salesperson_id
      AND sp.user_id = v_auth
      AND COALESCE(sp.active, true) = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Colaborador nao encontrado';
    END IF;

  ELSE
    /* Gerente: pode configurar o PIN de colaboradores da propria empresa,
       mas nunca o PIN do administrador/dono. */
    SELECT sp.*
      INTO v_actor
    FROM public.partner_salespeople sp
    WHERE sp.auth_user_id = v_auth
      AND COALESCE(sp.active, true) = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Operador invalido';
    END IF;

    IF v_actor.role <> 'gerente' THEN
      RAISE EXCEPTION 'Acesso negado: somente administrador ou gerente pode alterar PIN';
    END IF;

    SELECT sp.*
      INTO v_target
    FROM public.partner_salespeople sp
    WHERE sp.id = p_salesperson_id
      AND sp.user_id = v_actor.user_id
      AND COALESCE(sp.active, true) = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Colaborador nao encontrado';
    END IF;

    IF v_target.role = 'administrador' THEN
      RAISE EXCEPTION 'Acesso negado: gerente nao pode alterar o PIN do administrador';
    END IF;
  END IF;

  UPDATE public.partner_salespeople
     SET pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')),
         pin = NULL
   WHERE id = v_target.id
     AND user_id = v_target.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nao foi possivel salvar o PIN';
  END IF;

  RETURN v_target.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_partner_salesperson_access(p_salesperson_id uuid, p_name text, p_role text, p_commission_rate numeric, p_phone text, p_email text, p_is_active boolean, p_branch_id uuid, p_operator_id uuid, p_operator_pin text, p_new_pin text, p_blocked_modules text[])
 RETURNS partner_salespeople
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE result public.partner_salespeople;
BEGIN PERFORM partner_subscription_private.require_operator_module('administrativo',p_operator_id);
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.partner_profiles WHERE id=auth.uid())
 OR NOT EXISTS(SELECT 1 FROM public.partner_salespeople WHERE id=p_salesperson_id AND user_id=auth.uid())
 THEN RAISE EXCEPTION 'Somente o proprietário pode alterar os acessos da equipe.'; END IF;
 IF p_blocked_modules IS NULL OR array_position(p_blocked_modules,NULL) IS NOT NULL OR NOT p_blocked_modules <@ ARRAY['cadastros','pdv','caixa','pedidos','os','historico','suporte','fiscal','administrativo','entregas','financeiro','rma','relatorios','white-label','configuracoes']::text[]
 THEN RAISE EXCEPTION 'Lista de módulos inválida.'; END IF;
 PERFORM public.execute_partner_salesperson_mutation(p_salesperson_id,p_name,p_role,p_commission_rate,p_phone,p_email,p_is_active,p_branch_id,p_operator_id,p_operator_pin,p_new_pin);
 UPDATE public.partner_salespeople SET blocked_modules=p_blocked_modules WHERE id=p_salesperson_id AND user_id=auth.uid() RETURNING * INTO result;
 RETURN result;
END; $function$;
