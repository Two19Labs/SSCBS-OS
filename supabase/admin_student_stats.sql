-- ====================================================================
-- SSCBS OS: admin_student_stats()
-- ====================================================================
-- Powers the admin console's Demographics tab: how many students have
-- actually set up their profile, split by course and semester, plus the
-- list of those students for the directory.
--
-- A student counts only when ALL of these hold:
--   1. Their login email ends in @sscbs.du.ac.in (read from auth.users,
--      the source of truth, not the copy kept in user_progress.settings)
--   2. They confirmed that email
--   3. Their profile has a name, a course (BMS / BBA FIA / Bsc Comp Sci),
--      a semester (1-8) and a section
--
-- Profile fields are read from the login profile (what the app itself
-- checks), falling back to user_progress.settings.
--
-- It returns one JSON value instead of rows, so the API's 1,000-row
-- limit never applies, however many students sign up.
--
-- Safe to re-run. Run once in the Supabase SQL editor.
-- ====================================================================

-- Admin check used across the project. Created here only if missing, so a
-- list of admins you have already edited is never overwritten.
DO $$
BEGIN
  IF to_regprocedure('public.is_sscbs_admin()') IS NULL THEN
    EXECUTE $f$
      CREATE FUNCTION public.is_sscbs_admin()
      RETURNS BOOLEAN
      LANGUAGE sql
      STABLE
      SET search_path = public
      AS $body$
        SELECT COALESCE(auth.jwt() ->> 'email', '') IN (
          'aditya.25015@sscbs.du.ac.in',
          'manthan.25138@sscbs.du.ac.in'
        );
      $body$
    $f$;
  END IF;
END $$;


CREATE OR REPLACE FUNCTION public.admin_student_stats()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result JSONB;
BEGIN
  IF NOT public.is_sscbs_admin() THEN
    RAISE EXCEPTION 'Access denied: admin only.';
  END IF;

  WITH accounts AS (
    SELECT
      u.id,
      LOWER(COALESCE(u.email, '')) AS email,
      u.email_confirmed_at,
      NULLIF(TRIM(COALESCE(NULLIF(u.raw_user_meta_data ->> 'full_name', ''), p.settings ->> 'full_name')), '') AS full_name,
      COALESCE(NULLIF(u.raw_user_meta_data ->> 'course', ''),   p.settings ->> 'course')   AS course,
      COALESCE(NULLIF(u.raw_user_meta_data ->> 'semester', ''), p.settings ->> 'semester') AS semester,
      TRIM(COALESCE(NULLIF(u.raw_user_meta_data ->> 'section', ''), p.settings ->> 'section')) AS section,
      GREATEST(p.updated_at, u.last_sign_in_at) AS last_seen
    FROM auth.users u
    LEFT JOIN public.user_progress p ON p.user_id = u.id
    WHERE u.deleted_at IS NULL
  ),
  classified AS (
    SELECT
      *,
      CASE
        WHEN email NOT LIKE '%@sscbs.du.ac.in'                          THEN 'invalid_domain'
        WHEN email_confirmed_at IS NULL                                 THEN 'unconfirmed'
        WHEN full_name IS NULL
          OR COALESCE(course, '')   NOT IN ('BMS', 'BBA FIA', 'Bsc Comp Sci')
          OR COALESCE(semester, '') NOT IN ('1','2','3','4','5','6','7','8')
          OR COALESCE(section, '')  IN ('', 'Unset', 'N/A')             THEN 'incomplete'
        ELSE 'student'
      END AS status
    FROM accounts
  )
  SELECT jsonb_build_object(
    'total_signups', (SELECT COUNT(*) FROM classified),
    'student_count', (SELECT COUNT(*) FROM classified WHERE status = 'student'),
    'excluded', jsonb_build_object(
      'invalid_domain', (SELECT COUNT(*) FROM classified WHERE status = 'invalid_domain'),
      'unconfirmed',    (SELECT COUNT(*) FROM classified WHERE status = 'unconfirmed'),
      'incomplete',     (SELECT COUNT(*) FROM classified WHERE status = 'incomplete')
    ),
    'by_course', COALESCE(
      (SELECT jsonb_object_agg(course, n)
         FROM (SELECT course, COUNT(*) AS n FROM classified WHERE status = 'student' GROUP BY course) c),
      '{}'::JSONB),
    'by_semester', COALESCE(
      (SELECT jsonb_object_agg(semester, n)
         FROM (SELECT semester, COUNT(*) AS n FROM classified WHERE status = 'student' GROUP BY semester) t),
      '{}'::JSONB),
    -- The student directory: exactly the students counted above
    'students', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
                'id', id, 'name', full_name, 'email', email,
                'course', course, 'semester', semester, 'section', section,
                'last_seen', last_seen
              ) ORDER BY last_seen DESC NULLS LAST)
         FROM classified WHERE status = 'student'),
      '[]'::JSONB),
    'generated_at', NOW()
  ) INTO result;

  RETURN result;
END;
$$;

-- PUBLIC must go first: anon inherits EXECUTE through PUBLIC. The REVOKE
-- comes after CREATE because Supabase grants new functions to anon by default.
REVOKE EXECUTE ON FUNCTION public.admin_student_stats() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.admin_student_stats() FROM anon;
GRANT  EXECUTE ON FUNCTION public.admin_student_stats() TO authenticated;


-- ====================================================================
-- CHECK: run this as a separate query afterwards. It shows the same
-- breakdown straight from the tables (the function itself only answers
-- to a signed-in admin, so it can't be called from the SQL editor).
-- ====================================================================
-- WITH a AS (
--   SELECT
--     LOWER(COALESCE(u.email, '')) AS email, u.email_confirmed_at,
--     NULLIF(TRIM(COALESCE(NULLIF(u.raw_user_meta_data ->> 'full_name', ''), p.settings ->> 'full_name')), '') AS full_name,
--     COALESCE(NULLIF(u.raw_user_meta_data ->> 'course', ''),   p.settings ->> 'course')   AS course,
--     COALESCE(NULLIF(u.raw_user_meta_data ->> 'semester', ''), p.settings ->> 'semester') AS semester,
--     TRIM(COALESCE(NULLIF(u.raw_user_meta_data ->> 'section', ''), p.settings ->> 'section')) AS section
--   FROM auth.users u LEFT JOIN public.user_progress p ON p.user_id = u.id
--   WHERE u.deleted_at IS NULL
-- )
-- SELECT
--   COUNT(*) AS total_signups,
--   COUNT(*) FILTER (WHERE email NOT LIKE '%@sscbs.du.ac.in') AS invalid_domain,
--   COUNT(*) FILTER (WHERE email LIKE '%@sscbs.du.ac.in' AND email_confirmed_at IS NULL) AS unconfirmed,
--   COUNT(*) FILTER (
--     WHERE email LIKE '%@sscbs.du.ac.in' AND email_confirmed_at IS NOT NULL
--       AND full_name IS NOT NULL
--       AND course IN ('BMS', 'BBA FIA', 'Bsc Comp Sci')
--       AND semester IN ('1','2','3','4','5','6','7','8')
--       AND COALESCE(section, '') NOT IN ('', 'Unset', 'N/A')
--   ) AS set_up_students
-- FROM a;
