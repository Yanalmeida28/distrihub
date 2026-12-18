-- Reviewed SQL draft; generate/apply a versioned migration only with deployment authorization.
-- This stores configuration only: no outbound transport, AI calls, or automatic orders.
CREATE TABLE atendimento_private.assistant_profiles (
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  tone text NOT NULL CHECK (tone IN ('professional','friendly','direct')),
  greeting text NOT NULL CHECK (char_length(greeting) <= 500),
  hours text NOT NULL CHECK (char_length(hours) <= 300),
  business_notes text NOT NULL CHECK (char_length(business_notes) <= 1500),
  allow_stock boolean NOT NULL DEFAULT false,
  allow_quote boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,branch_id),
  FOREIGN KEY(company_id,branch_id) REFERENCES atendimento_private.channels(company_id,branch_id) ON DELETE CASCADE,
  CHECK(NOT allow_quote OR allow_stock)
);
ALTER TABLE atendimento_private.assistant_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON atendimento_private.assistant_profiles FROM PUBLIC,anon,authenticated;

CREATE FUNCTION atendimento_private.assistant_profile(p_company uuid,p_branch uuid,p_operator uuid,p_credential text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE profile atendimento_private.assistant_profiles; data jsonb;
BEGIN
  -- Only the actual owner in the owner context can manage the assistant.
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_company OR p_branch IS NULL
     OR p_operator IS NOT NULL OR COALESCE(p_credential,'') <> ''
  THEN RAISE EXCEPTION 'AI_PROFILE_DENIED'; END IF;
  -- Existing pilot gate validates active branch, subscription and channel.
  IF NOT COALESCE((atendimento_private.workspace(p_company,p_branch,NULL,NULL,'pilot_access','{}'::jsonb)->>'enabled')::boolean,false)
  THEN RAISE EXCEPTION 'AI_PROFILE_DENIED'; END IF;
  IF p_action='save' THEN
    data:=p_input;
    IF jsonb_typeof(data) IS DISTINCT FROM 'object' OR
       jsonb_typeof(data->'name') IS DISTINCT FROM 'string' OR
       jsonb_typeof(data->'tone') IS DISTINCT FROM 'string' OR
       jsonb_typeof(data->'greeting') IS DISTINCT FROM 'string' OR
       jsonb_typeof(data->'hours') IS DISTINCT FROM 'string' OR
       jsonb_typeof(data->'business_notes') IS DISTINCT FROM 'string' OR
       jsonb_typeof(data->'allow_stock') IS DISTINCT FROM 'boolean' OR
       jsonb_typeof(data->'allow_quote') IS DISTINCT FROM 'boolean' OR
       char_length(btrim(data->>'name')) NOT BETWEEN 1 AND 60 OR
       data->>'tone' NOT IN ('professional','friendly','direct') OR
       char_length(data->>'greeting') > 500 OR char_length(data->>'hours') > 300 OR
       char_length(data->>'business_notes') > 1500 OR
       ((data->>'allow_quote')::boolean AND NOT (data->>'allow_stock')::boolean)
    THEN RAISE EXCEPTION 'AI_PROFILE_INVALID'; END IF;
    INSERT INTO atendimento_private.assistant_profiles(company_id,branch_id,name,tone,greeting,hours,business_notes,allow_stock,allow_quote,updated_by)
      VALUES(p_company,p_branch,btrim(data->>'name'),data->>'tone',btrim(data->>'greeting'),btrim(data->>'hours'),
        btrim(data->>'business_notes'),(data->>'allow_stock')::boolean,(data->>'allow_quote')::boolean,auth.uid())
      ON CONFLICT(company_id,branch_id) DO UPDATE SET
        name=EXCLUDED.name,tone=EXCLUDED.tone,greeting=EXCLUDED.greeting,hours=EXCLUDED.hours,
        business_notes=EXCLUDED.business_notes,allow_stock=EXCLUDED.allow_stock,allow_quote=EXCLUDED.allow_quote,
        updated_by=auth.uid(),updated_at=now();
  ELSIF p_action IS DISTINCT FROM 'get' THEN
    RAISE EXCEPTION 'AI_PROFILE_INVALID';
  END IF;
  SELECT * INTO profile FROM atendimento_private.assistant_profiles WHERE company_id=p_company AND branch_id=p_branch;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('name',profile.name,'tone',profile.tone,'greeting',profile.greeting,'hours',profile.hours,
    'business_notes',profile.business_notes,'allow_stock',profile.allow_stock,'allow_quote',profile.allow_quote);
END $$;
REVOKE ALL ON FUNCTION atendimento_private.assistant_profile(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.distrihub_ai_profile(p_company uuid,p_branch uuid,p_operator uuid,p_credential text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT atendimento_private.assistant_profile(p_company,p_branch,p_operator,p_credential,p_action,p_input);
$$;
REVOKE ALL ON FUNCTION public.distrihub_ai_profile(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.distrihub_ai_profile(uuid,uuid,uuid,text,text,jsonb) TO authenticated;
