-- ============================================================================
-- Store Checkout Security & Automatic Fulfillment Hardening
-- 1. Adds idempotent tracking & gateway reference columns to store_orders
-- 2. Locks down direct client INSERT on store_orders & store_order_items
-- 3. Adds atomic service-role-only complete_store_order() RPC
-- ============================================================================

ALTER TABLE public.store_orders
    ADD COLUMN IF NOT EXISTS payment_gateway TEXT,
    ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT,
    ADD COLUMN IF NOT EXISTS dodo_session_id TEXT,
    ADD COLUMN IF NOT EXISTS stock_decremented BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS coupon_incremented BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_store_orders_razorpay_order_id
    ON public.store_orders (razorpay_order_id)
    WHERE razorpay_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_store_orders_dodo_session_id
    ON public.store_orders (dodo_session_id)
    WHERE dodo_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_store_orders_payment_intent_id
    ON public.store_orders (payment_intent_id)
    WHERE payment_intent_id IS NOT NULL;

-- Ensure status constraint includes all valid lifecycle states
ALTER TABLE public.store_orders
    DROP CONSTRAINT IF EXISTS store_orders_status_check;

ALTER TABLE public.store_orders
    ADD CONSTRAINT store_orders_status_check
    CHECK (status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded'));

-- ── Lock down direct browser INSERT/UPDATE on store_orders & store_order_items ──
-- Orders MUST be created and finalized server-side via Edge Functions (service_role).
DROP POLICY IF EXISTS "User Orders Insert" ON public.store_orders;
DROP POLICY IF EXISTS "User Orders Update" ON public.store_orders;
DROP POLICY IF EXISTS "User Order Items Insert" ON public.store_order_items;
DROP POLICY IF EXISTS "User Order Items Update" ON public.store_order_items;

-- Ensure coupon read policy checks max_uses & expiry as well
DROP POLICY IF EXISTS "Allow public coupon validation" ON public.store_coupons;
CREATE POLICY "Allow public coupon validation"
    ON public.store_coupons FOR SELECT
    USING (
        is_active = true
        AND (valid_until IS NULL OR valid_until > now())
        AND (max_uses IS NULL OR COALESCE(used_count, 0) < max_uses)
    );

-- ── Atomic Idempotent Order Fulfillment RPC (service_role only) ────────────
CREATE OR REPLACE FUNCTION public.complete_store_order(
    p_store_order_id UUID,
    p_payment_intent_id TEXT DEFAULT NULL,
    p_gateway TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_order RECORD;
    v_item RECORD;
    v_was_already_paid BOOLEAN := false;
BEGIN
    IF p_store_order_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'store_order_id is required');
    END IF;

    SELECT *
    INTO v_order
    FROM public.store_orders
    WHERE id = p_store_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Order not found');
    END IF;

    IF v_order.status IN ('cancelled', 'refunded') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Order is ' || v_order.status);
    END IF;

    v_was_already_paid := v_order.status IN ('paid', 'shipped', 'delivered');

    IF v_order.status = 'pending' THEN
        UPDATE public.store_orders
        SET
            status = 'paid',
            payment_intent_id = COALESCE(NULLIF(p_payment_intent_id, ''), payment_intent_id, p_gateway, 'verified'),
            payment_gateway = COALESCE(NULLIF(p_gateway, ''), payment_gateway),
            paid_at = COALESCE(paid_at, now()),
            updated_at = now()
        WHERE id = p_store_order_id;
    ELSIF p_payment_intent_id IS NOT NULL AND p_payment_intent_id <> '' AND (v_order.payment_intent_id IS NULL OR v_order.payment_intent_id = '') THEN
        UPDATE public.store_orders
        SET
            payment_intent_id = p_payment_intent_id,
            payment_gateway = COALESCE(NULLIF(p_gateway, ''), payment_gateway),
            updated_at = now()
        WHERE id = p_store_order_id;
    END IF;

    -- Decrement physical/limited stock once (never touch -1 unlimited digital products)
    IF NOT COALESCE(v_order.stock_decremented, false) THEN
        FOR v_item IN
            SELECT product_id, quantity
            FROM public.store_order_items
            WHERE order_id = p_store_order_id
        LOOP
            UPDATE public.store_products
            SET stock_quantity = GREATEST(0, stock_quantity - v_item.quantity)
            WHERE id = v_item.product_id
              AND stock_quantity IS NOT NULL
              AND stock_quantity >= 0;
        END LOOP;

        UPDATE public.store_orders
        SET stock_decremented = true, updated_at = now()
        WHERE id = p_store_order_id;
    END IF;

    -- Increment coupon usage once atomically
    IF v_order.coupon_id IS NOT NULL AND NOT COALESCE(v_order.coupon_incremented, false) THEN
        UPDATE public.store_coupons
        SET used_count = COALESCE(used_count, 0) + 1
        WHERE id = v_order.coupon_id;

        UPDATE public.store_orders
        SET coupon_incremented = true, updated_at = now()
        WHERE id = p_store_order_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'already_paid', v_was_already_paid,
        'store_order_id', p_store_order_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_store_order(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_store_order(UUID, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.complete_store_order(UUID, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.complete_store_order(UUID, TEXT, TEXT) TO service_role;
