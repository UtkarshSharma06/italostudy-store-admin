-- ============================================================================
-- Global Plus Plan & Admin-Managed Course/Book Entitlements
-- 1. Updates verify_payment RPC to map 'global_plus' -> tier 'global'
-- 2. Adds public.user_has_plan_course_access(user_id, course_id) helper
--    reading system_settings -> pricing_plans (includedCourseIds / autoIncludeAllCourses)
-- 3. Extends course_lectures & course_pdfs RLS policies for active plan holders
-- ============================================================================

-- 1. Ensure verify_payment maps global_plus to tier 'global'
CREATE OR REPLACE FUNCTION verify_payment(
    p_transaction_id UUID,
    p_provider_transaction_id TEXT,
    p_provider_status TEXT DEFAULT 'completed'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_txn RECORD;
    v_old_expiry TIMESTAMPTZ;
    v_expiry_date TIMESTAMPTZ;
    v_tier TEXT;
    v_dur_val INTEGER;
    v_dur_unit TEXT;
    v_already_completed BOOLEAN := FALSE;
BEGIN
    SELECT * INTO v_txn FROM transactions WHERE id = p_transaction_id AND status = 'pending';

    IF NOT FOUND THEN
        SELECT * INTO v_txn FROM transactions WHERE id = p_transaction_id AND status = 'completed';
        IF FOUND THEN
            v_already_completed := TRUE;
        ELSE
            RETURN jsonb_build_object('success', false, 'error', 'Transaction not found or already processed');
        END IF;
    END IF;

    IF v_txn.user_id != auth.uid() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
    END IF;

    v_tier := CASE COALESCE(v_txn.plan_id, '')
        WHEN 'global_plus' THEN 'global'
        WHEN 'global'      THEN 'global'
        WHEN 'elite'       THEN 'global'
        WHEN 'pro'         THEN 'pro'
        WHEN 'explorer'    THEN 'initiate'
        WHEN 'free'        THEN 'initiate'
        ELSE 'global'
    END;

    v_dur_val := COALESCE(
        v_txn.duration_value,
        (v_txn.metadata->>'duration_value')::INTEGER,
        1
    );
    v_dur_unit := COALESCE(
        v_txn.duration_unit,
        v_txn.metadata->>'duration_unit',
        'months'
    );

    SELECT subscription_expiry_date INTO v_old_expiry FROM profiles WHERE id = v_txn.user_id;

    IF v_old_expiry IS NOT NULL AND v_old_expiry > now() THEN
        v_expiry_date := v_old_expiry + (v_dur_val || ' ' || v_dur_unit)::INTERVAL;
    ELSE
        v_expiry_date := now() + (v_dur_val || ' ' || v_dur_unit)::INTERVAL;
    END IF;

    UPDATE transactions
    SET
        status = 'completed',
        provider_transaction_id = COALESCE(provider_transaction_id, p_provider_transaction_id),
        provider_status = p_provider_status,
        updated_at = now()
    WHERE id = p_transaction_id;

    UPDATE profiles
    SET
        selected_plan = v_txn.plan_id,
        subscription_tier = v_tier,
        subscription_expiry_date = v_expiry_date,
        updated_at = now()
    WHERE id = v_txn.user_id;

    RETURN jsonb_build_object(
        'success', true,
        'plan', v_txn.plan_id,
        'tier', v_tier,
        'expiry_date', v_expiry_date,
        'was_already_completed', v_already_completed
    );
END;
$$;

-- 2. Course access check driven by Admin pricing_plans configuration
CREATE OR REPLACE FUNCTION public.user_has_plan_course_access(
    p_user_id UUID,
    p_course_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.system_settings s ON s.key = 'pricing_plans'
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE
                WHEN jsonb_typeof(s.value->'plans') = 'array' THEN s.value->'plans'
                ELSE '[]'::jsonb
            END
        ) AS elem
        WHERE p.id = p_user_id
          AND p_user_id IS NOT NULL
          AND p_course_id IS NOT NULL
          AND p.selected_plan IS NOT NULL
          AND p.selected_plan NOT IN ('', 'explorer', 'free')
          AND (p.subscription_expiry_date IS NULL OR p.subscription_expiry_date > now())
          AND elem->>'id' = p.selected_plan
          AND (
              (
                  COALESCE((elem->>'autoIncludeAllCourses') = 'true', FALSE)
                  AND EXISTS (
                      SELECT 1
                      FROM public.courses c
                      WHERE c.id = p_course_id
                        AND c.is_active = TRUE
                  )
              )
              OR (
                  jsonb_typeof(elem->'includedCourseIds') = 'array'
                  AND EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements_text(elem->'includedCourseIds') AS cid
                      WHERE cid = p_course_id::TEXT
                  )
              )
          )
    );
$fn$;

REVOKE ALL ON FUNCTION public.user_has_plan_course_access(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_has_plan_course_access(UUID, UUID) TO authenticated, service_role;

-- 3. Update RLS on course_lectures and course_pdfs so plan-included courses unlock server-side
DROP POLICY IF EXISTS "lectures_preview" ON public.course_lectures;
CREATE POLICY "lectures_preview" ON public.course_lectures FOR SELECT USING (
    is_preview = true
    OR EXISTS (
        SELECT 1 FROM public.course_enrollments e
        JOIN public.course_chapters ch ON ch.id = chapter_id
        JOIN public.course_subjects s ON s.id = ch.subject_id
        WHERE e.course_id = s.course_id
          AND e.user_id = auth.uid()
          AND e.expires_at > now()
          AND e.status = 'active'
    )
    OR EXISTS (
        SELECT 1 FROM public.course_chapters ch
        JOIN public.course_subjects s ON s.id = ch.subject_id
        WHERE ch.id = chapter_id
          AND public.user_has_plan_course_access(auth.uid(), s.course_id)
    )
);

DROP POLICY IF EXISTS "pdfs_access" ON public.course_pdfs;
CREATE POLICY "pdfs_access" ON public.course_pdfs FOR SELECT USING (
    EXISTS (
        SELECT 1 FROM public.course_enrollments e
        JOIN public.course_chapters ch ON ch.id = chapter_id
        JOIN public.course_subjects s ON s.id = ch.subject_id
        WHERE e.course_id = s.course_id
          AND e.user_id = auth.uid()
          AND e.expires_at > now()
          AND e.status = 'active'
    )
    OR EXISTS (
        SELECT 1 FROM public.course_chapters ch
        JOIN public.course_subjects s ON s.id = ch.subject_id
        WHERE ch.id = chapter_id
          AND public.user_has_plan_course_access(auth.uid(), s.course_id)
    )
);
