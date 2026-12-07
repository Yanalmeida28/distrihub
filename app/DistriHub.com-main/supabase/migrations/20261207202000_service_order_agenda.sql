CREATE TABLE partner_operations_private.service_schedules (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL REFERENCES public.partner_branches(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  customer_name text NOT NULL,
  technician_id uuid,
  equipment text NOT NULL CHECK (length(equipment) BETWEEN 1 AND 200),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  first_at timestamp NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('once','weekly','monthly','30days','60days','90days')),
  paused boolean NOT NULL DEFAULT false
);
CREATE INDEX service_schedules_branch ON partner_operations_private.service_schedules(company_id, branch_id, first_at);

CREATE TABLE partner_operations_private.service_schedule_visits (
  schedule_id uuid NOT NULL REFERENCES partner_operations_private.service_schedules(id) ON DELETE CASCADE,
  original_day date NOT NULL,
  moved_to timestamp,
  cancelled boolean NOT NULL DEFAULT false,
  order_id uuid UNIQUE,
  PRIMARY KEY (schedule_id, original_day)
);

ALTER TABLE partner_operations_private.service_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_operations_private.service_schedule_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON partner_operations_private.service_schedules, partner_operations_private.service_schedule_visits FROM PUBLIC, anon, authenticated;

CREATE FUNCTION partner_operations_private.service_visit_matches(anchor date, frequency text, visit_day date)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT visit_day >= anchor AND CASE frequency
    WHEN 'once' THEN visit_day = anchor
    WHEN 'weekly' THEN (visit_day - anchor) % 7 = 0
    WHEN '30days' THEN (visit_day - anchor) % 30 = 0
    WHEN '60days' THEN (visit_day - anchor) % 60 = 0
    WHEN '90days' THEN (visit_day - anchor) % 90 = 0
    WHEN 'monthly' THEN extract(day FROM visit_day) = least(
      extract(day FROM anchor),
      extract(day FROM date_trunc('month', visit_day::timestamp) + interval '1 month - 1 day'))
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION partner_operations_private.service_visit_matches(date,text,date) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.service_order_agenda(p_branch uuid, p_action text, p_input jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  company uuid := partner_operations_private.authorize_branch(p_branch, 'os');
  zone text;
  today date;
  start_day date;
  end_day date;
  visit_day date;
  scheduled_at timestamp;
  schedule partner_operations_private.service_schedules%ROWTYPE;
  visit partner_operations_private.service_schedule_visits%ROWTYPE;
  schedule_id uuid := (p_input->>'schedule_id')::uuid;
  customer_id uuid;
  customer_name text;
  technician_id uuid;
  request_id uuid;
  order_payload jsonb;
  requested_paused boolean;
  result jsonb;
BEGIN
  SELECT coalesce(settings.personalization->>'business_time_zone', 'America/Sao_Paulo') INTO zone
  FROM public.store_settings_v2 settings WHERE settings.user_id = company;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = zone) THEN
    zone := 'America/Sao_Paulo';
  END IF;
  today := (now() AT TIME ZONE zone)::date;

  IF p_action = 'list' THEN
    start_day := coalesce((p_input->>'start')::date, today);
    end_day := coalesce((p_input->>'end')::date, start_day + 29);
    IF NOT isfinite(start_day) OR NOT isfinite(end_day) OR end_day - start_day NOT BETWEEN 0 AND 61 THEN
      RAISE EXCEPTION 'Escolha um período de até 62 dias.';
    END IF;
    WITH schedules AS (
      SELECT s.*, sp.name AS technician_name, coalesce(c.name, s.customer_name) AS display_customer
      FROM partner_operations_private.service_schedules s
      LEFT JOIN public.partner_salespeople sp ON sp.id = s.technician_id AND sp.user_id = company
      LEFT JOIN public.partner_customers c ON c.id = s.customer_id AND c.user_id = company AND (c.branch_id IS NULL OR c.branch_id = p_branch)
      WHERE s.company_id = company AND s.branch_id = p_branch
    ), candidate_days AS (
      SELECT s.id AS schedule_id, start_day + days.n AS original_day
      FROM schedules s
      CROSS JOIN generate_series(greatest(0, s.first_at::date - start_day), end_day - start_day) AS days(n)
      WHERE partner_operations_private.service_visit_matches(s.first_at::date, s.frequency, start_day + days.n)
      UNION
      SELECT v.schedule_id, v.original_day
      FROM schedules s JOIN partner_operations_private.service_schedule_visits v ON v.schedule_id = s.id
      WHERE v.moved_to >= start_day::timestamp AND v.moved_to < (end_day + 1)::timestamp
    ), visits AS (
      SELECT s.id AS schedule_id, d.original_day, s.customer_id, s.display_customer AS customer, s.equipment, s.description,
        s.frequency, s.technician_id, s.technician_name, coalesce(v.moved_to, d.original_day + s.first_at::time) AS scheduled_at,
        coalesce(v.cancelled, false) AS cancelled, v.order_id
      FROM candidate_days d JOIN schedules s ON s.id = d.schedule_id
      LEFT JOIN partner_operations_private.service_schedule_visits v
        ON v.schedule_id = d.schedule_id AND v.original_day = d.original_day
      WHERE (NOT s.paused OR v.order_id IS NOT NULL)
        AND coalesce(v.moved_to, d.original_day + s.first_at::time) >= start_day::timestamp
        AND coalesce(v.moved_to, d.original_day + s.first_at::time) < (end_day + 1)::timestamp
    )
    SELECT jsonb_build_object(
      'today', today, 'start', start_day, 'end', end_day,
      'visits', coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.scheduled_at, v.schedule_id, v.original_day) FROM visits v), '[]'::jsonb),
      'paused', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'customer',s.display_customer, 'equipment',s.equipment) ORDER BY s.display_customer, s.id)
        FROM schedules s WHERE s.paused), '[]'::jsonb),
      'technicians', coalesce((SELECT jsonb_agg(jsonb_build_object('id', sp.id, 'name', sp.name) ORDER BY sp.name, sp.id)
        FROM public.partner_salespeople sp WHERE sp.user_id = company AND sp.is_active
          AND (sp.branch_id IS NULL OR sp.branch_id = p_branch OR sp.can_access_all_branches)), '[]'::jsonb)
    ) INTO result;
    RETURN result;
  END IF;

  IF schedule_id IS NULL THEN RAISE EXCEPTION 'Agendamento inválido.'; END IF;
  IF p_action = 'create' THEN
    scheduled_at := (p_input->>'scheduled_at')::timestamp;
    customer_id := (p_input->>'customer_id')::uuid;
    technician_id := (p_input->>'technician_id')::uuid;
    SELECT * INTO schedule FROM partner_operations_private.service_schedules s WHERE s.id = schedule_id;
    IF NOT FOUND THEN
      IF scheduled_at IS NULL OR NOT isfinite(scheduled_at) OR scheduled_at::date < today THEN
        RAISE EXCEPTION 'Informe uma data de agendamento a partir de hoje.';
      END IF;
      SELECT c.name INTO customer_name FROM public.partner_customers c
        WHERE c.id = customer_id AND c.user_id = company AND (c.branch_id IS NULL OR c.branch_id = p_branch);
      IF NOT FOUND THEN RAISE EXCEPTION 'Cliente não autorizado nesta filial.'; END IF;
      IF technician_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.partner_salespeople sp WHERE sp.id = technician_id AND sp.user_id = company AND sp.is_active
          AND (sp.branch_id IS NULL OR sp.branch_id = p_branch OR sp.can_access_all_branches)
      ) THEN RAISE EXCEPTION 'Responsável não disponível nesta filial.'; END IF;
      INSERT INTO partner_operations_private.service_schedules AS s
        (id, company_id, branch_id, customer_id, customer_name, technician_id, equipment, description, first_at, frequency)
      VALUES (schedule_id, company, p_branch, customer_id, customer_name, technician_id,
        btrim(p_input->>'equipment'), btrim(p_input->>'description'), scheduled_at, p_input->>'frequency')
      ON CONFLICT (id) DO NOTHING;
      SELECT * INTO schedule FROM partner_operations_private.service_schedules s WHERE s.id = schedule_id;
    END IF;
    IF schedule.company_id IS DISTINCT FROM company OR schedule.branch_id IS DISTINCT FROM p_branch
      OR schedule.customer_id IS DISTINCT FROM customer_id OR schedule.technician_id IS DISTINCT FROM technician_id
      OR schedule.first_at IS DISTINCT FROM scheduled_at OR schedule.frequency IS DISTINCT FROM (p_input->>'frequency')
      OR schedule.equipment IS DISTINCT FROM btrim(p_input->>'equipment') OR schedule.description IS DISTINCT FROM btrim(p_input->>'description')
    THEN RAISE EXCEPTION 'Esta tentativa já identifica outro agendamento.'; END IF;
    RETURN jsonb_build_object('schedule_id', schedule_id);
  END IF;

  SELECT * INTO schedule FROM partner_operations_private.service_schedules s
    WHERE s.id = schedule_id AND s.company_id = company AND s.branch_id = p_branch FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agendamento não encontrado nesta filial.'; END IF;
  IF p_action = 'pause' THEN
    requested_paused := (p_input->>'paused')::boolean;
    IF schedule.frequency = 'once' OR requested_paused IS NULL THEN RAISE EXCEPTION 'Série inválida.'; END IF;
    UPDATE partner_operations_private.service_schedules s SET paused = requested_paused WHERE s.id = schedule_id;
    RETURN jsonb_build_object('paused', requested_paused);
  END IF;

  visit_day := (p_input->>'original_day')::date;
  IF visit_day IS NULL OR NOT isfinite(visit_day) OR NOT partner_operations_private.service_visit_matches(schedule.first_at::date, schedule.frequency, visit_day) THEN
    RAISE EXCEPTION 'Visita inválida para este agendamento.';
  END IF;
  SELECT * INTO visit FROM partner_operations_private.service_schedule_visits v
    WHERE v.schedule_id = schedule.id AND v.original_day = visit_day;
  IF p_action = 'generate' THEN
    request_id := (p_input->>'request_id')::uuid;
    order_payload := p_input->'order_payload';
    IF request_id IS NULL OR jsonb_typeof(order_payload) IS DISTINCT FROM 'object'
      OR (order_payload->>'branch_id')::uuid IS DISTINCT FROM p_branch
      OR (order_payload->>'customer_id')::uuid IS DISTINCT FROM schedule.customer_id THEN
      RAISE EXCEPTION 'A OS deve usar o cliente e a filial do agendamento.';
    END IF;
    IF visit.order_id IS NOT NULL THEN
      IF request_id = visit.order_id THEN RETURN jsonb_build_object('order_id', visit.order_id); END IF;
      RAISE EXCEPTION 'Já existe uma OS para esta visita. Abra a ordem pela agenda.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF schedule.paused OR visit.order_id IS NOT NULL THEN RAISE EXCEPTION 'Esta visita não está disponível para alteração.' USING ERRCODE = '22023'; END IF;
  IF p_action = 'cancel' THEN
    INSERT INTO partner_operations_private.service_schedule_visits AS v (schedule_id, original_day, cancelled)
    VALUES (schedule.id, visit_day, true)
    ON CONFLICT ON CONSTRAINT service_schedule_visits_pkey DO UPDATE SET cancelled = true;
    RETURN jsonb_build_object('cancelled', true);
  END IF;
  IF visit.cancelled THEN RAISE EXCEPTION 'Esta visita foi cancelada.' USING ERRCODE = '22023'; END IF;

  IF p_action = 'move' THEN
    scheduled_at := (p_input->>'scheduled_at')::timestamp;
    IF scheduled_at IS NULL OR NOT isfinite(scheduled_at) OR scheduled_at::date < today THEN
      RAISE EXCEPTION 'Escolha uma nova data a partir de hoje.';
    END IF;
    INSERT INTO partner_operations_private.service_schedule_visits (schedule_id, original_day, moved_to)
    VALUES (schedule.id, visit_day, scheduled_at)
    ON CONFLICT ON CONSTRAINT service_schedule_visits_pkey DO UPDATE SET moved_to = excluded.moved_to;
    RETURN jsonb_build_object('scheduled_at', scheduled_at);
  END IF;

  IF p_action = 'generate' THEN
    IF coalesce(visit.moved_to, visit_day + schedule.first_at::time)::date > today THEN
      RAISE EXCEPTION 'A OS pode ser aberta no dia do atendimento.' USING ERRCODE = '22023';
    END IF;
    IF public.create_service_order_once(request_id, order_payload) IS DISTINCT FROM request_id THEN
      RAISE EXCEPTION 'A criação da OS não foi confirmada.';
    END IF;
    INSERT INTO partner_operations_private.service_schedule_visits (schedule_id, original_day, order_id)
    VALUES (schedule.id, visit_day, request_id)
    ON CONFLICT ON CONSTRAINT service_schedule_visits_pkey DO UPDATE SET order_id = excluded.order_id;
    RETURN jsonb_build_object('order_id', request_id);
  END IF;

  RAISE EXCEPTION 'Ação de agendamento inválida.';
END;
$$;
REVOKE ALL ON FUNCTION public.service_order_agenda(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_order_agenda(uuid,text,jsonb) TO authenticated;
