import { useState, useEffect } from 'react';

import { supabase } from '@/integrations/supabase/client';
import { 
    Search, Clock, CheckCircle2, Truck, XCircle, RefreshCw, 
    ChevronDown, ExternalLink, Package, Monitor, X, 
    AlertTriangle, Check, Loader2, Eye, FileText,
    Download, Trash2, Filter, BarChart3, TrendingUp,
    User, Calendar, Euro, FileDown, MoreHorizontal,
    ArrowUpRight, ArrowDownRight, History
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '@/lib/utils';
import { format, startOfMonth, endOfMonth, subDays, isWithinInterval, startOfDay, endOfDay, isToday } from 'date-fns';
import { toast } from 'sonner';
import {
    AreaChart, Area, XAxis, YAxis, CartesianGrid,
    Tooltip as RechartsTooltip, ResponsiveContainer,
    BarChart, Bar, Cell
} from 'recharts';
import { downloadStoreInvoice, formatInvoiceMoney } from '@/lib/invoiceGenerator';

interface OrderItem {
    id: string;
    quantity: number;
    unit_price: number;
    product: {
        id: string;
        title: string;
        type: 'digital' | 'physical';
        images: string[];
        is_bundle?: boolean;
        bundle_items?: string[];
    };
}

interface Order {
    id: string;
    created_at: string;
    subtotal: number;
    tax_amount: number;
    discount_amount: number;
    total_amount: number;
    currency: string;
    regional_amount?: number | null;
    regional_currency?: string | null;
    status: 'pending' | 'paid' | 'shipped' | 'delivered' | 'cancelled' | 'refunded';
    shipping_address: any;
    tracking_number: string | null;
    tracking_url: string | null;
    admin_notes: string | null;
    user_id: string;
    customer?: { display_name: string | null; email: string | null; first_name?: string | null; last_name?: string | null; phone_number?: string | null; };
    order_items?: OrderItem[];
    payment_method: string | null;
    payment_intent_id: string | null;
    is_plan_order?: boolean;
    plan_source?: 'transaction' | 'profile';
    plan_txn_id?: string | null;
    plan_txn_metadata?: Record<string, any> | null;
    plan_id?: string;
    plan_name?: string;
    plan_expiry_date?: string | null;
    included_products?: any[];
}

interface OrderLog {
    id: string;
    action: string;
    previous_state: string;
    new_state: string;
    notes: string;
    created_at: string;
    profiles?: { display_name: string };
}

const statusConfig: Record<string, { label: string; icon: any; color: string; bg: string }> = {
    pending:   { label: 'Pending',   icon: Clock,        color: 'text-amber-600',  bg: 'bg-amber-50 border-amber-100' },
    paid:      { label: 'Paid',      icon: CheckCircle2, color: 'text-indigo-600', bg: 'bg-indigo-50 border-indigo-100' },
    shipped:   { label: 'Shipped',   icon: Truck,        color: 'text-blue-600',   bg: 'bg-blue-50 border-blue-100' },
    delivered: { label: 'Delivered', icon: CheckCircle2, color: 'text-emerald-600',bg: 'bg-emerald-50 border-emerald-100' },
    cancelled: { label: 'Cancelled', icon: XCircle,      color: 'text-rose-600',   bg: 'bg-rose-50 border-rose-100' },
    refunded:  { label: 'Refunded',  icon: RefreshCw,    color: 'text-slate-600',  bg: 'bg-slate-50 border-slate-100' },
};

const ALL_STATUSES = ['all', 'pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded'];

const PAID_STATUSES = new Set<Order['status']>(['paid', 'shipped', 'delivered']);

const APPROX_EUR_RATES: Record<string, number> = {
    EUR: 1,
    USD: 1.08,
    GBP: 0.85,
    INR: 90,
    PKR: 300,
    BDT: 128,
    TRY: 38,
    AED: 3.97,
    SAR: 4.05,
};

const toEurAmount = (amount: number | null | undefined, currency?: string | null): number => {
    const val = Number(amount || 0);
    if (!Number.isFinite(val)) return 0;
    const code = (currency || 'EUR').toUpperCase();
    const rate = APPROX_EUR_RATES[code] || 1;
    return val / rate;
};

export default function OrderManager() {
    const [orders,         setOrders]         = useState<Order[]>([]);
    const [isLoading,      setIsLoading]      = useState(true);
    const [searchQuery,    setSearchQuery]    = useState('');
    const [selectedStatus, setSelectedStatus] = useState('all');
    const [selectedOrder,  setSelectedOrder]  = useState<Order | null>(null);
    const [isUpdating,     setIsUpdating]     = useState(false);

    // Advanced State
    const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
    const [showAnalytics,     setShowAnalytics]     = useState(true);
    const [dateRange,        setDateRange]        = useState<{ start: Date | null, end: Date | null }>({
        start: subDays(new Date(), 30),
        end: new Date()
    });
    const [orderLogs,        setOrderLogs]        = useState<OrderLog[]>([]);
    const [customerHistory,  setCustomerHistory]  = useState<{ count: number, total: number }>({ count: 0, total: 0 });
    const [bundleProducts,   setBundleProducts]   = useState<Record<string, any>>({});

    // Edit panel state
    const [editTracking,  setEditTracking]  = useState('');
    const [editTrackingUrl, setEditTrackingUrl] = useState('');
    const [editNotes,     setEditNotes]     = useState('');
    const [editStatus,    setEditStatus]    = useState('');

    useEffect(() => { 
        fetchOrders(); 
        
        // Setup Real-time listener
        const channel = supabase
            .channel('orders-realtime')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'store_orders' }, () => {
                toast.info('New order received!', { icon: <Package className="w-4 h-4" /> });
                fetchOrders();
            })
            .subscribe();

        return () => { supabase.removeChannel(channel); };
    }, []);

    const fetchOrders = async () => {
        setIsLoading(true);
        try {
            const { data, error } = await (supabase.from('store_orders' as any) as any)
                .select(`
                    *,
                    customer:user_id ( display_name, email, first_name, last_name, phone_number ),
                    payment_method,
                    order_items:store_order_items (
                        id, quantity, unit_price,
                        product:store_products ( id, title, type, images, gst_percentage, is_bundle, bundle_items )
                    )
                `)
                .order('created_at', { ascending: false });

            if (error) {
                console.error('Supabase Query Error:', error);
                throw error;
            }
            const storeOrdersData: Order[] = (data as any) || [];

            // Resolve bundle child products for store order invoices
            const allBundleItemIds = new Set<string>();
            storeOrdersData.forEach((o: any) => {
                o.order_items?.forEach((it: any) => {
                    if (it.product?.is_bundle && Array.isArray(it.product?.bundle_items)) {
                        it.product.bundle_items.forEach((cid: string) => allBundleItemIds.add(cid));
                    }
                });
            });
            if (allBundleItemIds.size > 0) {
                const { data: bRows } = await (supabase.from('store_products' as any) as any)
                    .select('id, title, type, images')
                    .in('id', Array.from(allBundleItemIds));
                const bMap: Record<string, any> = {};
                (bRows || []).forEach((b: any) => { bMap[b.id] = b; });
                setBundleProducts(bMap);
            } else {
                setBundleProducts({});
            }

            // Resolve Global Plus / plan-included Store orders (transactions + admin-granted profiles)
            const planOrdersList: Order[] = [];
            try {
                const { data: pricingSetting } = await (supabase.from('system_settings') as any)
                    .select('value')
                    .eq('key', 'pricing_plans')
                    .maybeSingle();

                const allPlans: any[] = Array.isArray((pricingSetting?.value as any)?.plans)
                    ? (pricingSetting?.value as any).plans
                    : [];
                const planMap = new Map<string, any>(allPlans.map((p: any) => [p.id, p]));
                const qualifyingPlanIds = allPlans
                    .filter((p: any) => p.id === 'global_plus' || (Array.isArray(p.includedProductIds) && p.includedProductIds.length > 0))
                    .map((p: any) => p.id);
                if (!qualifyingPlanIds.includes('global_plus')) qualifyingPlanIds.push('global_plus');

                const allIncludedIds = new Set<string>();
                qualifyingPlanIds.forEach((pid) => {
                    const p = planMap.get(pid);
                    (p?.includedProductIds || []).forEach((id: string) => allIncludedIds.add(id));
                });

                const directMap = new Map<string, any>();
                const childIds: string[] = [];
                if (allIncludedIds.size > 0) {
                    const { data: pRows } = await (supabase.from('store_products' as any) as any)
                        .select('id, title, type, images, is_bundle, bundle_items')
                        .in('id', Array.from(allIncludedIds));
                    (pRows || []).forEach((pr: any) => {
                        directMap.set(pr.id, pr);
                        if (pr.is_bundle && Array.isArray(pr.bundle_items)) {
                            pr.bundle_items.forEach((cid: string) => childIds.push(cid));
                        }
                    });
                }
                const childMap = new Map<string, any>();
                if (childIds.length > 0) {
                    const { data: cRows } = await (supabase.from('store_products' as any) as any)
                        .select('id, title, type, images')
                        .in('id', childIds);
                    (cRows || []).forEach((cr: any) => childMap.set(cr.id, cr));
                }

                const resolveBooksForPlan = (pid: string): any[] => {
                    const p = planMap.get(pid);
                    const ids: string[] = Array.isArray(p?.includedProductIds) ? p.includedProductIds : [];
                    const list: any[] = [];
                    const seen = new Set<string>();
                    ids.forEach((id) => {
                        const pr = directMap.get(id);
                        if (!pr) return;
                        if (pr.is_bundle && Array.isArray(pr.bundle_items)) {
                            pr.bundle_items.forEach((cid: string) => {
                                const child = childMap.get(cid);
                                if (child && !seen.has(child.id)) {
                                    seen.add(child.id);
                                    list.push(child);
                                }
                            });
                        } else if (!seen.has(pr.id)) {
                            seen.add(pr.id);
                            list.push(pr);
                        }
                    });
                    return list;
                };

                const [{ data: planTxns }, { data: planProfiles }] = await Promise.all([
                    (supabase.from('transactions') as any)
                        .select('id, user_id, plan_id, amount, currency, payment_method, provider_transaction_id, status, created_at, metadata')
                        .in('plan_id', qualifyingPlanIds)
                        .in('status', ['completed', 'refunded', 'failed', 'pending'])
                        .order('created_at', { ascending: false })
                        .limit(200),
                    (supabase.from('profiles') as any)
                        .select('id, display_name, email, first_name, last_name, phone_number, selected_plan, subscription_expiry_date, updated_at')
                        .in('selected_plan', qualifyingPlanIds)
                        .limit(200),
                ]);

                const visiblePlanTxns = (planTxns || []).filter(
                    (t: any) => t.status === 'completed' || t.status === 'refunded' || Boolean(t.metadata?.store_admin_status)
                );

                const txnUserIds = Array.from(new Set(visiblePlanTxns.map((t: any) => t.user_id).filter(Boolean)));
                const profileMap = new Map<string, any>();
                (planProfiles || []).forEach((pr: any) => profileMap.set(pr.id, pr));

                const missingUserIds = txnUserIds.filter((uid) => !profileMap.has(uid as string));
                if (missingUserIds.length > 0) {
                    const { data: extraProfiles } = await (supabase.from('profiles') as any)
                        .select('id, display_name, email, first_name, last_name, phone_number, selected_plan, subscription_expiry_date, updated_at')
                        .in('id', missingUserIds);
                    (extraProfiles || []).forEach((pr: any) => profileMap.set(pr.id, pr));
                }

                const usersWithTxn = new Set<string>();
                visiblePlanTxns.forEach((txn: any) => {
                    const adminOverride = txn.metadata?.store_admin_status;
                    const mappedStatus: Order['status'] =
                        adminOverride && statusConfig[adminOverride]
                            ? (adminOverride as Order['status'])
                            : txn.status === 'completed'
                                ? 'paid'
                                : txn.status === 'refunded'
                                    ? 'refunded'
                                    : txn.status === 'failed'
                                        ? 'cancelled'
                                        : 'pending';
                    if (mappedStatus === 'paid') {
                        usersWithTxn.add(`${txn.user_id}:${txn.plan_id}`);
                    }
                    const p = planMap.get(txn.plan_id);
                    const cust = profileMap.get(txn.user_id);
                    const includedList = resolveBooksForPlan(txn.plan_id);
                    planOrdersList.push({
                        id: `GP-${txn.id}`,
                        created_at: txn.created_at || new Date().toISOString(),
                        subtotal: Number(txn.amount || 0),
                        tax_amount: 0,
                        discount_amount: 0,
                        total_amount: Number(txn.amount || 0),
                        currency: (txn.currency || 'EUR').toUpperCase(),
                        status: mappedStatus,
                        shipping_address: null,
                        tracking_number: null,
                        tracking_url: null,
                        admin_notes: txn.metadata?.admin_notes || null,
                        user_id: txn.user_id,
                        customer: cust || { display_name: 'Student', email: '' },
                        order_items: [],
                        payment_method: txn.payment_method || 'SECURE GATEWAY',
                        payment_intent_id: txn.provider_transaction_id || null,
                        is_plan_order: true,
                        plan_source: 'transaction',
                        plan_txn_id: txn.id,
                        plan_txn_metadata: txn.metadata || {},
                        plan_id: txn.plan_id,
                        plan_name: p?.name || 'Global Plus',
                        plan_expiry_date: cust?.subscription_expiry_date || null,
                        included_products: includedList,
                    });
                });

                (planProfiles || []).forEach((pr: any) => {
                    const key = `${pr.id}:${pr.selected_plan}`;
                    if (usersWithTxn.has(key)) return;
                    const expiryOk = !pr.subscription_expiry_date || new Date(pr.subscription_expiry_date).getTime() > Date.now();
                    if (!expiryOk) return;
                    const p = planMap.get(pr.selected_plan);
                    const includedList = resolveBooksForPlan(pr.selected_plan);
                    if (includedList.length === 0 && pr.selected_plan !== 'global_plus') return;
                    planOrdersList.push({
                        id: `GP-${pr.id}`,
                        created_at: pr.updated_at || new Date().toISOString(),
                        subtotal: 0,
                        tax_amount: 0,
                        discount_amount: 0,
                        total_amount: 0,
                        currency: 'EUR',
                        status: 'paid',
                        shipping_address: null,
                        tracking_number: null,
                        tracking_url: null,
                        admin_notes: 'Plan pass active on student profile',
                        user_id: pr.id,
                        customer: pr,
                        order_items: [],
                        payment_method: 'GLOBAL PLUS PASS',
                        payment_intent_id: null,
                        is_plan_order: true,
                        plan_source: 'profile',
                        plan_txn_id: null,
                        plan_txn_metadata: null,
                        plan_id: pr.selected_plan,
                        plan_name: p?.name || 'Global Plus',
                        plan_expiry_date: pr.subscription_expiry_date || null,
                        included_products: includedList,
                    });
                });
            } catch (planErr) {
                console.warn('Could not load Global Plus pass orders:', planErr);
            }

            const merged = [...planOrdersList, ...storeOrdersData].sort(
                (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            );
            setOrders(merged);
        } catch (err: any) {
            console.error('Order Load Error Details:', err);
            toast.error(
                err.code === 'PGRST204' 
                ? 'Database schema out of sync. Please run the migration script.' 
                : 'Failed to load orders: ' + (err.message || 'Unknown error')
            );
        } finally {
            setIsLoading(false);
        }
    };

    const openOrder = async (order: Order) => {
        setSelectedOrder(order);
        setEditTracking(order.tracking_number || '');
        setEditTrackingUrl(order.tracking_url || '');
        setEditNotes(order.admin_notes || '');
        setEditStatus(order.status);
        
        if (order.is_plan_order) {
            setOrderLogs([]);
        } else {
            fetchOrderLogs(order.id);
        }
        fetchCustomerHistory(order.user_id);
    };

    const fetchOrderLogs = async (orderId: string) => {
        const { data } = await supabase
            .from('store_order_logs' as any)
            .select('*, profiles:admin_id(display_name)')
            .eq('order_id', orderId)
            .order('created_at', { ascending: false });
        setOrderLogs((data as any) || []);
    };

    const fetchCustomerHistory = async (userId: string) => {
        const { data } = await supabase
            .from('store_orders' as any)
            .select('total_amount')
            .eq('user_id', userId)
            .in('status', ['paid', 'shipped', 'delivered']);
        
        if (data) {
            setCustomerHistory({
                count: data.length,
                total: data.reduce((sum, o: any) => sum + Number(o.total_amount), 0)
            });
        }
    };

    const saveOrder = async () => {
        if (!selectedOrder) return;
        setIsUpdating(true);
        
        const oldStatus = selectedOrder.status;
        const newStatus = editStatus;

        if (selectedOrder.is_plan_order) {
            try {
                const txnStatus =
                    newStatus === 'paid' || newStatus === 'shipped' || newStatus === 'delivered'
                        ? 'completed'
                        : newStatus === 'refunded'
                            ? 'refunded'
                            : newStatus === 'cancelled'
                                ? 'failed'
                                : 'pending';
                const shouldRevoke = newStatus === 'cancelled' || newStatus === 'refunded' || newStatus === 'pending';

                if (selectedOrder.plan_source === 'transaction' && selectedOrder.plan_txn_id) {
                    const nextMetadata = {
                        ...(selectedOrder.plan_txn_metadata || {}),
                        store_admin_status: newStatus,
                        admin_notes: editNotes || null,
                        admin_updated_at: new Date().toISOString(),
                        previous_status: oldStatus,
                    };
                    const { error: txnErr } = await (supabase.from('transactions') as any)
                        .update({ status: txnStatus, metadata: nextMetadata })
                        .eq('id', selectedOrder.plan_txn_id);
                    if (txnErr) throw txnErr;
                }

                if (shouldRevoke) {
                    let profileQuery = (supabase.from('profiles') as any)
                        .update({
                            selected_plan: 'explorer',
                            subscription_tier: 'initiate',
                            subscription_expiry_date: null,
                        })
                        .eq('id', selectedOrder.user_id);

                    if (selectedOrder.plan_source === 'transaction' && selectedOrder.plan_id) {
                        profileQuery = profileQuery.eq('selected_plan', selectedOrder.plan_id);
                    }

                    const { error: profErr } = await profileQuery;
                    if (profErr) throw profErr;

                    if (selectedOrder.plan_source === 'profile' && selectedOrder.plan_id) {
                        await (supabase.from('transactions') as any)
                            .update({
                                status: txnStatus,
                                metadata: {
                                    store_admin_status: newStatus,
                                    admin_notes: editNotes || null,
                                    admin_updated_at: new Date().toISOString(),
                                },
                            })
                            .eq('user_id', selectedOrder.user_id)
                            .eq('plan_id', selectedOrder.plan_id)
                            .eq('status', 'completed');
                    }

                    toast.success(`${selectedOrder.plan_name || 'Global Plus'} marked ${newStatus} and Store books access revoked!`);
                } else {
                    const baseDate = selectedOrder.plan_expiry_date && new Date(selectedOrder.plan_expiry_date).getTime() > Date.now()
                        ? new Date(selectedOrder.plan_expiry_date)
                        : (() => {
                            const d = new Date(selectedOrder.created_at || Date.now());
                            d.setFullYear(d.getFullYear() + 1);
                            if (d.getTime() <= Date.now()) {
                                const future = new Date();
                                future.setFullYear(future.getFullYear() + 1);
                                return future;
                            }
                            return d;
                        })();

                    const { error: profErr } = await (supabase.from('profiles') as any)
                        .update({
                            selected_plan: selectedOrder.plan_id || 'global_plus',
                            subscription_tier: 'global',
                            subscription_expiry_date: baseDate.toISOString(),
                        })
                        .eq('id', selectedOrder.user_id);
                    if (profErr) throw profErr;

                    toast.success(`${selectedOrder.plan_name || 'Global Plus'} pass updated!`);
                }

                await fetchOrders();
                setSelectedOrder(null);
            } catch (err: any) {
                toast.error('Failed to update pass: ' + (err.message || 'Unknown error'));
            } finally {
                setIsUpdating(false);
            }
            return;
        }

        const { error } = await (supabase.from('store_orders' as any) as any)
            .update({
                status: newStatus,
                tracking_number: editTracking || null,
                tracking_url: editTrackingUrl || null,
                admin_notes: editNotes || null,
            })
            .eq('id', selectedOrder.id);

        if (error) {
            toast.error('Update failed: ' + error.message);
        } else {
            // Log the change
            if (oldStatus !== newStatus) {
                const { data: { user } } = await supabase.auth.getUser();
                await supabase.from('store_order_logs' as any).insert([{
                    order_id: selectedOrder.id,
                    admin_id: user?.id,
                    action: 'status_change',
                    previous_state: oldStatus,
                    new_state: newStatus,
                    notes: editNotes || 'Status updated by admin'
                }]);
            }

            toast.success('Order updated!');
            fetchOrders(); 
            setSelectedOrder(null);
        }
        setIsUpdating(false);
    };

    const quickStatus = async (orderId: string, newStatus: string) => {
        const order = orders.find(o => o.id === orderId);
        if (!order) return;

        const { error } = await (supabase.from('store_orders' as any) as any)
            .update({ status: newStatus })
            .eq('id', orderId);
            
        if (error) { toast.error('Update failed'); return; }

        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from('store_order_logs' as any).insert([{
            order_id: orderId,
            admin_id: user?.id,
            action: 'quick_status',
            previous_state: order.status,
            new_state: newStatus,
            notes: 'Quick status update from table'
        }]);

        toast.success(`Order marked as ${newStatus}`);
        fetchOrders();
    };

    const batchUpdateStatus = async (newStatus: string) => {
        const updatableIds = selectedOrderIds.filter(id => !id.startsWith('GP-'));
        if (updatableIds.length === 0) {
            toast.info('Plan pass orders cannot be bulk-updated here.');
            return;
        }
        setIsUpdating(true);
        try {
            const { error } = await supabase
                .from('store_orders' as any)
                .update({ status: newStatus })
                .in('id', updatableIds);
            
            if (error) throw error;
            
            toast.success(`${updatableIds.length} orders updated to ${newStatus}`);
            setSelectedOrderIds([]);
            fetchOrders();
        } catch (e: any) {
            toast.error(e.message);
        } finally {
            setIsUpdating(false);
        }
    };

    const exportToCSV = () => {
        const items = selectedOrderIds.length > 0 
            ? orders.filter(o => selectedOrderIds.includes(o.id))
            : filtered;

        const headers = [
            'Order ID', 'Date', 'Customer', 'Email', 
            'Items Purchased', 'Subtotal', 'Tax/GST', 
            'Discount', 'Net Revenue', 'Grand Total', 
            'Status', 'Payment Method', 'Transaction ID', 
            'Shipping Address', 'Admin Notes'
        ];

        const csvContent = [
            headers.join(','),
            ...items.map(o => {
                const itemTitles = o.is_plan_order
                    ? `${o.plan_name || 'Global Plus'} Pass${o.included_products?.length ? ` (${o.included_products.map((p: any) => p.title).join(', ')})` : ''}`
                    : (o.order_items?.map(i => `${i.product?.title || 'Item'} (x${i.quantity})`).join(' | ') || '');
                const netRevenue = (Number(o.total_amount) - Number(o.tax_amount || 0)).toFixed(2);
                const addr = o.shipping_address ? `${o.shipping_address.address}, ${o.shipping_address.city}, ${o.shipping_address.country}` : 'N/A';
                
                return [
                    `"${o.id}"`,
                    `"${format(new Date(o.created_at), 'yyyy-MM-dd HH:mm:ss')}"`,
                    `"${o.customer?.display_name || ''}"`,
                    `"${o.customer?.email || ''}"`,
                    `"${itemTitles.replace(/"/g, '""')}"`,
                    o.subtotal || o.total_amount,
                    o.tax_amount || 0,
                    o.discount_amount || 0,
                    netRevenue,
                    o.total_amount,
                    `"${o.status.toUpperCase()}"`,
                    `"${o.payment_method || 'SECURE'}"`,
                    `"${o.payment_intent_id || 'N/A'}"`,
                    `"${addr.replace(/"/g, '""')}"`,
                    `"${(o.admin_notes || '').replace(/"/g, '""')}"`
                ].join(',');
            })
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.setAttribute('download', `italostudy_detailed_orders_${format(new Date(), 'yyyyMMdd_HHmm')}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const generateMarketReport = () => {
        // Daily aggregation for the last 30 days (paid/fulfilled orders only)
        const paidOrders = orders.filter(o => PAID_STATUSES.has(o.status));
        const days = Array.from({ length: 30 }, (_, i) => {
            const d = subDays(new Date(), i);
            const dateStr = format(d, 'yyyy-MM-dd');
            const dayOrders = paidOrders.filter(o => format(new Date(o.created_at), 'yyyy-MM-dd') === dateStr);
            
            return {
                date: dateStr,
                count: dayOrders.length,
                revenue: dayOrders.reduce((sum, o) => sum + toEurAmount(o.total_amount, o.currency), 0),
                tax: dayOrders.reduce((sum, o) => sum + toEurAmount(o.tax_amount, o.currency), 0),
                net: dayOrders.reduce((sum, o) => sum + toEurAmount(Number(o.total_amount) - Number(o.tax_amount || 0), o.currency), 0)
            };
        }).reverse();

        const headers = ['Date', 'Order Count', 'Gross Revenue (€)', 'Tax Collected (€)', 'Net Profit (€)'];
        const csvContent = [
            headers.join(','),
            ...days.map(d => [
                d.date,
                d.count,
                d.revenue.toFixed(2),
                d.tax.toFixed(2),
                d.net.toFixed(2)
            ].join(','))
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.setAttribute('download', `italostudy_market_report_${format(new Date(), 'yyyyMMdd')}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
        toast.success('Market report generated for the last 30 days!');
    };

    const generateInvoice = (order: Order) => {
        const profileName =
            order.customer?.first_name || order.customer?.last_name
                ? `${order.customer?.first_name || ''} ${order.customer?.last_name || ''}`.trim()
                : order.customer?.display_name;

        downloadStoreInvoice({
            id: order.id,
            created_at: order.created_at,
            subtotal: order.subtotal,
            tax_amount: order.tax_amount,
            discount_amount: order.discount_amount,
            total_amount: order.total_amount,
            currency: order.currency,
            regional_amount: order.regional_amount,
            regional_currency: order.regional_currency,
            payment_method: order.payment_method,
            shipping_address: order.shipping_address,
            order_items: order.order_items,
            bundleProducts,
            is_plan_order: order.is_plan_order,
            plan_id: order.plan_id,
            plan_name: order.plan_name,
            plan_expiry_date: order.plan_expiry_date,
            included_products: order.included_products,
            customer: {
                name: order.shipping_address?.name || profileName || 'Valued Customer',
                email: order.customer?.email || '',
                phone: order.shipping_address?.phone || order.customer?.phone_number || '',
            },
        });
    };

    const filtered = orders.filter(o => {
        const q = searchQuery.toLowerCase();
        const matchSearch = !q ||
            o.customer?.display_name?.toLowerCase().includes(q) ||
            o.customer?.email?.toLowerCase().includes(q) ||
            o.id.toLowerCase().includes(q);
        const matchStatus = selectedStatus === 'all' || o.status === selectedStatus;
        
        // Advanced Filters
        const orderDate = new Date(o.created_at);
        const matchDate = (!dateRange.start || orderDate >= startOfDay(dateRange.start)) && 
                          (!dateRange.end || orderDate <= endOfDay(dateRange.end));

        return matchSearch && matchStatus && matchDate;
    });

    // Analytics Prep (paid/fulfilled orders only, normalized to EUR)
    const paidOrders = orders.filter(o => PAID_STATUSES.has(o.status));
    const analyticsData = Array.from({ length: 14 }, (_, i) => {
        const d = subDays(new Date(), 13 - i);
        const dayKey = format(d, 'yyyy-MM-dd');
        const dateStr = format(d, 'MMM dd');
        const dayOrders = paidOrders.filter(o => format(new Date(o.created_at), 'yyyy-MM-dd') === dayKey);
        return {
            name: dateStr,
            revenue: Number(dayOrders.reduce((sum, o) => sum + toEurAmount(o.total_amount, o.currency), 0).toFixed(2)),
            count: dayOrders.length
        };
    });

    // Stats
    const stats = {
        total: orders.length,
        pending: orders.filter(o => o.status === 'pending').length,
        paid: orders.filter(o => o.status === 'paid').length,
        shipped: orders.filter(o => o.status === 'shipped').length,
    };

    return (
        <div className="space-y-6">
            {/* Stats */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                    { label: 'Total Orders', value: stats.total, color: 'text-[#0f172a]' },
                    { label: 'Pending', value: stats.pending, color: 'text-amber-600' },
                    { label: 'Paid', value: stats.paid, color: 'text-indigo-600' },
                    { label: 'Shipped', value: stats.shipped, color: 'text-blue-600' },
                ].map((s, i) => (
                    <div key={i} className="bg-white rounded-2xl border border-slate-100 p-5">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{s.label}</p>
                        <p className={cn("text-3xl font-black mt-1", s.color)}>{s.value}</p>
                    </div>
                ))}
            </div>

            {/* Analytics Dashboard */}
            {showAnalytics && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} className="overflow-hidden">
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 bg-[#0f172a] rounded-[2.5rem] p-8 text-white shadow-2xl">
                        <div className="lg:col-span-2 space-y-6">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <TrendingUp className="w-4 h-4 text-emerald-400" />
                                    <h3 className="text-sm font-black uppercase tracking-widest">Revenue Performance (14 Days)</h3>
                                </div>
                                <div className="flex items-center gap-4 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                    <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-indigo-500" /> Revenue</div>
                                    <div className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Orders</div>
                                </div>
                            </div>
                            <div className="h-64 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={analyticsData}>
                                        <defs>
                                            <linearGradient id="colorRev" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3}/>
                                                <stop offset="95%" stopColor="#6366f1" stopOpacity={0}/>
                                            </linearGradient>
                                        </defs>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                                        <XAxis dataKey="name" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} />
                                        <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(v) => `€${v}`} />
                                        <RechartsTooltip 
                                            contentStyle={{ backgroundColor: '#1e293b', border: 'none', borderRadius: '12px', fontSize: '10px', color: '#fff' }}
                                            itemStyle={{ color: '#fff' }}
                                        />
                                        <Area type="monotone" dataKey="revenue" stroke="#6366f1" strokeWidth={3} fillOpacity={1} fill="url(#colorRev)" />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </div>
                        </div>
                        <div className="space-y-6 border-l border-slate-800 pl-8">
                            <h3 className="text-sm font-black uppercase tracking-widest text-slate-400">Conversion Core</h3>
                            <div className="space-y-4">
                                {paidOrders.length === 0 ? (
                                    <div className="p-4 rounded-2xl bg-white/5 border border-white/5 text-xs text-slate-400">
                                        No paid conversions yet.
                                    </div>
                                ) : paidOrders.slice(0, 3).map(o => {
                                    const created = new Date(o.created_at);
                                    const dateLabel = isToday(created)
                                        ? `${format(created, 'HH:mm')} · Today`
                                        : format(created, 'dd MMM · HH:mm');
                                    return (
                                        <div key={o.id} className="flex items-center justify-between p-4 rounded-2xl bg-white/5 border border-white/5">
                                            <div className="flex items-center gap-3">
                                                <div className="w-8 h-8 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-400 text-xs font-bold">
                                                    {o.customer?.display_name?.charAt(0) || 'U'}
                                                </div>
                                                <div>
                                                    <p className="text-xs font-bold truncate w-24">{o.customer?.display_name || 'Guest'}</p>
                                                    <p className="text-[9px] text-slate-500">{dateLabel}</p>
                                                </div>
                                            </div>
                                            <p className="text-xs font-black text-emerald-400">+{formatInvoiceMoney(o.total_amount, o.currency)}</p>
                                        </div>
                                    );
                                })}
                                <button 
                                    onClick={generateMarketReport}
                                    className="w-full py-4 rounded-2xl bg-white text-[#0f172a] text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-slate-100 transition-all shadow-sm"
                                >
                                    Full Market Report <ArrowUpRight className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    </div>
                </motion.div>
            )}

            {/* Filters & Actions */}
            <div className="bg-white rounded-3xl border border-slate-100 p-6 flex flex-col gap-6 shadow-sm">
                <div className="flex flex-col md:flex-row gap-4">
                    <div className="relative flex-1">
                        <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <input
                            placeholder="Filter by customer, email or ID..."
                            className="w-full pl-11 pr-4 h-12 rounded-2xl bg-slate-50 border border-slate-100 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                        />
                    </div>
                    <div className="flex gap-2">
                        <button onClick={() => setShowAnalytics(!showAnalytics)} className={cn("px-4 rounded-2xl border flex items-center gap-2 text-[10px] font-black uppercase tracking-widest transition-all", showAnalytics ? "bg-indigo-50 border-indigo-200 text-indigo-600" : "bg-white border-slate-100 text-slate-400")}>
                            <BarChart3 className="w-3.5 h-3.5" /> {showAnalytics ? 'Hide Analytics' : 'Show Analytics'}
                        </button>
                        <button onClick={exportToCSV} className="px-4 rounded-2xl border border-slate-100 bg-white text-slate-600 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest hover:bg-slate-50">
                            <Download className="w-3.5 h-3.5" /> Export CSV
                        </button>
                    </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-50">
                    <div className="flex flex-wrap gap-1.5">
                        {ALL_STATUSES.map(s => (
                            <button
                                key={s}
                                onClick={() => setSelectedStatus(s)}
                                className={cn(
                                    "px-4 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all border",
                                    selectedStatus === s
                                        ? "bg-[#0f172a] text-white border-[#0f172a] shadow-lg shadow-slate-200"
                                        : "bg-white text-slate-400 border-slate-100 hover:border-slate-200"
                                )}
                            >
                                {s}
                            </button>
                        ))}
                    </div>

                    <div className="flex items-center gap-4">
                        <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-50 border border-slate-100">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            <select 
                                className="bg-transparent text-[10px] font-black uppercase tracking-widest text-slate-600 focus:outline-none"
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === '7') setDateRange({ start: subDays(new Date(), 7), end: new Date() });
                                    if (val === '30') setDateRange({ start: subDays(new Date(), 30), end: new Date() });
                                    if (val === 'all') setDateRange({ start: null, end: null });
                                }}
                            >
                                <option value="30">Last 30 Days</option>
                                <option value="7">Last 7 Days</option>
                                <option value="all">All Time</option>
                            </select>
                        </div>
                    </div>
                </div>
            </div>

            {/* Bulk Action Bar */}
            <AnimatePresence>
                {selectedOrderIds.length > 0 && (
                    <motion.div initial={{ y: 50, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 50, opacity: 0 }}
                        className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] bg-[#0f172a] rounded-3xl p-3 flex items-center gap-6 shadow-2xl border border-white/10"
                    >
                        <div className="px-4 border-r border-white/10">
                            <p className="text-[10px] font-black text-indigo-400 uppercase tracking-widest">{selectedOrderIds.length} Selected</p>
                        </div>
                        <div className="flex items-center gap-2">
                            <button onClick={() => batchUpdateStatus('paid')} className="px-4 py-2 rounded-xl bg-white/5 text-white text-[9px] font-black uppercase tracking-widest hover:bg-white/10">Mark Paid</button>
                            <button onClick={() => batchUpdateStatus('shipped')} className="px-4 py-2 rounded-xl bg-white/5 text-white text-[9px] font-black uppercase tracking-widest hover:bg-white/10">Mark Shipped</button>
                            <button onClick={() => setSelectedOrderIds([])} className="p-2 text-slate-400 hover:text-white"><X className="w-4 h-4" /></button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Orders Table */}
            <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-widest text-slate-400">
                            <tr>
                                <th className="px-6 py-4">
                                    <input type="checkbox" 
                                        className="rounded border-slate-200 text-indigo-600 focus:ring-indigo-500"
                                        checked={selectedOrderIds.length === filtered.length && filtered.length > 0}
                                        onChange={(e) => {
                                            if (e.target.checked) setSelectedOrderIds(filtered.map(o => o.id));
                                            else setSelectedOrderIds([]);
                                        }}
                                    />
                                </th>
                                <th className="px-6 py-4">Order ID</th>
                                <th className="px-6 py-4">Customer</th>
                                <th className="px-6 py-4">Items</th>
                                <th className="px-6 py-4">Total</th>
                                <th className="px-6 py-4 text-center">Status</th>
                                <th className="px-6 py-4">Date</th>
                                <th className="px-6 py-4 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                            {isLoading ? (
                                [...Array(5)].map((_, i) => (
                                    <tr key={i}><td colSpan={7} className="px-6 py-5">
                                        <div className="h-4 bg-slate-50 rounded-full animate-pulse" />
                                    </td></tr>
                                ))
                            ) : filtered.length === 0 ? (
                                <tr><td colSpan={7} className="px-6 py-20 text-center text-slate-400 font-medium">
                                    No orders found.
                                </td></tr>
                            ) : filtered.map(order => {
                                const conf = statusConfig[order.status] || statusConfig.pending;
                                const Icon = conf.icon;
                                const hasPhysical = order.order_items?.some(i => i.product?.type === 'physical');
                                return (
                                    <tr key={order.id} className={cn("hover:bg-slate-50/50 transition-colors group", selectedOrderIds.includes(order.id) && "bg-indigo-50/30")}>
                                        <td className="px-6 py-4">
                                            <input type="checkbox" 
                                                className="rounded border-slate-200 text-indigo-600 focus:ring-indigo-500"
                                                checked={selectedOrderIds.includes(order.id)}
                                                onChange={(e) => {
                                                    if (e.target.checked) setSelectedOrderIds([...selectedOrderIds, order.id]);
                                                    else setSelectedOrderIds(selectedOrderIds.filter(id => id !== order.id));
                                                }}
                                            />
                                        </td>
                                        <td className="px-6 py-4 text-[11px] font-black text-slate-400 font-mono">
                                            #{order.is_plan_order ? `GP-${order.id.replace(/^GP-/i, '').split('-')[0].toUpperCase()}` : order.id.split('-')[0].toUpperCase()}
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 font-bold text-xs uppercase shrink-0">
                                                    {order.customer?.display_name?.charAt(0) || 'U'}
                                                </div>
                                                <div>
                                                    <p className="text-sm font-black text-slate-900 leading-none">{order.customer?.display_name || '—'}</p>
                                                    <p className="text-[10px] text-slate-400 font-medium mt-0.5">{order.customer?.email || '—'}</p>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            {order.is_plan_order ? (
                                                <div className="flex gap-1 flex-wrap items-center">
                                                    <span className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-800 text-[9px] font-black uppercase">
                                                        {order.plan_name || 'Global Plus'}
                                                    </span>
                                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-black bg-slate-100 text-slate-600">
                                                        {order.included_products?.length || 0} Books
                                                    </span>
                                                </div>
                                            ) : (
                                                <div className="flex gap-1 flex-wrap">
                                                    {order.order_items?.slice(0, 2).map((item, i) => (
                                                        <span key={i} className={cn(
                                                            "flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-black uppercase",
                                                            item.product?.type === 'digital' ? 'bg-[#0f172a] text-white' : 'bg-slate-100 text-slate-600'
                                                        )}>
                                                            {item.product?.type === 'digital' ? <Monitor className="w-2.5 h-2.5" /> : <Package className="w-2.5 h-2.5" />}
                                                            {item.product?.title?.split(' ').slice(0, 2).join(' ')}
                                                        </span>
                                                    ))}
                                                    {(order.order_items?.length || 0) > 2 && (
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-black bg-slate-100 text-slate-500">
                                                            +{(order.order_items?.length || 0) - 2}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </td>
                                        <td className="px-6 py-4">
                                            <p className="text-sm font-black text-[#0f172a]">{formatInvoiceMoney(order.total_amount, order.currency)}</p>
                                            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{order.payment_method || 'SECURE'}</p>
                                        </td>
                                        <td className="px-6 py-4 flex justify-center">
                                            <span className={cn("flex items-center gap-1.5 w-fit px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border", conf.bg, conf.color)}>
                                                <Icon className="w-3 h-3" /> {conf.label}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4">
                                            <span className="text-xs font-bold text-slate-400">{format(new Date(order.created_at), 'dd MMM yyyy')}</span>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center justify-end gap-2">
                                                <button onClick={() => generateInvoice(order)} title="Download Invoice"
                                                    className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 transition-all">
                                                    <FileDown className="w-4 h-4" />
                                                </button>
                                                <button onClick={() => openOrder(order)}
                                                    className="h-8 w-8 rounded-lg flex items-center justify-center bg-slate-50 text-slate-400 hover:bg-[#0f172a] hover:text-white transition-all">
                                                    <Eye className="w-4 h-4" />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* ── Order Management Panel ──────────── */}
            <AnimatePresence>
                {selectedOrder && (
                    <div className="fixed inset-0 z-50">
                        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-[#0f172a]/40 backdrop-blur-sm"
                            onClick={() => setSelectedOrder(null)} />
                        <motion.div initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }}
                            transition={{ type: 'spring', damping: 28, stiffness: 220 }}
                            className="absolute right-0 top-0 bottom-0 w-full max-w-lg bg-white shadow-2xl flex flex-col"
                        >
                            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
                                <div>
                                    <h2 className="font-black text-base text-[#0f172a]">Manage Order</h2>
                                    <p className="text-[10px] text-slate-400 font-bold tracking-widest uppercase">
                                        #{selectedOrder.is_plan_order ? `GP-${selectedOrder.id.replace(/^GP-/i, '').split('-')[0].toUpperCase()}` : selectedOrder.id.split('-')[0].toUpperCase()}
                                    </p>
                                </div>
                                <button onClick={() => setSelectedOrder(null)} className="p-2 hover:bg-slate-50 rounded-xl transition-colors">
                                    <X className="w-5 h-5 text-slate-400" />
                                </button>
                            </div>

                            <div className="flex-1 overflow-y-auto p-6 space-y-8">
                                {/* ── Financial Breakdown ── */}
                                <div className="bg-[#0f172a] rounded-3xl p-6 text-white space-y-4">
                                    <div className="flex items-center justify-between">
                                        <p className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400">Order Totals</p>
                                        <button onClick={() => generateInvoice(selectedOrder)} className="flex items-center gap-1 text-[9px] font-black text-indigo-400 uppercase tracking-widest hover:text-white transition-colors">
                                            <FileText className="w-3 h-3" /> Invoice
                                        </button>
                                    </div>
                                    <div className="space-y-2">
                                        <div className="flex justify-between text-xs font-semibold text-slate-400">
                                            <span>Subtotal</span>
                                            <span className="text-white">{formatInvoiceMoney(selectedOrder.subtotal ?? selectedOrder.total_amount, selectedOrder.currency)}</span>
                                        </div>
                                        <div className="flex justify-between text-xs font-semibold text-slate-400">
                                            <span>Tax (GST)</span>
                                            <span className="text-white">{formatInvoiceMoney(selectedOrder.tax_amount || 0, selectedOrder.currency)}</span>
                                        </div>
                                        {selectedOrder.discount_amount > 0 && (
                                            <div className="flex justify-between text-xs font-bold text-emerald-400">
                                                <span>Coupon Discount</span>
                                                <span>- {formatInvoiceMoney(selectedOrder.discount_amount, selectedOrder.currency)}</span>
                                            </div>
                                        )}
                                        <div className="flex justify-between text-xs font-bold text-emerald-400 pt-2 border-t border-white/5">
                                            <span>Net Revenue</span>
                                            <span>{formatInvoiceMoney(Number(selectedOrder.total_amount) - Number(selectedOrder.tax_amount || 0), selectedOrder.currency)}</span>
                                        </div>
                                        <div className="border-t border-white/10 pt-3 mt-3 flex justify-between items-center">
                                            <div className="flex flex-col">
                                                <span className="font-black text-[11px] uppercase tracking-widest text-slate-400">Grand Total</span>
                                                <span className="text-[9px] font-bold text-indigo-400 uppercase tracking-[0.1em] mt-1">
                                                    {selectedOrder.payment_method || 'SECURE GATEWAY'} 
                                                    {selectedOrder.payment_intent_id && ` (${selectedOrder.payment_intent_id.slice(0, 8)}...)`}
                                                </span>
                                            </div>
                                            <span className="text-2xl font-black">{formatInvoiceMoney(selectedOrder.total_amount, selectedOrder.currency)}</span>
                                        </div>
                                    </div>
                                </div>

                                {selectedOrder.is_plan_order && (
                                    <div className="space-y-3">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">
                                            {selectedOrder.plan_name || 'Global Plus'} — Included Store Books ({selectedOrder.included_products?.length || 0})
                                        </p>
                                        <div className="space-y-2 bg-amber-50/60 border border-amber-200/80 rounded-2xl p-4">
                                            {(selectedOrder.included_products || []).length === 0 ? (
                                                <p className="text-xs text-slate-500">No store books linked to this plan yet.</p>
                                            ) : (
                                                (selectedOrder.included_products || []).map((prod: any) => (
                                                    <div key={prod.id} className="flex items-center justify-between gap-2 text-xs font-bold text-slate-800 bg-white rounded-xl px-3 py-2 border border-amber-100">
                                                        <span className="truncate">{prod.title}</span>
                                                        <span className="shrink-0 text-[9px] font-black uppercase px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">Included</span>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                )}

                                {/* ── Customer Health & History ── */}
                                <div className="space-y-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2"><User className="w-3.5 h-3.5" /> Customer Snapshot</p>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100">
                                            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Lifetime Orders</p>
                                            <p className="text-xl font-black text-[#0f172a]">{customerHistory.count}</p>
                                        </div>
                                        <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100">
                                            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Lifetime Value</p>
                                            <p className="text-xl font-black text-[#0f172a]">€{customerHistory.total.toFixed(2)}</p>
                                        </div>
                                    </div>
                                </div>

                                {/* ── Shipping address ── */}
                                {selectedOrder.shipping_address && Object.keys(selectedOrder.shipping_address).length > 0 && (
                                    <div className="space-y-2">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2"><Truck className="w-3.5 h-3.5" /> Logistics Hub</p>
                                        <div className="bg-slate-50 rounded-2xl p-5 border border-slate-100 text-sm text-slate-600 space-y-0.5">
                                            <p className="font-black text-slate-900 mb-1">{selectedOrder.shipping_address.name}</p>
                                            <p className="text-xs font-medium">{selectedOrder.shipping_address.address}</p>
                                            <p className="text-xs font-medium">{selectedOrder.shipping_address.city}, {selectedOrder.shipping_address.country}</p>
                                            <p className="text-xs font-bold text-slate-400 mt-2">{selectedOrder.shipping_address.phone}</p>
                                        </div>
                                    </div>
                                )}

                                {/* ── Order Timeline (Audit Logs) ── */}
                                <div className="space-y-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2"><History className="w-3.5 h-3.5" /> Audit Trail</p>
                                    <div className="space-y-6 relative before:absolute before:left-3 before:top-2 before:bottom-2 before:w-px before:bg-slate-100">
                                        {orderLogs.length === 0 ? (
                                            <p className="text-[10px] text-slate-400 italic pl-8">No audit logs found for this order.</p>
                                        ) : orderLogs.map((log) => (
                                            <div key={log.id} className="relative pl-8">
                                                <div className="absolute left-1.5 top-1.5 w-3 h-3 rounded-full bg-white border-2 border-indigo-500 z-10" />
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <p className="text-[10px] font-black text-slate-900 uppercase tracking-widest">{log.action.replace('_', ' ')}</p>
                                                        <span className="text-[9px] text-slate-400 font-bold">{format(new Date(log.created_at), 'dd MMM, HH:mm')}</span>
                                                    </div>
                                                    <p className="text-[10px] text-slate-500 font-medium mt-1">
                                                        {log.previous_state && <><span className="text-rose-500">{log.previous_state}</span> → </>}
                                                        <span className="text-emerald-500">{log.new_state}</span>
                                                    </p>
                                                    {log.profiles?.display_name && (
                                                        <p className="text-[9px] text-slate-400 mt-0.5 font-bold">by {log.profiles.display_name}</p>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* ── Manage Order (Status/Tracking) ── */}
                                <div className="space-y-6 pt-4 border-t border-slate-50">
                                    <div className="space-y-3">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Update Status</p>
                                        <div className={cn("grid gap-2", selectedOrder.is_plan_order ? "grid-cols-2" : "grid-cols-3")}>
                                            {Object.entries(statusConfig)
                                                .filter(([key]) => !selectedOrder.is_plan_order || !['shipped', 'delivered'].includes(key))
                                                .map(([key, conf]) => {
                                                const Icon = conf.icon;
                                                return (
                                                    <button
                                                        key={key}
                                                        onClick={() => setEditStatus(key)}
                                                        className={cn(
                                                            "flex items-center justify-center gap-2 px-3 py-3 rounded-2xl text-[9px] font-black uppercase tracking-widest border transition-all",
                                                            editStatus === key ? `${conf.bg} ${conf.color} border-current shadow-lg shadow-slate-100` : "bg-slate-50 text-slate-400 border-transparent hover:bg-slate-100"
                                                        )}
                                                    >
                                                        <Icon className="w-3 h-3" /> {conf.label}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        {selectedOrder.is_plan_order && ['cancelled', 'refunded', 'pending'].includes(editStatus) && (
                                            <p className="text-[11px] font-semibold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3.5 py-2.5">
                                                Saving this status will immediately revoke the student&apos;s {selectedOrder.plan_name || 'Global Plus'} plan and remove access to all included Store books.
                                            </p>
                                        )}
                                    </div>

                                    {selectedOrder.order_items?.some(i => i.product?.type === 'physical') && (
                                        <div className="space-y-3">
                                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Tracking Information</p>
                                            <input
                                                placeholder="Tracking number (e.g. IT123456789)"
                                                value={editTracking}
                                                onChange={e => setEditTracking(e.target.value)}
                                                className="w-full h-12 px-4 rounded-2xl border border-slate-100 bg-slate-50 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            />
                                            <input
                                                placeholder="Tracking URL (Carrier tracking link)"
                                                value={editTrackingUrl}
                                                onChange={e => setEditTrackingUrl(e.target.value)}
                                                className="w-full h-12 px-4 rounded-2xl border border-slate-100 bg-slate-50 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            />
                                        </div>
                                    )}

                                    <div className="space-y-3">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Internal Admin Notes</p>
                                        <textarea
                                            placeholder="Write something about this order..."
                                            value={editNotes}
                                            onChange={e => setEditNotes(e.target.value)}
                                            rows={3}
                                            className="w-full px-4 py-4 rounded-2xl border border-slate-100 bg-slate-50 text-sm font-medium resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Save button */}
                            <div className="p-8 border-t border-slate-50 shrink-0 bg-white">
                                <button
                                    onClick={saveOrder}
                                    disabled={isUpdating}
                                    className={cn(
                                        "w-full h-14 rounded-2xl font-black uppercase text-[11px] tracking-widest flex items-center justify-center gap-2 transition-all shadow-xl",
                                        isUpdating ? "bg-slate-200 text-slate-400 cursor-not-allowed" : "bg-[#0f172a] hover:bg-indigo-600 text-white shadow-indigo-500/20"
                                    )}
                                >
                                    {isUpdating ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving Changes...</> : <><CheckCircle2 className="w-4 h-4" /> Finalize Order Update</>}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
        </div>
    );
}
