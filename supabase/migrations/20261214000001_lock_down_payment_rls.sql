-- ============================================================================
-- Lock down direct client writes on store_orders, store_order_items,
-- course_transactions, and course_enrollments.
-- Closes legacy RLS policy "Users can update own orders" (20240428180000)
-- and blocks any non-admin authenticated INSERT/UPDATE/DELETE via RLS + trigger.
-- ============================================================================

-- 1. Drop known permissive user write policies
DROP POLICY IF EXISTS "Users can update own orders" ON public.store_orders;
DROP POLICY IF EXISTS "User Orders Insert" ON public.store_orders;
DROP POLICY IF EXISTS "User Orders Update" ON public.store_orders;
DROP POLICY IF EXISTS "User Order Items Insert" ON public.store_order_items;
DROP POLICY IF EXISTS "User Order Items Update" ON public.store_order_items;

-- 2. Dynamically sweep any remaining non-admin INSERT/UPDATE/DELETE/ALL policies
--    on payment-sensitive tables so no legacy policy name can remain active.
DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('store_orders', 'store_order_items', 'course_transactions', 'course_enrollments')
          AND cmd <> 'SELECT'
          AND policyname NOT ILIKE '%admin%'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
    END LOOP;
END $$;

-- 3. Ensure read-only access for owners + full management for admins remain clean
DROP POLICY IF EXISTS "User Orders Access" ON public.store_orders;
CREATE POLICY "User Orders Access" ON public.store_orders
    FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Admin Orders Access" ON public.store_orders;
CREATE POLICY "Admin Orders Access" ON public.store_orders
    FOR ALL USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('admin', 'sub_admin'))
    );

DROP POLICY IF EXISTS "User Order Items Access" ON public.store_order_items;
CREATE POLICY "User Order Items Access" ON public.store_order_items
    FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.store_orders WHERE id = order_id AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Admin Order Items Access" ON public.store_order_items;
CREATE POLICY "Admin Order Items Access" ON public.store_order_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('admin', 'sub_admin'))
    );

-- 4. Defense-in-depth trigger: block any non-admin client JWT writes to store_orders
--    even if a permissive RLS policy is ever reintroduced accidentally.
--    service_role / Edge Functions / SECURITY DEFINER RPCs have auth.uid() IS NULL.
CREATE OR REPLACE FUNCTION public.protect_store_orders_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid() AND role IN ('admin', 'sub_admin')
    ) THEN
        RAISE EXCEPTION 'Direct client modification of store_orders is forbidden';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_store_orders_writes ON public.store_orders;
CREATE TRIGGER trg_protect_store_orders_writes
    BEFORE INSERT OR UPDATE ON public.store_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_store_orders_writes();
