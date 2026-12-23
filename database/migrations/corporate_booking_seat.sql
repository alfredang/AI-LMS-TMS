-- Only seats moved away from a storefront item's booked run need a row.
-- Keep the sales quantity, order token and original receipt intact.
CREATE TABLE IF NOT EXISTS public.corporate_booking_seat (
  item_id bigint NOT NULL,
  seat_no integer NOT NULL CHECK (seat_no > 0),
  original_run uuid NOT NULL REFERENCES public.course_run(id),
  target_run uuid NOT NULL REFERENCES public.course_run(id),
  application_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, seat_no),
  CHECK (original_run <> target_run)
);
CREATE INDEX IF NOT EXISTS corporate_booking_seat_target_idx
  ON public.corporate_booking_seat (target_run) WHERE application_id IS NULL;
