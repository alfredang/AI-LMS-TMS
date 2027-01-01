-- Trainer groups are set per course (user rule, 2027-01-01: "the grouping must be course level as every
-- course has different Default, Star, Unstar, Default last and reserved trainers").
--   default       course.default_trainer_id
--   star          course.favorite_trainers
--   unstarred     course.unstarred_trainers   placed by staff; the ranking fills the free places
--   default last  course.last_trainer_id, else the tenant's; none when course.no_last_trainer
--   reserved      course.reserved_trainers    placed by staff, and everyone beyond the limits
-- The app applies this on first use (lib/trainers/courseLastTrainer.ts: ensureCourseLastTrainerSchema).
ALTER TABLE course ADD COLUMN IF NOT EXISTS unstarred_trainers TEXT;
ALTER TABLE course ADD COLUMN IF NOT EXISTS reserved_trainers TEXT;

-- Until now "no default last trainer" was written as last_trainer_id = default_trainer_id. That now means
-- what it says (asked first, and once more at the end), so those courses get the flag, once, when it is added.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'course' AND column_name = 'no_last_trainer') THEN
    ALTER TABLE course ADD COLUMN no_last_trainer BOOLEAN NOT NULL DEFAULT false;
    UPDATE course SET no_last_trainer = true, last_trainer_id = NULL
     WHERE last_trainer_id IS NOT NULL AND last_trainer_id::text = (to_jsonb(course) ->> 'default_trainer_id');
  END IF;
END $$;
