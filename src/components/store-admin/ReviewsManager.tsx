import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { 
    Star, 
    CheckCircle2, 
    XCircle, 
    Trash2, 
    MessageSquare,
    Filter,
    Clock,
    User,
    Package,
    ShieldCheck
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '@/lib/utils';

interface Review {
    id: string;
    product_id: string;
    user_id: string;
    user_name: string;
    rating: number;
    title: string;
    body: string;
    is_approved: boolean;
    created_at: string;
    store_products: {
        title: string;
    };
}

export default function ReviewsManager() {
    const { toast } = useToast();
    const [reviews, setReviews] = useState<Review[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [filter, setFilter] = useState<'all' | 'pending' | 'approved'>('all');

    useEffect(() => {
        fetchReviews();
    }, []);

    const fetchReviews = async () => {
        setIsLoading(true);
        const { data, error } = await (supabase
            .from('store_reviews' as any) as any)
            .select(`
                *,
                store_products (
                    title
                )
            `)
            .order('created_at', { ascending: false });

        if (error) {
            toast({ title: 'Error', description: error.message, variant: 'destructive' });
        } else {
            setReviews(data || []);
        }
        setIsLoading(false);
    };

    const handleApproval = async (id: string, approve: boolean) => {
        const { error } = await (supabase
            .from('store_reviews' as any) as any)
            .update({ is_approved: approve })
            .eq('id', id);

        if (error) {
            toast({ title: 'Error', description: error.message, variant: 'destructive' });
        } else {
            toast({ title: approve ? 'Review Approved' : 'Review Hidden' });
            setReviews(reviews.map(r => r.id === id ? { ...r, is_approved: approve } : r));
        }
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Permanently delete this review?')) return;

        const { error } = await (supabase
            .from('store_reviews' as any) as any)
            .delete()
            .eq('id', id);

        if (error) {
            toast({ title: 'Error', description: error.message, variant: 'destructive' });
        } else {
            toast({ title: 'Review Deleted' });
            setReviews(reviews.filter(r => r.id !== id));
        }
    };

    const filteredReviews = reviews.filter(r => {
        if (filter === 'pending') return !r.is_approved;
        if (filter === 'approved') return r.is_approved;
        return true;
    });

    return (
        <div className="space-y-6">
            {/* Header / Stats */}
            <div className="flex flex-col md:flex-row gap-4 justify-between items-center bg-white dark:bg-slate-900 p-6 rounded-[2.5rem] border border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-indigo-50 rounded-2xl flex items-center justify-center text-indigo-600">
                        <MessageSquare className="w-6 h-6" />
                    </div>
                    <div>
                        <h3 className="text-xl font-black text-slate-900 dark:text-white">Customer Reviews</h3>
                        <p className="text-xs text-slate-400 font-medium">{reviews.length} total reviews collected</p>
                    </div>
                </div>

                <div className="flex gap-2 bg-slate-50 p-1.5 rounded-2xl border border-slate-100">
                    {(['all', 'pending', 'approved'] as const).map((f) => (
                        <button
                            key={f}
                            onClick={() => setFilter(f)}
                            className={cn(
                                "px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all",
                                filter === f 
                                    ? "bg-white text-indigo-600 shadow-sm" 
                                    : "text-slate-400 hover:text-slate-600"
                            )}
                        >
                            {f}
                        </button>
                    ))}
                </div>
            </div>

            {/* List */}
            <div className="grid grid-cols-1 gap-4">
                <AnimatePresence mode='popLayout'>
                    {isLoading ? (
                        [...Array(3)].map((_, i) => (
                            <div key={i} className="h-40 rounded-[2.5rem] bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 animate-pulse" />
                        ))
                    ) : filteredReviews.length === 0 ? (
                        <div className="py-20 text-center space-y-4 bg-white rounded-[2.5rem] border border-slate-100">
                            <div className="w-20 h-20 rounded-full bg-slate-50 mx-auto flex items-center justify-center text-slate-300">
                                <MessageSquare className="w-10 h-10" />
                            </div>
                            <h3 className="text-xl font-bold text-slate-900">No reviews found</h3>
                            <p className="text-slate-400">Reviews awaiting your attention will appear here.</p>
                        </div>
                    ) : (
                        filteredReviews.map((r) => (
                            <motion.div
                                layout
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.95 }}
                                key={r.id}
                                className="bg-white dark:bg-slate-900 rounded-[2.5rem] border border-slate-100 dark:border-slate-800 p-8 hover:shadow-xl hover:shadow-indigo-500/5 transition-all group"
                            >
                                <div className="flex flex-col lg:flex-row gap-6">
                                    {/* Left: Rating & Info */}
                                    <div className="lg:w-64 space-y-4 shrink-0">
                                        <div className="flex gap-1">
                                            {[...Array(5)].map((_, i) => (
                                                <Star 
                                                    key={i} 
                                                    className={cn("w-5 h-5", i < r.rating ? "text-amber-400 fill-amber-400" : "text-slate-200")} 
                                                />
                                            ))}
                                        </div>
                                        <div className="space-y-2">
                                            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                                                <User className="w-3.5 h-3.5 text-indigo-500" />
                                                {r.user_name}
                                            </div>
                                            <div className="flex items-center gap-2 text-[10px] font-medium text-slate-400">
                                                <Package className="w-3.5 h-3.5" />
                                                {r.store_products?.title}
                                            </div>
                                            <div className="flex items-center gap-2 text-[10px] font-medium text-slate-400">
                                                <Clock className="w-3.5 h-3.5" />
                                                {new Date(r.created_at).toLocaleDateString()}
                                            </div>
                                        </div>
                                        
                                        <div className={cn(
                                            "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border",
                                            r.is_approved 
                                                ? "bg-emerald-50 text-emerald-600 border-emerald-100" 
                                                : "bg-amber-50 text-amber-600 border-amber-100"
                                        )}>
                                            {r.is_approved ? <><CheckCircle2 className="w-3 h-3" /> Published</> : <><Clock className="w-3 h-3" /> Pending</>}
                                        </div>
                                    </div>

                                    {/* Center: Content */}
                                    <div className="flex-1 space-y-3">
                                        <h4 className="text-xl font-black text-slate-900 dark:text-white leading-tight">
                                            {r.title}
                                        </h4>
                                        <p className="text-slate-600 dark:text-slate-400 text-sm leading-relaxed">
                                            {r.body}
                                        </p>
                                    </div>

                                    {/* Right: Actions */}
                                    <div className="flex lg:flex-col gap-2 shrink-0 lg:justify-center">
                                        {!r.is_approved ? (
                                            <Button 
                                                size="sm" 
                                                onClick={() => handleApproval(r.id, true)}
                                                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 h-10 px-4 gap-2 text-[10px] font-black uppercase tracking-widest"
                                            >
                                                <CheckCircle2 className="w-4 h-4" /> Approve
                                            </Button>
                                        ) : (
                                            <Button 
                                                variant="outline"
                                                size="sm" 
                                                onClick={() => handleApproval(r.id, false)}
                                                className="rounded-xl border-slate-200 h-10 px-4 gap-2 text-[10px] font-black uppercase tracking-widest"
                                            >
                                                <XCircle className="w-4 h-4 text-amber-500" /> Hide
                                            </Button>
                                        )}
                                        <Button 
                                            variant="ghost" 
                                            size="sm" 
                                            onClick={() => handleDelete(r.id)}
                                            className="rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 h-10 px-4 gap-2 text-[10px] font-black uppercase tracking-widest"
                                        >
                                            <Trash2 className="w-4 h-4" /> Delete
                                        </Button>
                                    </div>
                                </div>
                            </motion.div>
                        ))
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
}
