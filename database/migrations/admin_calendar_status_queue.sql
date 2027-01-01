-- Deploy after storefront_class.sql. Never export existing classes on installation.
CREATE TABLE IF NOT EXISTS public.admin_booking_status (
  booking_key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('Pending','Cancelled','Unconfirmed')),
  calendar_id text, event_id text,
  previous_status text CHECK (previous_status IN ('confirmed','tentative')),
  updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.admin_booking_status ADD COLUMN IF NOT EXISTS start_date date;

ALTER TABLE public.storefront_class ADD COLUMN IF NOT EXISTS cancelled_events jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.admin_calendar_status_queue (
  class_key text PRIMARY KEY,
  revision bigint GENERATED ALWAYS AS IDENTITY,
  transaction_id bigint NOT NULL,
  previous_status text NOT NULL,
  saved_status text NOT NULL,
  booking_start date,
  attempts int NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  last_result text
);

-- A dirty key is a request to recompute the shared display, never an instruction
-- to create or remove an event. No Google calls or class scans in the transaction.
ALTER TABLE public.admin_calendar_status_queue ADD COLUMN IF NOT EXISTS booking_identity jsonb;
ALTER TABLE public.admin_calendar_status_queue ADD COLUMN IF NOT EXISTS membership_change boolean NOT NULL DEFAULT false;
ALTER TABLE public.admin_calendar_status_queue ADD COLUMN IF NOT EXISTS details_changed boolean NOT NULL DEFAULT false;
ALTER TABLE public.admin_calendar_status_queue ADD COLUMN IF NOT EXISTS previous_guests text[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS public.admin_calendar_applied (
  class_key text PRIMARY KEY, snapshot jsonb NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);

-- Staff ask for ONE class to be compared with Google again (lib/calendar/calendarRecheck.ts). It changes no
-- class: the watcher below queues the same comparison a saved change would, and only differences are written.
CREATE TABLE IF NOT EXISTS public.admin_calendar_recheck (
  course_run_id uuid PRIMARY KEY, requested_by text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_calendar_applied_identity ON public.admin_calendar_applied ((snapshot->>'identity'));

CREATE OR REPLACE FUNCTION public.queue_admin_calendar_change(k text, before_state text, after_state text,
  day date, identity_data jsonb, membership boolean, details boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF k IS NULL OR k = '' THEN RETURN; END IF;
  INSERT INTO public.admin_calendar_status_queue AS q
    (class_key, transaction_id, previous_status, saved_status, booking_start, booking_identity, membership_change, details_changed)
  VALUES (k, txid_current(), before_state, after_state, day, identity_data, membership, details)
  ON CONFLICT (class_key) DO UPDATE SET
    revision = DEFAULT, transaction_id = EXCLUDED.transaction_id,
    previous_status = CASE WHEN EXCLUDED.previous_status=EXCLUDED.saved_status
      AND q.saved_status=EXCLUDED.saved_status THEN q.previous_status
      WHEN q.transaction_id = EXCLUDED.transaction_id AND q.previous_status=q.saved_status
      AND EXCLUDED.previous_status<>EXCLUDED.saved_status THEN EXCLUDED.previous_status
      WHEN q.transaction_id = EXCLUDED.transaction_id OR (q.previous_status = 'Cancelled' AND EXCLUDED.saved_status <> 'Cancelled')
      THEN q.previous_status ELSE EXCLUDED.previous_status END,
    saved_status = EXCLUDED.saved_status, booking_start = EXCLUDED.booking_start,
    booking_identity = EXCLUDED.booking_identity, membership_change = q.membership_change OR EXCLUDED.membership_change,
    details_changed = q.details_changed OR EXCLUDED.details_changed,
    attempts = 0, due_at = now(), last_result = NULL;
END $$;

CREATE OR REPLACE FUNCTION public.capture_admin_calendar_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  old_row jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  r jsonb;
  fields text[] := string_to_array(TG_ARGV[0], ',');
  ids text[] := '{}';
  id_key text;
  st text;
  prior text;
  ident jsonb;
  order_key text;
  old_email text;
  membership boolean := TG_TABLE_NAME IN ('enrollment','da_application','ssg_enrolments','ssg_enrolment_record',
    'company_application','order_intake','tentative_class_booking','enrolment_detail_request','corporate_booking_seat','mms_calendar_receipt');
BEGIN
  IF TG_OP = 'UPDATE' AND NOT EXISTS (
    SELECT 1 FROM unnest(fields) AS f WHERE old_row->f IS DISTINCT FROM new_row->f
  ) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'admin_booking_status' THEN
    prior := COALESCE(old_row->>'status', 'Pending');
    IF prior <> new_row->>'status' THEN
      PERFORM public.queue_admin_calendar_change(new_row->>'booking_key',prior,new_row->>'status',
        (new_row->>'start_date')::date,NULL,false,false);
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'storefront_class' THEN
    prior := CASE WHEN old_row->>'status'='removed' THEN 'Removed'
      WHEN old_row#>>'{snapshot,cancelled}'='true' THEN 'Cancelled'
      WHEN old_row#>>'{snapshot,confirmed}'='true' THEN 'Confirmed' ELSE 'Pending' END;
    st := CASE WHEN new_row->>'status'='removed' THEN 'Removed'
      WHEN new_row#>>'{snapshot,cancelled}'='true' THEN 'Cancelled'
      WHEN new_row#>>'{snapshot,confirmed}'='true' THEN 'Confirmed' ELSE 'Pending' END;
    PERFORM public.queue_admin_calendar_change('storefront:' || (new_row->>'site') || ':' || (new_row->>'run_id'),
      prior,st,(new_row->>'start_date')::date,NULL,true,true);
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'admin_calendar_recheck' THEN
    SELECT coalesce(class_status::text,'Pending') INTO st FROM public.course_run
      WHERE id=(new_row->>'course_run_id')::uuid AND is_deleted IS NOT TRUE;
    IF FOUND AND st <> 'Cancelled' THEN
      -- Forget only that the class looked right. Its managed guests stay known, and with no membership
      -- change the comparison can never take the class off Google Calendar.
      UPDATE public.admin_calendar_applied SET snapshot=snapshot - 'digest' WHERE class_key=new_row->>'course_run_id';
      PERFORM public.queue_admin_calendar_change(new_row->>'course_run_id',st,st,NULL,NULL,false,true);
    END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME = 'course_run' THEN
    prior := COALESCE(old_row->>'class_status','Pending');
    st := COALESCE(new_row->>'class_status','Pending');
    PERFORM public.queue_admin_calendar_change(COALESCE(new_row,old_row)->>'id',prior,st,NULL,NULL,
      TG_OP='DELETE' OR coalesce(new_row->>'is_deleted','false')='true',
      TG_OP<>'UPDATE' OR EXISTS (SELECT 1 FROM unnest(fields) AS f WHERE f<>'class_status' AND old_row->f IS DISTINCT FROM new_row->f));
    RETURN NULL;
  END IF;

  -- Preserve the departed address even if there is no applied snapshot yet.
  -- Only the source class can use this hint, and a current guest always wins.
  IF old_row IS NOT NULL THEN
    old_email := CASE TG_TABLE_NAME
      WHEN 'course_run_trainer' THEN old_row->>'trainer_email'
      WHEN 'company_application' THEN old_row->>'trainee_email'
      WHEN 'da_application' THEN old_row->>'trainee_email'
      WHEN 'ssg_enrolment_record' THEN old_row->>'learner_email'
      WHEN 'tentative_class_booking' THEN old_row->>'contact_email'
      WHEN 'enrollment' THEN old_row->>'email'
      WHEN 'app_user' THEN old_row->>'email'
      WHEN 'order_intake' THEN old_row->>'buyer_email'
    END;
    IF TG_TABLE_NAME='enrollment' AND old_row->>'user_id' IS NOT NULL THEN
      SELECT coalesce(nullif(trim(email),''),old_email) INTO old_email FROM public.app_user WHERE id=(old_row->>'user_id')::uuid;
    END IF;
    old_email := lower(trim(old_email));
  END IF;
  -- Inspect both sides of a move. De-duplicate the class ids before locking.
  FOR r IN SELECT DISTINCT x FROM unnest(ARRAY[old_row,new_row]) AS x WHERE x IS NOT NULL LOOP
    IF TG_TABLE_NAME = 'order_intake' THEN
      IF r->>'course_code' ILIKE 'TGS-%' AND r->>'start_date' IS NOT NULL THEN
        ident := jsonb_build_object('code',upper(trim(r->>'course_code')),
          'title',coalesce(nullif(trim(r->>'course_title'),''),r->>'course_code'),'start',r->>'start_date');
        order_key := 'order:' || md5(ident::text);
        PERFORM public.queue_admin_calendar_change(order_key,'Pending','Pending',(r->>'start_date')::date,ident || jsonb_build_object('end',coalesce(r->>'end_date',r->>'start_date')),true,true);
        IF r=old_row AND old_email LIKE '%@%' THEN
          UPDATE public.admin_calendar_status_queue SET previous_guests=array_append(previous_guests,old_email)
            WHERE class_key=order_key AND NOT old_email=ANY(previous_guests);
        END IF;
      END IF;
      ids := array_append(ids,r->>'course_run_uuid');
    ELSIF TG_TABLE_NAME IN ('company_application','da_application','ssg_enrolments','ssg_enrolment_record') THEN
      ids := ids || ARRAY(SELECT id::text FROM public.course_run WHERE course_run_id = r->>'course_run_id');
    ELSIF TG_TABLE_NAME IN ('course','course_code_history') THEN
      ids := ids || ARRAY(SELECT id::text FROM public.course_run WHERE course_id =
        (CASE WHEN TG_TABLE_NAME='course' THEN r->>'id' ELSE r->>'course_id' END)::uuid
        AND coalesce(end_date,start_date) >= (now() AT TIME ZONE 'Asia/Singapore')::date);
    ELSIF TG_TABLE_NAME = 'app_user' THEN
      ids := ids || ARRAY(SELECT e.course_run_id::text FROM public.enrollment e
        JOIN public.course_run cr ON cr.id=e.course_run_id WHERE e.user_id=(r->>'id')::uuid
        AND coalesce(cr.end_date,cr.start_date) >= (now() AT TIME ZONE 'Asia/Singapore')::date);
    ELSIF TG_TABLE_NAME = 'course_attendance' THEN
      ids := ids || ARRAY(SELECT course_run_id::text FROM public.course_session WHERE id=(r->>'session_id')::uuid);
    ELSIF TG_TABLE_NAME = 'corporate_booking_seat' THEN
      ids := ids || ARRAY[r->>'target_run',r->>'original_run'];
    ELSIF TG_TABLE_NAME = 'mms_calendar_receipt' THEN
      ids := array_append(ids,r#>>'{result,lmsRunId}');
    ELSE
      ids := array_append(ids,coalesce(r->>'course_run_uuid',r->>'course_run_id'));
    END IF;
    IF TG_TABLE_NAME IN ('company_application','enrolment_detail_request') AND r->>'order_intake_id' IS NOT NULL
        AND to_regclass('public.order_intake') IS NOT NULL THEN
      ids := ids || ARRAY(SELECT course_run_uuid::text FROM public.order_intake WHERE id::text=r->>'order_intake_id');
    END IF;
  END LOOP;
  FOR id_key IN SELECT DISTINCT v FROM unnest(ids) v WHERE v IS NOT NULL ORDER BY v LOOP
    IF id_key !~* '^[a-f0-9]{8}-[a-f0-9-]{27}$' THEN CONTINUE; END IF;
    SELECT coalesce(class_status::text,'Pending') INTO st FROM public.course_run WHERE id=id_key::uuid;
    IF FOUND THEN
      PERFORM public.queue_admin_calendar_change(id_key,st,st,NULL,NULL,membership,true);
      IF old_email LIKE '%@%' AND (TG_TABLE_NAME='app_user'
         OR coalesce(old_row->>'course_run_uuid',old_row->>'course_run_id')=id_key
         OR EXISTS (SELECT 1 FROM public.course_run WHERE id=id_key::uuid AND course_run_id=old_row->>'course_run_id')) THEN
        UPDATE public.admin_calendar_status_queue SET previous_guests=array_append(previous_guests,old_email)
          WHERE class_key=id_key AND NOT old_email=ANY(previous_guests);
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- Keep installation idempotent. Some tenants create optional tables on first use.
CREATE OR REPLACE FUNCTION public.install_admin_calendar_watchers() RETURNS void LANGUAGE plpgsql AS $$
DECLARE spec record; rel regclass; operations text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('course_run','id,course_id,course_run_id,class_status,is_deleted,start_date,end_date,class_type,venue_building,venue_room,venue_floor,venue_street,venue_unit,venue_postal_code,venue_block,assigned_trainer_name,assigned_trainer_email,tpg_assigned_trainer_name,tpg_assigned_trainer_email'),
    ('course_session','course_run_id,start_date,end_date,start_time,end_time,deleted,venue,class_type,session_number'),
    ('enrollment','course_run_id,user_id,email,enrolment_status,enrolment_id,nric,raw_data'),
    ('order_intake','course_run_uuid,course_code,course_title,start_date,end_date,buyer_email,quantity,cancelled_at,state,form_kind'),
    ('company_application','course_run_id,trainee_email,ca_cancelled_at,order_intake_id,enrolment_id,auto_enrol_status'),
    ('da_application','course_run_id,trainee_email,application_status,enrolment_id'),
    ('ssg_enrolments','course_run_id,enrolment_status,enrolment_id'),
    ('ssg_enrolment_record','course_run_id,status,learner_email'),
    ('enrolment_detail_request','course_run_uuid,email,status,order_intake_id,enrolment_ref,enrollment_uuid,user_id,nric'),
    ('course_run_trainer','course_run_id,trainer_email,trainer_name'),
    ('trainer_invitation','course_run_id,trainer_email,trainer_name,status'),
    ('tentative_class_booking','course_run_uuid,contact_email,quantity'),
    ('corporate_booking_seat','original_run,target_run,seat_no,item_id'),
    ('mms_calendar_receipt','result,receipt,state'),
    ('course_attendance','session_id,user_id,is_present,nric'),
    ('signin_help_request','course_run_uuid,email'),
    ('course','title,course_code,new_course_code'),
    ('course_code_history','course_id,code'),
    ('app_user','full_name,email'),
    ('admin_booking_status','status'),
    ('admin_calendar_recheck','requested_at'),
    ('storefront_class','snapshot,status')
  ) AS specs(tab,fields) LOOP
    rel := to_regclass('public.'||spec.tab);
    IF rel IS NULL OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=rel AND tgname='admin_calendar_display_change') THEN CONTINUE; END IF;
    operations := CASE WHEN spec.tab IN ('storefront_class','admin_booking_status','admin_calendar_recheck') THEN 'INSERT OR UPDATE' ELSE 'INSERT OR UPDATE OR DELETE' END;
    EXECUTE format('CREATE OR REPLACE TRIGGER admin_calendar_display_change AFTER %s ON %s FOR EACH ROW EXECUTE FUNCTION public.capture_admin_calendar_status(%L)', operations,rel,spec.fields);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS admin_calendar_run_change ON public.course_run;
DROP TRIGGER IF EXISTS admin_calendar_booking_change ON public.admin_booking_status;
DROP TRIGGER IF EXISTS admin_calendar_storefront_change ON public.storefront_class;
SELECT public.install_admin_calendar_watchers();

-- Reuse the exact event on a later re-registration, including its RSVP state.
CREATE TABLE IF NOT EXISTS public.admin_calendar_hidden_event (
  class_key text NOT NULL, calendar_id text NOT NULL, event_id text NOT NULL,
  event_date date NOT NULL, previous_status text NOT NULL,
  PRIMARY KEY (class_key,calendar_id,event_id)
);
