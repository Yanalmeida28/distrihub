BEGIN;

CREATE OR REPLACE FUNCTION partner_subscription_private.guard_branding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  key text;
  previous jsonb;
  previous_panel jsonb;
  incoming_panel jsonb;
  incoming jsonb := to_jsonb(NEW);
  company_id uuid := (to_jsonb(NEW)->>'user_id')::uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    IF COALESCE(NULLIF(current_setting('role', true), 'none'), session_user) IN ('postgres', 'service_role') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Não autenticado.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    previous := to_jsonb(OLD);
  ELSE
    previous := jsonb_build_object(
      'logo_url', NULL,
      'banner_url', NULL,
      'primary_color', '#3193e5',
      'nav_color', '#0b1927',
      'internal_notice', NULL,
      'receipt_footer_text', NULL,
      'show_logo_on_receipt', true,
      'show_cnpj_on_receipt', true,
      'service_warranty_terms', '',
      'personalization', '{}'::jsonb
    );
  END IF;

  IF ROW(
    incoming->>'logo_url',
    incoming->>'receipt_footer_text',
    incoming->>'show_logo_on_receipt',
    incoming->>'show_cnpj_on_receipt',
    incoming->>'service_warranty_terms'
  ) IS DISTINCT FROM ROW(
    previous->>'logo_url',
    previous->>'receipt_footer_text',
    previous->>'show_logo_on_receipt',
    previous->>'show_cnpj_on_receipt',
    previous->>'service_warranty_terms'
  ) AND NOT public.partner_has_saas_access(company_id, 'personalizacao_basica') THEN
    RAISE EXCEPTION 'Logo, impressão e termos de serviço exigem o plano Básico ou superior.';
  END IF;

  IF ROW(
    incoming->>'banner_url',
    incoming->>'primary_color',
    incoming->>'nav_color',
    incoming->>'internal_notice'
  ) IS DISTINCT FROM ROW(
    previous->>'banner_url',
    previous->>'primary_color',
    previous->>'nav_color',
    previous->>'internal_notice'
  ) AND NOT public.partner_has_saas_access(company_id, 'personalizacao_profissional') THEN
    RAISE EXCEPTION 'Banner, cores e avisos internos exigem o plano Profissional ou superior.';
  END IF;

  IF COALESCE(incoming->'personalization'->'receipt', '{}'::jsonb)
      IS DISTINCT FROM COALESCE(previous->'personalization'->'receipt', '{}'::jsonb)
     AND NOT public.partner_has_saas_access(company_id, 'personalizacao_basica') THEN
    RAISE EXCEPTION 'Preferências de impressão exigem o plano Básico ou superior.';
  END IF;

  previous_panel := COALESCE(previous->'personalization'->'panel', '{}'::jsonb);
  incoming_panel := COALESCE(incoming->'personalization'->'panel', '{}'::jsonb);
  IF incoming_panel IS DISTINCT FROM previous_panel
     AND NOT public.partner_has_saas_access(company_id, 'white-label') THEN
    IF NOT public.partner_has_saas_access(company_id, 'personalizacao_profissional')
       OR jsonb_typeof(previous_panel) <> 'object'
       OR jsonb_typeof(incoming_panel) <> 'object'
       OR (incoming_panel - 'theme') IS DISTINCT FROM (previous_panel - 'theme') THEN
      RAISE EXCEPTION 'As configurações avançadas do painel exigem o plano Enterprise.';
    END IF;
    IF incoming_panel->>'theme' IS NULL
       OR incoming_panel->>'theme' NOT IN ('default', 'blue-glass', 'white') THEN
      RAISE EXCEPTION 'Tema do painel inválido.';
    END IF;
  END IF;

  FOREACH key IN ARRAY ARRAY['catalog', 'pdv'] LOOP
    IF COALESCE(incoming->'personalization'->key, '{}'::jsonb)
        IS DISTINCT FROM COALESCE(previous->'personalization'->key, '{}'::jsonb)
       AND NOT public.partner_has_saas_access(company_id, 'white-label') THEN
      RAISE EXCEPTION 'Personalização avançada exige o plano Enterprise ou isenção com acesso completo.';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION partner_subscription_private.guard_branding() FROM PUBLIC, anon, authenticated;

COMMIT;
