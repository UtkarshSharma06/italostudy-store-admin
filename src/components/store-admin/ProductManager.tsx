import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import {
    Plus,
    Trash2,
    Package,
    Loader2,
    Search,
    Filter,
    Pencil,
    X,
    Image as ImageIcon,
    Euro,
    FileDigit,
    LayoutGrid,
    CheckCircle2,
    AlertCircle,
    Copy,
    ExternalLink,
    ChevronLeft,
    ChevronRight,
    ArrowLeft,
    ArrowRight,
    Upload,
    Link as LinkIcon,
    ShieldCheck,
    Check
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '@/lib/utils';
import { uploadToCloudinary } from '@/lib/cloudinary';

interface Product {
    id: string;
    title: string;
    slug: string;
    description: string;
    price: number;
    discount_price: number | null;
    type: 'digital' | 'physical';
    stock_quantity: number;
    images: string[];
    is_active: boolean;
    download_url?: string | null;
    category_id?: string | null;
    is_bundle?: boolean;
    bundle_items?: string[];
    created_at: string;
    whats_included?: string[];
    seo_title?: string;
    seo_description?: string;
    seo_keywords?: string[];
    faqs?: { question: string; answer: string }[];
    canonical_url?: string;
    sale_ends_at?: string | null;
    sample_url?: string | null;
    badge_label?: string | null;
    metadata?: Record<string, any> | null;
}

const BADGE_OPTIONS = [
    { value: '', label: 'None', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
    { value: 'most_popular', label: '👑 Most Popular', cls: 'bg-purple-50 text-purple-700 border-purple-200' },
    { value: 'best_value', label: '💎 Best Value', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
    { value: 'most_rated', label: '⭐ Most Rated', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    { value: 'bestseller', label: '🔥 Bestseller', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
    { value: 'new_release', label: '✨ New Release', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
] as const;

interface Category {
    id: string;
    name: string;
}

export default function ProductManager() {
    const { toast } = useToast();
    const [products, setProducts] = useState<Product[]>([]);
    const [categories, setCategories] = useState<Category[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isImportingReviews, setIsImportingReviews] = useState(false);
    const [externalUrl, setExternalUrl] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | 'digital' | 'physical' | 'bundle'>('all');

    // Form State
    const [isFormOpen, setIsFormOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [formData, setFormData] = useState({
        title: '',
        slug: '',
        description: '',
        price: '',
        discount_price: '',
        type: 'digital' as 'digital' | 'physical',
        stock_quantity: '-1',
        images: [] as string[],
        category_id: '',
        download_url: '',
        is_bundle: false,
        bundle_items: [] as string[],
        whats_included: [] as string[],
        seo_title: '',
        seo_description: '',
        seo_keywords: [] as string[],
        faqs: [] as { question: string; answer: string }[],
        canonical_url: '',
        gst_percentage: '18',
        is_active: true,
        sale_ends_at: '',
        sample_url: '',
        badge_label: '',
        show_bundle_addons: 'auto' as 'auto' | 'enabled' | 'disabled',
        upsell_product_ids: [] as string[],
        bundle_section_title: '',
        existing_metadata: {} as Record<string, any>,
        prefilled_reviews: ''
    });

    useEffect(() => {
        fetchProducts();
        fetchCategories();
    }, []);

    const fetchCategories = async () => {
        const { data } = await supabase.from('store_categories').select('id, name').order('name');
        setCategories(data || []);
    };

    const fetchProducts = async () => {
        setIsLoading(true);
        const { data, error } = await (supabase.from('store_products' as any) as any)
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            if (!error.message.includes('does not exist')) {
                toast({ title: 'Error', description: error.message, variant: 'destructive' });
            }
        } else {
            setProducts((data as any) || []);
        }
        setIsLoading(false);
    };

    const handleFormSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        
        // Ensure pending external URL is added before submit
        let currentImages = [...formData.images];
        if (externalUrl.trim()) {
            currentImages = [...currentImages, externalUrl.trim()];
            setExternalUrl('');
        }

        setIsSubmitting(true);

        const {
            prefilled_reviews,
            badge_label,
            show_bundle_addons,
            upsell_product_ids,
            bundle_section_title,
            existing_metadata,
            ...sanitizedFormData
        } = formData;

        const nextMetadata = { ...(existing_metadata || {}) };
        if (badge_label) {
            nextMetadata.badge_label = badge_label;
        } else {
            delete nextMetadata.badge_label;
        }
        nextMetadata.show_bundle_addons = show_bundle_addons || 'auto';
        nextMetadata.upsell_product_ids = Array.isArray(upsell_product_ids) ? upsell_product_ids : [];
        if (bundle_section_title?.trim()) {
            nextMetadata.bundle_section_title = bundle_section_title.trim();
        } else {
            delete nextMetadata.bundle_section_title;
        }

        const productData = {
            ...sanitizedFormData,
            images: currentImages,
            price: parseFloat(formData.price),
            discount_price: formData.discount_price ? parseFloat(formData.discount_price) : null,
            stock_quantity: parseInt(formData.stock_quantity),
            gst_percentage: parseInt(formData.gst_percentage || '18'),
            slug: formData.slug || formData.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
            download_url: formData.type === 'digital' ? formData.download_url : null,
            sample_url: formData.type === 'digital' ? formData.sample_url : null,
            sale_ends_at: formData.sale_ends_at || null,
            metadata: nextMetadata,
            category_id: formData.category_id || null,
            bundle_items: formData.is_bundle ? formData.bundle_items : []
        };

        try {
            let productId = editingId;

            if (editingId) {
                const { error } = await (supabase.from('store_products' as any) as any)
                    .update(productData)
                    .eq('id', editingId);
                if (error) throw error;
                toast({ title: 'Success', description: 'Product updated.' });
            } else {
                const { data, error } = await (supabase.from('store_products' as any) as any)
                    .insert([productData])
                    .select('id')
                    .single();
                if (error) throw error;
                productId = data.id;
                toast({ title: 'Success', description: 'Product created.' });
            }



            setIsFormOpen(false);
            resetForm();
            fetchProducts();
        } catch (error: any) {
            toast({ title: 'Error', description: error.message, variant: 'destructive' });
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleImportReviews = async () => {
        if (!editingId || !formData.prefilled_reviews.trim()) {
            toast({ title: 'Wait!', description: 'Please select a product to edit and paste some JSON reviews first.', variant: 'destructive' });
            return;
        }

        setIsImportingReviews(true);
        try {
            let jsonContent = formData.prefilled_reviews.trim();
            if (jsonContent.startsWith('```')) {
                jsonContent = jsonContent.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
            }
            
            const reviews = JSON.parse(jsonContent);
            if (!Array.isArray(reviews)) throw new Error('JSON must be an array of reviews.');

            const { data: { user } } = await supabase.auth.getUser();
            
            const reviewsToInsert = reviews.map(r => ({
                product_id: editingId,
                user_id: user?.id || null,
                rating: r.rating || 5,
                title: r.title || 'Review',
                body: r.body || '',
                user_name: r.user_name || 'Verified Student',
                is_approved: true,
                created_at: r.created_at || new Date().toISOString()
            }));

            const { error } = await (supabase.from('store_reviews' as any) as any).insert(reviewsToInsert);
            if (error) throw error;

            toast({ title: 'Success!', description: `${reviews.length} reviews imported successfully.` });
            setFormData(prev => ({ ...prev, prefilled_reviews: '' }));
        } catch (err: any) {
            toast({ title: 'Import Failed', description: err.message, variant: 'destructive' });
        } finally {
            setIsImportingReviews(false);
        }
    };

    const resetForm = () => {
        setFormData({
            title: '',
            slug: '',
            description: '',
            price: '',
            discount_price: '',
            type: 'digital',
            stock_quantity: '-1',
            images: [],
            category_id: '',
            download_url: '',
            is_bundle: false,
            bundle_items: [],
            whats_included: [],
            seo_title: '',
            seo_description: '',
            seo_keywords: [],
            faqs: [],
            canonical_url: '',
            gst_percentage: '18',
            is_active: true,
            sale_ends_at: '',
            sample_url: '',
            badge_label: '',
            show_bundle_addons: 'auto',
            upsell_product_ids: [],
            bundle_section_title: '',
            existing_metadata: {},
            prefilled_reviews: ''
        });
        setEditingId(null);
        setExternalUrl('');
    };

    const startEdit = (product: Product) => {
        setEditingId(product.id);
        setFormData({
            title: product.title,
            slug: product.slug,
            description: product.description || '',
            price: product.price.toString(),
            discount_price: product.discount_price?.toString() || '',
            type: product.type,
            stock_quantity: product.stock_quantity.toString(),
            images: product.images || [],
            category_id: product.category_id || '',
            download_url: product.download_url || '',
            is_bundle: !!product.is_bundle,
            bundle_items: product.bundle_items || [],
            whats_included: product.whats_included || [],
            seo_title: product.seo_title || '',
            seo_description: product.seo_description || '',
            seo_keywords: product.seo_keywords || [],
            faqs: product.faqs || [],
            canonical_url: product.canonical_url || '',
            gst_percentage: (product as any).gst_percentage?.toString() || '18',
            is_active: product.is_active,
            sale_ends_at: product.sale_ends_at ? new Date(product.sale_ends_at).toISOString().slice(0, 16) : '',
            sample_url: product.sample_url || '',
            badge_label: product.metadata?.badge_label || product.badge_label || '',
            show_bundle_addons: (product.metadata?.show_bundle_addons as 'auto' | 'enabled' | 'disabled') || 'auto',
            upsell_product_ids: Array.isArray(product.metadata?.upsell_product_ids) ? product.metadata.upsell_product_ids : [],
            bundle_section_title: product.metadata?.bundle_section_title || '',
            existing_metadata: (product.metadata && typeof product.metadata === 'object') ? product.metadata : {},
            prefilled_reviews: ''
        });
        setIsFormOpen(true);
    };

    const handleDelete = async (id: string) => {
        if (!confirm('Delete this product?')) return;
        const { error } = await (supabase.from('store_products' as any) as any).delete().eq('id', id);
        if (error) toast({ title: 'Error', description: error.message, variant: 'destructive' });
        else {
            toast({ title: 'Product Deleted' });
            setProducts(products.filter(p => p.id !== id));
        }
    };

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
            const { secure_url } = await uploadToCloudinary(file, 'store/products');
            setFormData(prev => ({
                ...prev,
                images: [...prev.images, secure_url]
            }));
            toast({ title: 'Success', description: 'Image uploaded to Cloudinary.' });
        } catch (err: any) {
            toast({ title: 'Upload Failed', description: err.message, variant: 'destructive' });
        }
    };

    const removeImage = (index: number) => {
        setFormData(prev => ({
            ...prev,
            images: prev.images.filter((_, i) => i !== index)
        }));
    };

    const moveImage = (index: number, direction: 'left' | 'right') => {
        const newImages = [...formData.images];
        const targetIndex = direction === 'left' ? index - 1 : index + 1;
        if (targetIndex < 0 || targetIndex >= newImages.length) return;
        
        [newImages[index], newImages[targetIndex]] = [newImages[targetIndex], newImages[index]];
        setFormData(prev => ({ ...prev, images: newImages }));
    };

    const addExternalImage = () => {
        if (externalUrl.trim()) {
            setFormData(prev => ({
                ...prev,
                images: [...prev.images, externalUrl.trim()]
            }));
            setExternalUrl('');
            toast({ title: 'Image Added', description: 'External URL added to gallery.' });
        }
    };

    const toggleBundleItem = (id: string) => {
        setFormData(prev => ({
            ...prev,
            bundle_items: prev.bundle_items.includes(id)
                ? prev.bundle_items.filter(i => i !== id)
                : [...prev.bundle_items, id]
        }));
    };

    const toggleUpsellProduct = (id: string) => {
        setFormData(prev => ({
            ...prev,
            upsell_product_ids: prev.upsell_product_ids.includes(id)
                ? prev.upsell_product_ids.filter(i => i !== id)
                : [...prev.upsell_product_ids, id]
        }));
    };

    const filteredProducts = products.filter(p => {
        const matchesSearch = p.title.toLowerCase().includes(searchQuery.toLowerCase()) || 
                             p.description?.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesType = typeFilter === 'all' || p.type === typeFilter;
        return matchesSearch && matchesType;
    });

    return (
        <div className="space-y-6">
            {/* Header / Search */}
            <div className="flex flex-col md:flex-row gap-4 justify-between items-center bg-white dark:bg-slate-900 p-6 rounded-[2.5rem] border border-slate-100 dark:border-slate-800">
                <div className="relative flex-1 w-full">
                    <Search className="absolute left-4 top-3 w-5 h-5 text-slate-400" />
                    <Input 
                        placeholder="Search products..." 
                        className="pl-12 h-11 rounded-2xl bg-slate-50 border-slate-100 focus:ring-indigo-500"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>
                <div className="flex gap-3 w-full md:w-auto">
                    <select 
                        className="h-11 px-4 rounded-2xl bg-slate-50 border-slate-100 text-sm font-medium focus:ring-indigo-500"
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value as any)}
                    >
                        <option value="all">All Types</option>
                        <option value="digital">Digital</option>
                        <option value="physical">Physical</option>
                        <option value="bundle">Bundles</option>
                    </select>
                    <Button 
                        onClick={() => { resetForm(); setIsFormOpen(true); }}
                        className="h-11 rounded-2xl bg-indigo-600 hover:bg-indigo-700 px-6 gap-2"
                    >
                        <Plus className="w-5 h-5" />
                        New Product
                    </Button>
                </div>
            </div>

            {/* Product Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-6">
                <AnimatePresence mode='popLayout'>
                    {isLoading ? (
                        [...Array(6)].map((_, i) => (
                            <div key={i} className="h-64 rounded-[2.5rem] bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 animate-pulse" />
                        ))
                    ) : filteredProducts.length === 0 ? (
                        <div className="col-span-full py-20 text-center space-y-4">
                            <div className="w-20 h-20 rounded-full bg-slate-50 mx-auto flex items-center justify-center text-slate-300">
                                <Package className="w-10 h-10" />
                            </div>
                            <h3 className="text-xl font-bold text-slate-900 dark:text-white">No products found</h3>
                            <p className="text-slate-400">Start by creating your first educational product.</p>
                        </div>
                    ) : (
                        filteredProducts.map((p) => (
                            <motion.div
                                layout
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.95 }}
                                key={p.id}
                                className="group relative bg-white dark:bg-slate-900 rounded-[2.5rem] border border-slate-100 dark:border-slate-800 p-6 hover:shadow-2xl hover:shadow-indigo-500/10 transition-all duration-500 overflow-hidden"
                            >
                                <div className="flex justify-between items-start mb-4">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <div className={cn(
                                            "px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border",
                                            p.type === 'digital' ? "bg-indigo-50 text-indigo-600 border-indigo-100" : "bg-emerald-50 text-emerald-600 border-emerald-100"
                                        )}>
                                            {p.type}
                                        </div>
                                        {(p.metadata?.badge_label || p.badge_label) && (() => {
                                            const badgeKey = p.metadata?.badge_label || p.badge_label;
                                            const badgeMeta = BADGE_OPTIONS.find(b => b.value === badgeKey);
                                            return badgeMeta ? (
                                                <span className={cn("px-2.5 py-1 rounded-full text-[10px] font-black border", badgeMeta.cls)}>
                                                    {badgeMeta.label}
                                                </span>
                                            ) : null;
                                        })()}
                                    </div>
                                    <div className="flex gap-1">
                                        <button onClick={() => startEdit(p)} className="p-2 hover:bg-slate-50 rounded-xl text-slate-400 hover:text-indigo-600 transition-colors">
                                            <Pencil className="w-4 h-4" />
                                        </button>
                                        <button onClick={() => handleDelete(p.id)} className="p-2 hover:bg-rose-50 rounded-xl text-slate-400 hover:text-rose-600 transition-colors">
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>

                                <div className="space-y-4">
                                    <div className="aspect-[4/3] rounded-3xl bg-slate-50 dark:bg-slate-800/50 overflow-hidden relative">
                                        {p.images?.[0] ? (
                                            <img src={p.images[0]} alt={p.title} className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700" />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center text-slate-300">
                                                <ImageIcon className="w-12 h-12" />
                                            </div>
                                        )}
                                        {!p.is_active && (
                                            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center">
                                                <span className="text-white text-[10px] font-black uppercase tracking-widest px-4 py-2 border border-white/20 bg-white/10 rounded-full">Inactive</span>
                                            </div>
                                        )}
                                    </div>

                                    <div>
                                        <h4 className="text-xl font-black text-slate-900 dark:text-white leading-tight mb-2 line-clamp-1 group-hover:text-indigo-600 transition-colors">
                                            {p.title}
                                        </h4>
                                        <div className="flex items-center gap-2">
                                            <span className="text-2xl font-black text-slate-900 dark:text-white">€{p.price}</span>
                                            {p.discount_price && (
                                                <span className="text-sm text-slate-400 line-through font-medium">€{p.discount_price}</span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between pt-4 border-t border-slate-50 dark:border-slate-800/50">
                                        <div className="flex items-center gap-2 text-xs font-bold text-slate-400">
                                            <Package className="w-4 h-4" />
                                            {p.stock_quantity === -1 ? 'Unlimited' : `${p.stock_quantity} in stock`}
                                        </div>
                                        <Button variant="ghost" size="sm" className="rounded-xl text-[10px] font-black uppercase tracking-widest text-indigo-600 hover:bg-indigo-50" onClick={() => window.open(`/store/${p.slug}`, '_blank')}>
                                            View Page <ExternalLink className="w-3 h-3 ml-2" />
                                        </Button>
                                    </div>
                                </div>
                            </motion.div>
                        ))
                    )}
                </AnimatePresence>
            </div>

            {/* Modal Form */}
            <AnimatePresence>
                {isFormOpen && (
                    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                        <motion.div 
                            initial={{ opacity: 0 }} 
                            animate={{ opacity: 1 }} 
                            exit={{ opacity: 0 }} 
                            onClick={() => setIsFormOpen(false)}
                            className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" 
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            className="bg-white dark:bg-slate-900 w-full max-w-2xl rounded-[3rem] shadow-2xl overflow-hidden relative"
                        >
                            <div className="p-8 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center">
                                <h2 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                                    {editingId ? 'Edit Product' : 'New Product'}
                                </h2>
                                <button onClick={() => setIsFormOpen(false)} className="p-2 hover:bg-slate-50 rounded-full transition-colors">
                                    <X className="w-6 h-6 text-slate-400" />
                                </button>
                            </div>

                            <form onSubmit={handleFormSubmit} className="p-8 space-y-6 max-h-[70vh] overflow-y-auto custom-scrollbar">
                                <div className="grid grid-cols-2 gap-6">
                                    <div className="space-y-2 col-span-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Product Title</Label>
                                        <Input 
                                            required 
                                            value={formData.title} 
                                            onChange={(e) => setFormData({...formData, title: e.target.value})}
                                            placeholder="Biology Masterclass PDF"
                                            className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                        />
                                    </div>

                                    <div className="space-y-2 col-span-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">URL Slug (How it appears in browser address bar)</Label>
                                        <Input 
                                            value={formData.slug} 
                                            onChange={(e) => setFormData({...formData, slug: e.target.value})}
                                            placeholder="biology-masterclass-pdf"
                                            className="h-10 rounded-xl bg-slate-50 border-slate-100 text-xs font-mono"
                                        />
                                        <p className="text-[9px] text-slate-400 font-medium">Leave empty to auto-generate from title. Use lowercase and hyphens only.</p>
                                    </div>

                                    <div className="space-y-2 col-span-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Description</Label>
                                        <Textarea 
                                            value={formData.description} 
                                            onChange={(e) => setFormData({...formData, description: e.target.value})}
                                            placeholder="Tell your students why they need this..."
                                            className="rounded-2xl bg-slate-50 border-slate-100 min-h-[100px]"
                                        />
                                    </div>

                                    <div className="space-y-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Price (€)</Label>
                                        <Input 
                                            required 
                                            type="number"
                                            step="0.01"
                                            value={formData.price} 
                                            onChange={(e) => setFormData({...formData, price: e.target.value})}
                                            className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                        />
                                    </div>

                                    <div className="space-y-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Old/Discount Price (€)</Label>
                                        <Input 
                                            type="number"
                                            step="0.01"
                                            value={formData.discount_price} 
                                            onChange={(e) => setFormData({...formData, discount_price: e.target.value})}
                                            className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                        />
                                    </div>

                                    <div className="space-y-2 col-span-2 p-5 bg-amber-50/50 border border-amber-100 rounded-3xl">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-amber-900 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 text-amber-500" /> Flash Sale Countdown (Optional)</Label>
                                        <p className="text-[10px] text-amber-600/70 font-medium mb-2">Set a date to show a live countdown timer on the product page.</p>
                                        <Input 
                                            type="datetime-local"
                                            value={formData.sale_ends_at} 
                                            onChange={(e) => setFormData({...formData, sale_ends_at: e.target.value})}
                                            className="h-12 rounded-2xl bg-white border-amber-200 focus:ring-amber-500"
                                        />
                                    </div>

                                    <div className="space-y-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Product Type</Label>
                                        <select 
                                            className="flex h-12 w-full rounded-2xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm font-medium"
                                            value={formData.type}
                                            onChange={(e) => setFormData({...formData, type: e.target.value as any})}
                                        >
                                            <option value="digital">Digital (Instant Access)</option>
                                            <option value="physical">Physical (Requires Shipping)</option>
                                        </select>
                                    </div>

                                    <div className="space-y-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Stock (Use -1 for unlimited)</Label>
                                        <Input 
                                            type="number"
                                            value={formData.stock_quantity} 
                                            onChange={(e) => setFormData({...formData, stock_quantity: e.target.value})}
                                            className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                        />
                                    </div>

                                    <div className="space-y-2 col-span-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Category</Label>
                                        <select 
                                            className="flex h-12 w-full rounded-2xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm font-medium"
                                            value={formData.category_id}
                                            onChange={(e) => setFormData({...formData, category_id: e.target.value})}
                                        >
                                            <option value="">No Category</option>
                                            {categories.map(cat => (
                                                <option key={cat.id} value={cat.id}>{cat.name}</option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="space-y-2.5 col-span-2 p-5 bg-purple-50/40 border border-purple-100 rounded-3xl">
                                        <div>
                                            <Label className="text-[10px] font-black uppercase tracking-widest text-purple-900">
                                                Card Highlight Badge (Optional)
                                            </Label>
                                            <p className="text-[10px] text-purple-700/70 font-medium mt-0.5">
                                                Displays a prominent pill badge above this product card in the Storefront.
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            {BADGE_OPTIONS.map(opt => (
                                                <button
                                                    key={opt.value || 'none'}
                                                    type="button"
                                                    onClick={() => setFormData({ ...formData, badge_label: opt.value })}
                                                    className={cn(
                                                        "px-3.5 py-2 rounded-xl text-xs font-bold border transition-all",
                                                        formData.badge_label === opt.value
                                                            ? "bg-purple-600 text-white border-purple-600 shadow-sm"
                                                            : "bg-white text-slate-700 border-slate-200 hover:border-purple-300"
                                                    )}
                                                >
                                                    {opt.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {formData.type === 'digital' && (
                                        <div className="space-y-3 col-span-2">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Private Storage Path / Resource ID</Label>
                                                    <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-100">
                                                        <ShieldCheck className="w-3 h-3 text-indigo-600" />
                                                        <span className="text-[8px] font-black uppercase text-indigo-600 tracking-widest">Watermarked In-App Reader</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <Input 
                                                value={formData.download_url} 
                                                onChange={(e) => setFormData({...formData, download_url: e.target.value})}
                                                placeholder="cent-s book/my-book.pdf (or Cloudinary Public ID)"
                                                className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                            />
                                            <div className="mt-4 pt-4 border-t border-indigo-100/50">
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Free Sample URL (Optional)</Label>
                                                <Input 
                                                    value={formData.sample_url} 
                                                    onChange={(e) => setFormData({...formData, sample_url: e.target.value})}
                                                    placeholder="Enter a link to a free PDF preview..."
                                                    className="h-12 rounded-2xl bg-white border-indigo-100 mt-2"
                                                />
                                            </div>
                                            <div className="space-y-1.5 px-1 pt-1">
                                                <p className="text-[10px] text-slate-500 font-medium flex items-center gap-1.5">
                                                    <AlertCircle className="w-3 h-3 text-indigo-600" />
                                                    Enter the private Supabase bucket path (e.g. <strong>cent-s book/file.pdf</strong>). PDFs stream directly into the watermarked in-app reader with no shareable link.
                                                </p>
                                                <p className="text-[10px] text-amber-600 font-bold flex items-center gap-1.5">
                                                    <ShieldCheck className="w-3 h-3" />
                                                    <strong>Refund Policy:</strong> Digital products are non-refundable once accessed.
                                                </p>
                                            </div>
                                        </div>
                                    )}

                                    <div className="space-y-2 col-span-2 p-6 bg-slate-50 rounded-[2rem] border border-slate-100">
                                        <div className="flex items-center justify-between mb-4">
                                            <div>
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-slate-900">Bundle Configuration</Label>
                                                <p className="text-[10px] text-slate-400 font-medium">Link multiple products into this single purchase</p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setFormData(p => ({ ...p, is_bundle: !p.is_bundle }))}
                                                className={cn(
                                                    "w-12 h-6 rounded-full p-1 transition-all",
                                                    formData.is_bundle ? "bg-indigo-600" : "bg-slate-200"
                                                )}
                                            >
                                                <div className={cn("w-4 h-4 bg-white rounded-full shadow-sm transition-all", formData.is_bundle ? "translate-x-6" : "translate-x-0")} />
                                            </button>
                                        </div>

                                        {formData.is_bundle && (
                                            <div className="space-y-3 pt-2">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Select Products to Bundle</p>
                                                <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-2 custom-scrollbar">
                                                    {products.filter(p => p.id !== editingId).map(p => (
                                                        <button
                                                            key={p.id}
                                                            type="button"
                                                            onClick={() => toggleBundleItem(p.id)}
                                                            className={cn(
                                                                "flex items-center gap-2 p-2 rounded-xl border text-left transition-all",
                                                                formData.bundle_items.includes(p.id)
                                                                    ? "border-indigo-500 bg-indigo-50 text-indigo-700 shadow-sm"
                                                                    : "border-slate-100 bg-white text-slate-600 hover:border-slate-200"
                                                            )}
                                                        >
                                                            <div className={cn("w-3 h-3 rounded-full border flex-shrink-0 flex items-center justify-center", formData.bundle_items.includes(p.id) ? "bg-indigo-500 border-indigo-500" : "border-slate-200")}>
                                                                {formData.bundle_items.includes(p.id) && <CheckCircle2 className="w-2 h-2 text-white" />}
                                                            </div>
                                                            <span className="text-[11px] font-bold line-clamp-1">{p.title}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Product Page "Build Your Study Bundle" Add-ons Control */}
                                    <div className="space-y-4 col-span-2 p-6 bg-purple-50/40 rounded-[2rem] border border-purple-100">
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                            <div>
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-purple-950">
                                                    Product Page Bundle / Add-ons Box
                                                </Label>
                                                <p className="text-[10px] text-purple-700/75 font-medium mt-0.5">
                                                    Control whether &ldquo;Build Your Study Bundle&rdquo; shows on this product&apos;s page and choose exact companion items.
                                                </p>
                                            </div>
                                            <div className="flex bg-white p-1 rounded-xl border border-purple-100 shrink-0 w-fit">
                                                {([
                                                    { value: 'auto', label: 'Auto' },
                                                    { value: 'enabled', label: 'Show' },
                                                    { value: 'disabled', label: 'Hide' },
                                                ] as const).map(mode => (
                                                    <button
                                                        key={mode.value}
                                                        type="button"
                                                        onClick={() => setFormData(prev => ({ ...prev, show_bundle_addons: mode.value }))}
                                                        className={cn(
                                                            "px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all",
                                                            formData.show_bundle_addons === mode.value
                                                                ? "bg-purple-600 text-white shadow-sm"
                                                                : "text-slate-500 hover:text-slate-800"
                                                        )}
                                                    >
                                                        {mode.label}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>

                                        {formData.show_bundle_addons !== 'disabled' && (
                                            <div className="space-y-3 pt-1">
                                                <div className="space-y-1.5">
                                                    <Label className="text-[10px] font-black uppercase tracking-widest text-purple-900">
                                                        Custom Section Heading (Optional)
                                                    </Label>
                                                    <Input
                                                        value={formData.bundle_section_title}
                                                        onChange={e => setFormData(prev => ({ ...prev, bundle_section_title: e.target.value }))}
                                                        placeholder="Build Your Study Bundle (default) · e.g. Add Mock Series"
                                                        className="h-10 rounded-xl bg-white border-purple-100 text-xs"
                                                    />
                                                </div>

                                                <div className="space-y-2">
                                                    <div className="flex items-center justify-between">
                                                        <p className="text-[10px] font-black text-purple-900 uppercase tracking-widest">
                                                            Pick Companion Products to Show ({formData.upsell_product_ids.length} selected)
                                                        </p>
                                                        {formData.upsell_product_ids.length > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setFormData(prev => ({ ...prev, upsell_product_ids: [] }))}
                                                                className="text-[10px] font-bold text-rose-500 hover:underline"
                                                            >
                                                                Use Auto
                                                            </button>
                                                        )}
                                                    </div>
                                                    <p className="text-[10px] text-slate-500">
                                                        Leave none selected to auto-pick same-category books (for Bundles, Auto hides books already inside this bundle).
                                                    </p>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto pr-1 custom-scrollbar">
                                                        {products
                                                            .filter(p => p.id !== editingId && !(formData.is_bundle && formData.bundle_items.includes(p.id)))
                                                            .map(p => (
                                                                <button
                                                                    key={p.id}
                                                                    type="button"
                                                                    onClick={() => toggleUpsellProduct(p.id)}
                                                                    className={cn(
                                                                        "flex items-center justify-between gap-2 p-2.5 rounded-xl border text-left transition-all",
                                                                        formData.upsell_product_ids.includes(p.id)
                                                                            ? "border-purple-500 bg-purple-50 text-purple-900 shadow-sm"
                                                                            : "border-slate-100 bg-white text-slate-600 hover:border-purple-200"
                                                                    )}
                                                                >
                                                                    <div className="flex items-center gap-2 min-w-0">
                                                                        <div className={cn(
                                                                            "w-3.5 h-3.5 rounded border flex-shrink-0 flex items-center justify-center",
                                                                            formData.upsell_product_ids.includes(p.id)
                                                                                ? "bg-purple-600 border-purple-600"
                                                                                : "border-slate-300 bg-white"
                                                                        )}>
                                                                            {formData.upsell_product_ids.includes(p.id) && <Check className="w-2.5 h-2.5 text-white" />}
                                                                        </div>
                                                                        <span className="text-[11px] font-bold truncate">{p.title}</span>
                                                                    </div>
                                                                    <span className="text-[10px] font-bold text-slate-400 shrink-0">€{p.price}</span>
                                                                </button>
                                                            ))}
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    <div className="space-y-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">GST Percentage (%)</Label>
                                        <Input 
                                            type="number"
                                            value={formData.gst_percentage} 
                                            onChange={(e) => setFormData({...formData, gst_percentage: e.target.value})}
                                            className="h-12 rounded-2xl bg-slate-50 border-slate-100"
                                        />
                                    </div>

                                    <div className="space-y-4 col-span-2">
                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Product Images (Gallery)</Label>
                                        
                                        <div className="grid grid-cols-4 gap-4">
                                            {formData.images.map((url, i) => (
                                                <div key={i} className="aspect-square rounded-2xl bg-slate-50 border border-slate-100 overflow-hidden relative group">
                                                    <img src={url} alt={`Product ${i}`} className="w-full h-full object-cover" />
                                                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                                                        <button 
                                                            type="button" 
                                                            onClick={() => moveImage(i, 'left')}
                                                            disabled={i === 0}
                                                            className="w-8 h-8 rounded-full bg-white text-slate-900 flex items-center justify-center shadow-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-indigo-50"
                                                        >
                                                            <ArrowLeft className="w-4 h-4" />
                                                        </button>
                                                        <button 
                                                            type="button" 
                                                            onClick={() => moveImage(i, 'right')}
                                                            disabled={i === formData.images.length - 1}
                                                            className="w-8 h-8 rounded-full bg-white text-slate-900 flex items-center justify-center shadow-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-indigo-50"
                                                        >
                                                            <ArrowRight className="w-4 h-4" />
                                                        </button>
                                                        <button 
                                                            type="button" 
                                                            onClick={() => removeImage(i)}
                                                            className="w-8 h-8 rounded-full bg-rose-500 text-white flex items-center justify-center shadow-sm hover:bg-rose-600"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                    {i === 0 && (
                                                        <div className="absolute top-2 left-2 px-2 py-0.5 bg-indigo-600 text-white text-[8px] font-black uppercase tracking-widest rounded-full">Primary</div>
                                                    )}
                                                </div>
                                            ))}
                                            <div className="aspect-square rounded-2xl border-2 border-dashed border-slate-100 flex flex-col items-center justify-center gap-2 hover:border-indigo-500 hover:bg-indigo-50 transition-all cursor-pointer relative">
                                                <input 
                                                    type="file" 
                                                    accept="image/*"
                                                    onChange={handleImageUpload}
                                                    className="absolute inset-0 opacity-0 cursor-pointer"
                                                />
                                                <Upload className="w-5 h-5 text-slate-400" />
                                                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Add Image</span>
                                            </div>
                                        </div>

                                        <div className="flex gap-2 items-center">
                                            <div className="relative flex-1">
                                                <LinkIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                                                <Input 
                                                    placeholder="Or paste external URL..."
                                                    className="h-10 pl-10 rounded-xl bg-slate-50 border-slate-100 text-xs"
                                                    value={externalUrl}
                                                    onChange={(e) => setExternalUrl(e.target.value)}
                                                    onBlur={addExternalImage}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') {
                                                            e.preventDefault();
                                                            addExternalImage();
                                                        }
                                                    }}
                                                />
                                            </div>
                                            <Button 
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={addExternalImage}
                                                className="h-10 rounded-xl px-4 text-[10px] font-black uppercase tracking-widest border-slate-200"
                                            >
                                                Add
                                            </Button>
                                        </div>
                                        <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mt-2">Supports Cloudinary & Direct Links</p>
                                    </div>

                                    {/* What's included section */}
                                    <div className="space-y-4 col-span-2 p-6 bg-emerald-50/50 rounded-[2rem] border border-emerald-100">
                                        <div className="flex items-center justify-between">
                                            <div>
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-emerald-900">What's Included List</Label>
                                                <p className="text-[10px] text-emerald-600/70 font-medium">Add bullet points that will appear on the product page</p>
                                            </div>
                                            <Button 
                                                type="button" 
                                                size="sm" 
                                                variant="ghost" 
                                                onClick={() => setFormData(p => ({ ...p, whats_included: [...p.whats_included, ''] }))}
                                                className="h-8 rounded-xl text-emerald-600 hover:bg-emerald-100/50"
                                            >
                                                <Plus className="w-4 h-4 mr-2" /> Add Point
                                            </Button>
                                        </div>

                                        <div className="space-y-3">
                                            {formData.whats_included.map((point, idx) => (
                                                <div key={idx} className="flex gap-2">
                                                    <div className="flex-1 relative">
                                                        <Check className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-emerald-500" />
                                                        <Input 
                                                            value={point}
                                                            onChange={(e) => {
                                                                const newList = [...formData.whats_included];
                                                                newList[idx] = e.target.value;
                                                                setFormData(p => ({ ...p, whats_included: newList }));
                                                            }}
                                                            placeholder="e.g. 500+ Practice Questions"
                                                            className="h-10 pl-10 rounded-xl bg-white border-emerald-100 text-xs"
                                                        />
                                                    </div>
                                                    <Button 
                                                        type="button" 
                                                        size="sm" 
                                                        variant="ghost" 
                                                        onClick={() => {
                                                            const newList = formData.whats_included.filter((_, i) => i !== idx);
                                                            setFormData(p => ({ ...p, whats_included: newList }));
                                                        }}
                                                        className="h-10 w-10 p-0 rounded-xl text-rose-500 hover:bg-rose-50"
                                                    >
                                                        <Trash2 className="w-4 h-4" />
                                                    </Button>
                                                </div>
                                            ))}
                                            {formData.whats_included.length === 0 && (
                                                <div className="py-4 text-center border-2 border-dashed border-emerald-100 rounded-2xl">
                                                    <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-widest">No custom points added. Using defaults.</p>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Advanced SEO & FAQ Section */}
                                    <div className="space-y-6 col-span-2 p-8 bg-indigo-50/30 rounded-[3rem] border border-indigo-100/50">
                                        <div className="flex items-center gap-3">
                                            <div className="w-10 h-10 rounded-2xl bg-indigo-600 flex items-center justify-center text-white shadow-lg shadow-indigo-200">
                                                <Search className="w-5 h-5" />
                                            </div>
                                            <div>
                                                <h3 className="text-lg font-black text-slate-900 tracking-tight">Google Search Performance</h3>
                                                <p className="text-[10px] text-slate-500 font-medium uppercase tracking-widest">Real SEO Meta & FAQ Schema</p>
                                            </div>
                                        </div>

                                        <div className="grid grid-cols-1 gap-5">
                                            <div className="space-y-2">
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Custom SEO Title (Overrides Product Title)</Label>
                                                <Input 
                                                    value={formData.seo_title} 
                                                    onChange={(e) => setFormData({...formData, seo_title: e.target.value})}
                                                    placeholder="e.g. Best CENT-S Prep Book 2026 | 600+ Questions & Mocks"
                                                    className="h-11 rounded-xl bg-white border-indigo-100"
                                                />
                                            </div>

                                            <div className="space-y-2">
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Meta Description (Snippet for Google)</Label>
                                                <Textarea 
                                                    value={formData.seo_description} 
                                                    onChange={(e) => setFormData({...formData, seo_description: e.target.value})}
                                                    placeholder="Write a compelling 160-character summary to get more clicks..."
                                                    className="rounded-xl bg-white border-indigo-100 min-h-[80px]"
                                                />
                                            </div>

                                            <div className="space-y-2">
                                                <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Canonical URL (Optional)</Label>
                                                <Input 
                                                    value={formData.canonical_url} 
                                                    onChange={(e) => setFormData({...formData, canonical_url: e.target.value})}
                                                    placeholder="https://italostudy.com/original-source"
                                                    className="h-11 rounded-xl bg-white border-indigo-100"
                                                />
                                            </div>

                                            <div className="pt-6 border-t border-indigo-100/30 space-y-3">
                                                <div className="flex items-center justify-between">
                                                    <div>
                                                        <Label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Prefilled Reviews (JSON Format)</Label>
                                                        <p className="text-[10px] text-slate-400 font-medium">Paste an array of reviews to pre-fill this product.</p>
                                                    </div>
                                                    <Button 
                                                        type="button"
                                                        onClick={handleImportReviews}
                                                        disabled={isImportingReviews || !formData.prefilled_reviews.trim()}
                                                        className="h-8 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black uppercase tracking-widest rounded-lg transition-all active:scale-95"
                                                    >
                                                        {isImportingReviews ? <Loader2 className="w-3 h-3 animate-spin mr-2" /> : <Upload className="w-3 h-3 mr-2" />}
                                                        Import Reviews
                                                    </Button>
                                                </div>
                                                <Textarea 
                                                    value={formData.prefilled_reviews} 
                                                    onChange={(e) => setFormData({...formData, prefilled_reviews: e.target.value})}
                                                    placeholder='[{"rating": 5, "title": "Excellent!", "body": "Great book", "user_name": "Mario"}]'
                                                    className="rounded-xl bg-white border-indigo-100 font-mono text-[10px] min-h-[120px]"
                                                />
                                            </div>

                                            {/* FAQ Builder */}
                                            <div className="space-y-4 pt-2">
                                                <div className="flex items-center justify-between">
                                                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-900">Product FAQs (Appears in Google Rich Results)</Label>
                                                    <Button 
                                                        type="button" 
                                                        size="sm" 
                                                        variant="outline" 
                                                        onClick={() => setFormData(p => ({ ...p, faqs: [...p.faqs, { question: '', answer: '' }] }))}
                                                        className="h-8 rounded-xl border-indigo-200 text-indigo-600 hover:bg-indigo-50"
                                                    >
                                                        <Plus className="w-4 h-4 mr-2" /> Add FAQ
                                                    </Button>
                                                </div>

                                                <div className="space-y-3">
                                                    {formData.faqs.map((faq, idx) => (
                                                        <div key={idx} className="p-4 bg-white rounded-2xl border border-indigo-100 space-y-3 relative group/faq">
                                                            <button 
                                                                type="button"
                                                                onClick={() => {
                                                                    const newList = formData.faqs.filter((_, i) => i !== idx);
                                                                    setFormData(p => ({ ...p, faqs: newList }));
                                                                }}
                                                                className="absolute top-2 right-2 p-1 text-slate-300 hover:text-rose-500 transition-colors"
                                                            >
                                                                <Trash2 className="w-4 h-4" />
                                                            </button>
                                                            <div className="space-y-1.5">
                                                                <span className="text-[9px] font-black text-indigo-600 uppercase tracking-widest">Question</span>
                                                                <Input 
                                                                    value={faq.question}
                                                                    onChange={(e) => {
                                                                        const newList = [...formData.faqs];
                                                                        newList[idx].question = e.target.value;
                                                                        setFormData(p => ({ ...p, faqs: newList }));
                                                                    }}
                                                                    placeholder="e.g. Is this book updated for 2026?"
                                                                    className="h-9 rounded-lg border-slate-100 text-xs font-bold"
                                                                />
                                                            </div>
                                                            <div className="space-y-1.5">
                                                                <span className="text-[9px] font-black text-indigo-600 uppercase tracking-widest">Answer</span>
                                                                <Textarea 
                                                                    value={faq.answer}
                                                                    onChange={(e) => {
                                                                        const newList = [...formData.faqs];
                                                                        newList[idx].answer = e.target.value;
                                                                        setFormData(p => ({ ...p, faqs: newList }));
                                                                    }}
                                                                    placeholder="Yes, we update all resources annually..."
                                                                    className="rounded-lg border-slate-100 text-xs min-h-[60px]"
                                                                />
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </form>

                            <div className="p-8 border-t border-slate-100 dark:border-slate-800 flex gap-4">
                                <Button 
                                    onClick={() => setIsFormOpen(false)}
                                    variant="outline" 
                                    className="flex-1 h-14 rounded-2xl font-black uppercase tracking-widest text-xs"
                                >
                                    Cancel
                                </Button>
                                <Button 
                                    disabled={isSubmitting}
                                    onClick={handleFormSubmit}
                                    className="flex-1 h-14 rounded-2xl font-black uppercase tracking-widest text-xs bg-indigo-600 hover:bg-indigo-700 shadow-xl shadow-indigo-100/20"
                                >
                                    {isSubmitting ? <Loader2 className="w-5 h-5 animate-spin" /> : (editingId ? 'Update Product' : 'Create Product')}
                                </Button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
        </div>
    );
}
