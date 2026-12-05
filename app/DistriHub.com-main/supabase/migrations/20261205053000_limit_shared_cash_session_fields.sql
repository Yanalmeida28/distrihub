BEGIN;
SET LOCAL lock_timeout = '3s';

-- An operator can identify a shared drawer and see their own activity.
-- Only the drawer's operator and managers can see its financial snapshot.
DO $migration$
DECLARE
  target regprocedure;
  definition text;
  original text := $old$(to_jsonb(s) || jsonb_build_object('history_complete',op.role IN ('administrador','gerente') OR s.actor_key=v_actor))$old$;
  restricted text := $new$
    CASE WHEN op.role IN ('administrador','gerente') OR s.actor_key=v_actor
      THEN to_jsonb(s) || jsonb_build_object('history_complete', true)
      ELSE jsonb_build_object(
        'id', s.id, 'branch_id', s.branch_id, 'actor_key', s.actor_key,
        'operator_id', s.operator_id, 'operator_name', s.operator_name,
        'opened_at', s.opened_at, 'closed_at', s.closed_at, 'history_complete', false
      )
    END$new$;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.read_partner_cash_register(uuid,uuid,text)'::regprocedure,
    'public.read_partner_cash_summary(uuid,uuid,text)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(target);
    IF strpos(definition, original) = 0 THEN
      RAISE EXCEPTION 'Campos do relatório do Caixa não localizados em %.', target;
    END IF;
    EXECUTE replace(definition, original, restricted);
  END LOOP;
END
$migration$;

COMMIT;
