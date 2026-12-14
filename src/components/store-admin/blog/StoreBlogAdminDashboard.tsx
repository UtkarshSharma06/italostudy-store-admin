import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search as SearchIcon,
  Globe,
  Image as ImageIcon,
  Settings,
  MessageSquare,
  Sparkles,
  ChevronRight,
  ArrowLeft,
  Eye,
  MousePointer,
  ShoppingBag,
  BookOpen,
  Star,
  User
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import SEOSection from './SEOSection';
import ContentSEOAnalyzer from './ContentSEOAnalyzer';
import MediaSEOManager from './MediaSEOManager';
import FAQBuilder from './FAQBuilder';
import CTABuilder from './CTABuilder';
import StoreAdsSelector from './StoreAdsSelector';
import CourseAdsSelector from './CourseAdsSelector';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/lib/auth';

interface StoreBlogAdminDashboardProps {
  onBack: () => void;
  post?: any;
  onSaveSuccess: () => void;
}

export default function StoreBlogAdminDashboard({ onBack, post, onSaveSuccess }: StoreBlogAdminDashboardProps) {
  const { toast } = useToast();
  const { user } = useAuth() as any;
  const [activeTab, setActiveTab] = useState('metadata');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    const fetchCategories = async () => {
      const { data } = await (supabase.from('store_blog_categories' as any) as any)
        .select('id, name')
        .order('name', { ascending: true });
      if (data) setCategories(data);
    };
    fetchCategories();
  }, []);

  const unwrapContent = (content: any): string => {
    if (!content) return '';
    if (typeof content === 'object' && content !== null && 'body' in content) {
      return unwrapContent(content.body);
    }
    if (typeof content === 'string') {
      try {
        if (content.trim().startsWith('{') && content.includes('"body"')) {
          const parsed = JSON.parse(content);
          if (parsed && typeof parsed === 'object' && 'body' in parsed) {
            return unwrapContent(parsed.body);
          }
        }
      } catch {}
    }
    return String(content);
  };

  const getInitialCustomHtmlState = (content: any): boolean => {
    if (typeof content === 'object' && content !== null && 'is_custom_html' in content) {
      return !!content.is_custom_html;
    }
    if (typeof content === 'string') {
      try {
        if (content.trim().startsWith('{') && content.includes('"is_custom_html"')) {
          const parsed = JSON.parse(content);
          return !!parsed.is_custom_html;
        }
      } catch {}
    }
    return false;
  };

  // Backwards-compatible hydration of cta_data (supports ad_product_ids/ad_course_ids on cta_data or cta_config)
  const initialCtaData = (() => {
    const rawData = post?.cta_data && typeof post.cta_data === 'object' ? post.cta_data : {};
    const rawCfg = post?.cta_config && !Array.isArray(post.cta_config) && typeof post.cta_config === 'object' ? post.cta_config : {};
    return {
      ad_product_ids: rawData.ad_product_ids || rawCfg.ad_product_ids || [],
      ad_course_ids: rawData.ad_course_ids || rawCfg.ad_course_ids || [],
    };
  })();

  const [formData, setFormData] = useState({
    title: post?.title || '',
    slug: post?.slug || '',
    excerpt: post?.excerpt || '',
    content: unwrapContent(post?.content),
    is_custom_html: getInitialCustomHtmlState(post?.content),
    status: (post?.status || 'draft') as 'draft' | 'published',
    is_featured: Boolean(post?.is_featured),
    author_name: post?.author_name || 'ItaloStudy Editorial',
    author_role: post?.author_role || 'Academic Publishing Team',
    featured_image: post?.featured_image || '',
    category_id: post?.category_id || '',
    seo_title: post?.seo_title || '',
    meta_description: post?.meta_description || '',
    canonical_url: post?.canonical_url || '',
    focus_keyword: post?.focus_keyword || '',
    alt_text: post?.alt_text || '',
    image_title: post?.image_title || '',
    faq_schema: post?.faq_schema || [],
    cta_config: post?.cta_config || null,
    cta_data: initialCtaData,
    seo_metadata: post?.seo_metadata || {
      indexing: { index: true, follow: true },
      og: { title: '', description: '', image: '' },
      twitter: { card: 'summary_large_image' }
    }
  });

  const tabs = [
    { id: 'metadata', label: 'Metadata & SEO', icon: Globe },
    { id: 'content', label: 'Editor & Analysis', icon: SearchIcon },
    { id: 'media', label: 'Media & Social', icon: ImageIcon },
    { id: 'faqs', label: 'FAQs & Schema', icon: MessageSquare },
    { id: 'cta', label: 'CTA Builder', icon: MousePointer },
    { id: 'store_ads', label: 'Store Ads', icon: ShoppingBag },
    { id: 'course_ads', label: 'Course Ads', icon: BookOpen },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  // Lightweight live completeness score for sidebar indicator
  const seoCompleteness = (() => {
    let score = 0;
    if (formData.title.trim()) score += 20;
    if (formData.seo_title.trim().length >= 30) score += 15;
    if (formData.meta_description.trim().length >= 80) score += 15;
    if (formData.focus_keyword.trim()) score += 15;
    if (formData.featured_image.trim() && formData.alt_text.trim()) score += 15;
    if ((formData.content || '').replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length >= 300) score += 20;
    return score;
  })();

  const handleSave = async () => {
    setIsSubmitting(true);
    try {
      if (!formData.title.trim()) {
        toast({
          title: 'Title Required',
          description: 'Please enter a post title before saving.',
          variant: 'destructive'
        });
        setIsSubmitting(false);
        return;
      }

      let finalSlug = formData.slug.trim();
      if (!finalSlug && formData.title) {
        finalSlug = formData.title
          .toLowerCase()
          .trim()
          .replace(/[^\w\s-]/g, '')
          .replace(/[\s_-]+/g, '-')
          .replace(/^-+|-+$/g, '');
        setFormData(prev => ({ ...prev, slug: finalSlug }));
      }

      if (!finalSlug) {
        toast({
          title: 'Validation Error',
          description: 'A URL slug is required. Please add a title or slug.',
          variant: 'destructive'
        });
        setIsSubmitting(false);
        return;
      }

      let slugQuery = (supabase.from('store_blog_posts' as any) as any)
        .select('id')
        .eq('slug', finalSlug);

      if (post?.id) {
        slugQuery = slugQuery.neq('id', post.id);
      }

      const { data: existingPosts, error: slugCheckError } = await slugQuery;
      if (slugCheckError) throw slugCheckError;

      if (existingPosts && existingPosts.length > 0) {
        toast({
          title: 'URL Slug Unavailable',
          description: `The slug "/blog/${finalSlug}" is already in use by another store blog post.`,
          variant: 'destructive'
        });
        setIsSubmitting(false);
        return;
      }

      // Auto-detect FAQs from <details> blocks
      const finalFaqs = [...(formData.faq_schema || [])];
      try {
        const doc = new DOMParser().parseFromString(formData.content || '', 'text/html');
        const detailsEls = doc.querySelectorAll('details');
        if (detailsEls.length > 0) {
          const autoFaqs = Array.from(detailsEls).map(el => {
            const summary = el.querySelector('summary')?.textContent?.trim() || '';
            let answer = '';
            el.childNodes.forEach(node => {
              if (node.nodeName.toLowerCase() !== 'summary') {
                answer += (node.textContent || '') + ' ';
              }
            });
            answer = answer.trim().replace(/\s\s+/g, ' ');
            return {
              id: Math.random().toString(36).substring(2, 9),
              question: summary,
              answer
            };
          }).filter(f => f.question && f.answer);

          autoFaqs.forEach(auto => {
            if (!finalFaqs.find((f: any) => f.question.toLowerCase() === auto.question.toLowerCase())) {
              finalFaqs.push(auto);
            }
          });
        }
      } catch (err) {
        console.error('Error parsing FAQs', err);
      }

      const { is_custom_html, ...restFormData } = formData;
      const nowIso = new Date().toISOString();
      const publishedAt =
        formData.status === 'published'
          ? (post?.published_at || nowIso)
          : (post?.published_at || null);

      const dataToSave = {
        ...restFormData,
        category_id: formData.category_id || null,
        canonical_url: formData.canonical_url?.trim() || null,
        author_id: post?.author_id || user?.id || null,
        slug: finalSlug,
        content: { body: formData.content, is_custom_html },
        faq_schema: finalFaqs,
        cta_config: formData.cta_config || null,
        cta_data: formData.cta_data || {},
        published_at: publishedAt,
        updated_at: nowIso
      };

      const { error } = post?.id
        ? await (supabase.from('store_blog_posts' as any) as any).update(dataToSave).eq('id', post.id)
        : await (supabase.from('store_blog_posts' as any) as any).insert([dataToSave]);

      if (error) throw error;

      toast({
        title: post?.id ? 'Store blog post updated!' : 'Store blog post created!',
        description: 'All SEO settings, CTAs, and store ads saved successfully.'
      });
      onSaveSuccess();
    } catch (error: any) {
      toast({
        title: 'Error saving post',
        description: error.message,
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePreview = () => {
    if (!formData.slug) {
      toast({
        title: 'Cannot Preview',
        description: 'Please save the post with a valid slug first.',
        variant: 'destructive'
      });
      return;
    }
    window.open(`https://store.italostudy.com/blog/${formData.slug}`, '_blank', 'noopener,noreferrer');
  };

  const circumference = 2 * Math.PI * 20;
  const strokeOffset = circumference - (seoCompleteness / 100) * circumference;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-800 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col">
      {/* Header */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 lg:px-8 py-4 flex items-center justify-between sticky top-0 z-20 gap-4">
        <div className="flex items-center gap-4">
          <Button type="button" variant="ghost" size="icon" onClick={onBack} className="rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800">
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <div>
            <h2 className="text-lg font-black text-slate-900 dark:text-white leading-none mb-1">
              {post ? 'Edit Store Post' : 'Create Store Blog Post'}
            </h2>
            <p className="text-[10px] font-bold text-slate-400 uppercase flex items-center gap-2">
              <Sparkles className="w-3 h-3 text-indigo-500" /> Store Editorial · SEO-Guarded
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" onClick={handlePreview} className="rounded-xl font-bold text-xs h-10 border-2">
            <Eye className="w-4 h-4 mr-2" /> Preview
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={isSubmitting}
            className="rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-black text-xs uppercase h-10 px-6 shadow-lg shadow-slate-200 dark:shadow-none transition-all"
          >
            {isSubmitting ? 'Saving...' : formData.status === 'published' ? 'Save & Publish' : 'Save Draft'}
          </Button>
        </div>
      </header>

      {/* Mobile Tab Bar */}
      <div className="flex lg:hidden overflow-x-auto gap-2 px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'px-3 py-2 rounded-lg text-[10px] font-black uppercase whitespace-nowrap flex items-center gap-1.5 shrink-0',
              activeTab === tab.id ? 'bg-indigo-50 text-indigo-600' : 'text-slate-500'
            )}
          >
            <tab.icon className="w-3.5 h-3.5" />
            {tab.label}
          </button>
        ))}
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar Tabs */}
        <aside className="w-64 bg-white dark:bg-slate-900 border-r border-slate-100 dark:border-slate-800 p-4 space-y-1 overflow-y-auto hidden lg:block">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'w-full flex items-center gap-3 p-4 rounded-xl transition-all group',
                activeTab === tab.id
                  ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <tab.icon className={cn('w-5 h-5', activeTab === tab.id ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 group-hover:text-slate-900 dark:group-hover:text-white')} />
              <span className="font-black uppercase tracking-tight text-[10px]">{tab.label}</span>
              {activeTab === tab.id && <ChevronRight className="w-4 h-4 ml-auto" />}
            </button>
          ))}

          <div className="mt-8 p-6 bg-slate-50 dark:bg-slate-800 rounded-xl border border-slate-100 dark:border-slate-700">
            <p className="text-[9px] font-black text-slate-400 uppercase mb-4">Readiness Score</p>
            <div className="flex items-center gap-3">
              <div className="relative w-12 h-12 flex items-center justify-center">
                <svg className="w-full h-full transform -rotate-90" viewBox="0 0 48 48">
                  <circle cx="24" cy="24" r="20" className="stroke-slate-200 dark:stroke-slate-700 fill-none" strokeWidth="4" />
                  <circle
                    cx="24" cy="24" r="20"
                    className={cn('fill-none transition-all duration-500', seoCompleteness >= 80 ? 'stroke-emerald-500' : 'stroke-indigo-500')}
                    strokeWidth="4"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeOffset}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="absolute text-[10px] font-black text-slate-800 dark:text-white">{seoCompleteness}%</span>
              </div>
              <div className="flex-1">
                <p className="text-[10px] font-black text-slate-800 dark:text-slate-200">Post Metadata</p>
                <div className="flex items-center gap-1 mt-1">
                  <div className={cn('h-1.5 w-1.5 rounded-full', seoCompleteness >= 80 ? 'bg-emerald-500' : 'bg-amber-500')} />
                  <p className="text-[8px] font-bold text-slate-400 uppercase">
                    {seoCompleteness >= 80 ? 'Publish Ready' : 'Needs Details'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Content Area */}
        <main className="flex-1 overflow-y-auto bg-white dark:bg-slate-900 p-6 lg:p-8">
          <div className="max-w-4xl mx-auto">
            <AnimatePresence mode="wait">
              {activeTab === 'metadata' && (
                <motion.div key="metadata" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <SEOSection formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'content' && (
                <motion.div key="content" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <ContentSEOAnalyzer formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'media' && (
                <motion.div key="media" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <MediaSEOManager formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'faqs' && (
                <motion.div key="faqs" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <FAQBuilder formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'cta' && (
                <motion.div key="cta" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <CTABuilder formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'store_ads' && (
                <motion.div key="store_ads" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <StoreAdsSelector formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'course_ads' && (
                <motion.div key="course_ads" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                  <CourseAdsSelector formData={formData} setFormData={setFormData} />
                </motion.div>
              )}

              {activeTab === 'settings' && (
                <div className="space-y-8">
                  <div className="bg-slate-50 dark:bg-slate-800 p-8 rounded-xl border border-slate-100 dark:border-slate-700">
                    <h3 className="text-xl font-black mb-6 flex items-center gap-3">
                      <Settings className="w-6 h-6 text-slate-800 dark:text-slate-200" /> Post Configuration
                    </h3>

                    {/* Slug Management */}
                    <div className="mb-8">
                      <Label className="text-[10px] font-black uppercase text-slate-400 ml-1 mb-2 block">
                        URL Slug (Auto-generated if empty)
                      </Label>
                      <div className="flex flex-col sm:flex-row gap-4">
                        <div className="flex-1 relative">
                          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs select-none">
                            store.italostudy.com/blog/
                          </span>
                          <Input
                            value={formData.slug}
                            onChange={(e) => setFormData({ ...formData, slug: e.target.value })}
                            className="pl-48 h-14 rounded-xl border-2 border-slate-100 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900"
                            placeholder="my-awesome-store-guide"
                          />
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            const slug = formData.title
                              .toLowerCase()
                              .trim()
                              .replace(/[^\w\s-]/g, '')
                              .replace(/[\s_-]+/g, '-')
                              .replace(/^-+|-+$/g, '');
                            setFormData({ ...formData, slug });
                          }}
                          className="h-14 rounded-xl px-6 font-bold"
                        >
                          Generate from Title
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                      <div className="space-y-3">
                        <Label className="text-[10px] font-black uppercase text-slate-400 ml-1">Live Status</Label>
                        <select
                          className="w-full bg-white dark:bg-slate-900 border-2 border-slate-100 dark:border-slate-700 rounded-xl h-14 px-6 font-bold focus:border-indigo-500 transition-all outline-none"
                          value={formData.status}
                          onChange={(e) => setFormData({ ...formData, status: e.target.value as 'draft' | 'published' })}
                        >
                          <option value="draft">Draft (Hidden)</option>
                          <option value="published">Published (Live)</option>
                        </select>
                      </div>
                      <div className="space-y-3">
                        <Label className="text-[10px] font-black uppercase text-slate-400 ml-1">Category</Label>
                        <select
                          className="w-full bg-white dark:bg-slate-900 border-2 border-slate-100 dark:border-slate-700 rounded-xl h-14 px-6 font-bold focus:border-indigo-500 transition-all outline-none"
                          value={formData.category_id}
                          onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                        >
                          <option value="">Uncategorized</option>
                          {categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>{cat.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Author Attribution */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                      <div className="space-y-3">
                        <Label className="text-[10px] font-black uppercase text-slate-400 ml-1 flex items-center gap-1.5">
                          <User className="w-3 h-3" /> Author Name
                        </Label>
                        <Input
                          value={formData.author_name}
                          onChange={(e) => setFormData({ ...formData, author_name: e.target.value })}
                          className="h-14 rounded-xl border-2 border-slate-100 dark:border-slate-700 px-6 font-bold bg-white dark:bg-slate-900"
                          placeholder="ItaloStudy Editorial"
                        />
                      </div>
                      <div className="space-y-3">
                        <Label className="text-[10px] font-black uppercase text-slate-400 ml-1">Author Role / Byline</Label>
                        <Input
                          value={formData.author_role}
                          onChange={(e) => setFormData({ ...formData, author_role: e.target.value })}
                          className="h-14 rounded-xl border-2 border-slate-100 dark:border-slate-700 px-6 font-bold bg-white dark:bg-slate-900"
                          placeholder="Academic Publishing Team"
                        />
                      </div>
                    </div>

                    {/* Featured Toggle */}
                    <div className="mb-4 flex items-center justify-between bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/30 flex items-center justify-center text-amber-500">
                          <Star className="w-5 h-5" />
                        </div>
                        <div>
                          <h4 className="text-sm font-black text-slate-900 dark:text-white mb-0.5">Featured Lead Story</h4>
                          <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Pin this article to the hero spotlight at the top of the Store Blog.</p>
                        </div>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          className="sr-only peer"
                          checked={formData.is_featured}
                          onChange={(e) => setFormData({ ...formData, is_featured: e.target.checked })}
                        />
                        <div className="w-14 h-7 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-1 after:left-1 after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500" />
                      </label>
                    </div>

                    {/* Custom HTML Mode */}
                    <div className="flex items-center justify-between bg-white dark:bg-slate-900 p-6 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700">
                      <div>
                        <h4 className="text-sm font-black text-slate-900 dark:text-white mb-1">Custom HTML Mode</h4>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Bypass standard editor formatting and render raw HTML structure.</p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          className="sr-only peer"
                          checked={formData.is_custom_html}
                          onChange={(e) => setFormData({ ...formData, is_custom_html: e.target.checked })}
                        />
                        <div className="w-14 h-7 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-1 after:left-1 after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600" />
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </AnimatePresence>
          </div>
        </main>
      </div>
    </div>
  );
}
