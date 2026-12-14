import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import {
  Trash2,
  Loader2,
  Pencil,
  Eye,
  Plus,
  Sparkles,
  Search,
  Tags,
  Star,
  ExternalLink
} from 'lucide-react';
import { format } from 'date-fns';
import StoreBlogAdminDashboard from './StoreBlogAdminDashboard';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';

interface BlogPostSummary {
  id: string;
  title: string;
  slug: string;
  status: 'draft' | 'published';
  is_featured?: boolean;
  featured_image: string;
  category_id?: string;
  created_at: string;
  views: number;
}

interface BlogCategory {
  id: string;
  name: string;
  slug: string;
  description?: string;
}

interface StoreBlogManagerProps {
  permissions?: {
    can_edit: boolean;
    can_delete: boolean;
    can_export: boolean;
  };
  isSuperAdmin?: boolean;
}

export default function StoreBlogManager({ permissions, isSuperAdmin = true }: StoreBlogManagerProps) {
  const [posts, setPosts] = useState<BlogPostSummary[]>([]);
  const [categories, setCategories] = useState<BlogCategory[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDashboardOpen, setIsDashboardOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPosts, setTotalPosts] = useState(0);
  const [isCatDialogOpen, setIsCatDialogOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [isSavingCat, setIsSavingCat] = useState(false);
  const itemsPerPage = 10;
  const { toast } = useToast();

  const canEdit = isSuperAdmin || permissions?.can_edit === true;
  const canDelete = isSuperAdmin || permissions?.can_delete === true;

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, activeTab]);

  useEffect(() => {
    if (!isDashboardOpen) {
      fetchPosts();
      fetchCategories();
    }
  }, [currentPage, searchQuery, activeTab, isDashboardOpen]);

  const fetchCategories = async () => {
    const { data } = await (supabase.from('store_blog_categories' as any) as any)
      .select('id, name, slug, description')
      .order('name', { ascending: true });
    if (data) setCategories(data);
  };

  const fetchPosts = async () => {
    setIsLoading(true);
    try {
      let query = (supabase.from('store_blog_posts' as any) as any)
        .select('id, title, slug, status, is_featured, featured_image, created_at, views, category_id', { count: 'exact' });

      if (activeTab !== 'all') {
        query = query.eq('status', activeTab);
      }

      if (searchQuery) {
        query = query.ilike('title', `%${searchQuery}%`);
      }

      const from = (currentPage - 1) * itemsPerPage;
      const to = from + itemsPerPage - 1;

      const { data, count, error } = await query
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;

      setPosts((data as any) || []);
      setTotalPosts(count || 0);
    } catch (error: any) {
      toast({
        title: 'Error fetching store blog posts',
        description: error.message,
        variant: 'destructive'
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeletePost = async (id: string) => {
    if (!confirm('Are you sure you want to delete this store blog post?')) return;

    const { error } = await (supabase.from('store_blog_posts' as any) as any)
      .delete()
      .eq('id', id);

    if (error) {
      toast({
        title: 'Error deleting post',
        description: error.message,
        variant: 'destructive'
      });
    } else {
      toast({ title: 'Post Deleted' });
      fetchPosts();
    }
  };

  const handleEditPost = async (postSummary: BlogPostSummary) => {
    if (!canEdit) {
      toast({ title: 'Access Denied', description: 'Modifying blog posts is not allowed.', variant: 'destructive' });
      return;
    }

    setIsLoading(true);
    const { data, error } = await (supabase.from('store_blog_posts' as any) as any)
      .select('*')
      .eq('id', postSummary.id)
      .single();

    if (error) {
      toast({
        title: 'Error fetching full post',
        description: error.message,
        variant: 'destructive'
      });
      setIsLoading(false);
      return;
    }

    setEditingPost(data);
    setIsDashboardOpen(true);
    setIsLoading(false);
  };

  const handleToggleStatus = async (id: string, currentStatus: string) => {
    if (!canEdit) return;
    const newStatus = currentStatus === 'published' ? 'draft' : 'published';
    const updates: any = { status: newStatus };
    if (newStatus === 'published') {
      updates.published_at = new Date().toISOString();
    }

    const { error } = await (supabase.from('store_blog_posts' as any) as any)
      .update(updates)
      .eq('id', id);

    if (error) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    } else {
      toast({ title: 'Status Updated', description: `Post marked as ${newStatus}` });
      fetchPosts();
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setIsSavingCat(true);
    try {
      const slug = newCatName
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, '')
        .replace(/[\s_-]+/g, '-')
        .replace(/^-+|-+$/g, '');

      const { error } = await (supabase.from('store_blog_categories' as any) as any)
        .insert([{ name: newCatName.trim(), slug, description: newCatDesc.trim() || null }]);

      if (error) throw error;
      setNewCatName('');
      setNewCatDesc('');
      toast({ title: 'Category Created' });
      fetchCategories();
    } catch (err: any) {
      toast({ title: 'Error creating category', description: err.message, variant: 'destructive' });
    } finally {
      setIsSavingCat(false);
    }
  };

  const handleDeleteCategory = async (id: string) => {
    if (!confirm('Delete this category? Posts in this category will become Uncategorized.')) return;
    const { error } = await (supabase.from('store_blog_categories' as any) as any)
      .delete()
      .eq('id', id);
    if (error) {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    } else {
      toast({ title: 'Category Deleted' });
      fetchCategories();
    }
  };

  if (isDashboardOpen) {
    return (
      <StoreBlogAdminDashboard
        post={editingPost}
        onBack={() => {
          setIsDashboardOpen(false);
          setEditingPost(null);
        }}
        onSaveSuccess={() => {
          setIsDashboardOpen(false);
          setEditingPost(null);
          fetchPosts();
        }}
      />
    );
  }

  const totalPages = Math.ceil(totalPosts / itemsPerPage);

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-3">
            <Sparkles className="w-6 h-6 text-indigo-600" />
            Store Blog Authority
          </h2>
          <p className="text-slate-500 dark:text-slate-400 font-bold text-xs mt-1">
            Publish SEO-optimized editorial guides, book reviews, and product stories directly to store.italostudy.com/blog.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <a
            href="https://store.italostudy.com/blog"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Button type="button" variant="outline" className="rounded-xl h-12 px-5 font-bold gap-2">
              <ExternalLink className="w-4 h-4" />
              View Live Blog
            </Button>
          </a>
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsCatDialogOpen(true)}
            className="rounded-xl h-12 px-5 font-bold gap-2"
          >
            <Tags className="w-4 h-4" />
            Categories ({categories.length})
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (!canEdit) {
                toast({ title: 'Access Denied', description: 'Writing blog posts is not allowed.', variant: 'destructive' });
                return;
              }
              setEditingPost(null);
              setIsDashboardOpen(true);
            }}
            className="bg-slate-900 hover:bg-slate-800 text-white rounded-xl h-12 px-6 font-black uppercase text-xs gap-2 shadow-xl shadow-slate-200 dark:shadow-none"
          >
            <Plus className="w-4 h-4" />
            Create New Entry
          </Button>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-8 shadow-sm">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 mb-8">
            <TabsList className="bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              <TabsTrigger value="all" className="rounded-xl px-6 data-[state=active]:bg-white dark:data-[state=active]:bg-slate-900 data-[state=active]:shadow-sm">All Posts</TabsTrigger>
              <TabsTrigger value="published" className="rounded-xl px-6 data-[state=active]:bg-white dark:data-[state=active]:bg-slate-900 data-[state=active]:shadow-sm">Published</TabsTrigger>
              <TabsTrigger value="draft" className="rounded-xl px-6 data-[state=active]:bg-white dark:data-[state=active]:bg-slate-900 data-[state=active]:shadow-sm">Drafts</TabsTrigger>
            </TabsList>

            <div className="flex items-center gap-4 w-full lg:w-auto">
              <div className="relative flex-1 lg:w-72">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  placeholder="Search articles..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-11 h-12 bg-slate-50 dark:bg-slate-800 border-transparent focus:bg-white dark:focus:bg-slate-900 rounded-xl font-bold"
                />
              </div>
            </div>
          </div>

          <TabsContent value={activeTab} className="mt-0 outline-none">
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="px-6 py-4">Article</th>
                      <th className="px-6 py-4">Status</th>
                      <th className="px-6 py-4">Views</th>
                      <th className="px-6 py-4">Date</th>
                      <th className="px-6 py-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {isLoading ? (
                      <tr>
                        <td colSpan={5} className="py-20 text-center">
                          <Loader2 className="w-8 h-8 animate-spin text-indigo-500 mx-auto mb-4" />
                          <p className="font-bold text-slate-400">Loading store articles...</p>
                        </td>
                      </tr>
                    ) : posts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-20 text-center">
                          <Sparkles className="w-8 h-8 text-yellow-500 mx-auto mb-4 opacity-40" />
                          <p className="font-bold text-slate-400">No store blog articles found.</p>
                        </td>
                      </tr>
                    ) : (
                      posts.map((post) => (
                        <tr key={post.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors group">
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-4">
                              <div className="w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 flex-shrink-0 overflow-hidden border border-slate-200 dark:border-slate-700">
                                {post.featured_image ? (
                                  <img src={post.featured_image} alt="" className="w-full h-full object-cover" />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center text-xs font-black text-slate-400">
                                    BLOG
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className="font-black text-slate-900 dark:text-white group-hover:text-indigo-600 transition-colors line-clamp-1">
                                    {post.title}
                                  </p>
                                  {post.is_featured && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-100 text-amber-700 shrink-0">
                                      <Star className="w-2.5 h-2.5 fill-amber-500" /> Featured
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs font-bold text-slate-400">/blog/{post.slug}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <Badge
                              variant="secondary"
                              className={`cursor-pointer hover:opacity-80 text-xs font-black border ${
                                post.status === 'published'
                                  ? 'bg-emerald-50 text-emerald-600 border-emerald-200'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                              }`}
                              onClick={() => handleToggleStatus(post.id, post.status)}
                            >
                              {post.status}
                            </Badge>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                              <Eye className="w-4 h-4 opacity-50" />
                              <span className="font-black text-xs">{post.views || 0}</span>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                              {format(new Date(post.created_at), 'MMM d, yyyy')}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center justify-end gap-2">
                              <a href={`https://store.italostudy.com/blog/${post.slug}`} target="_blank" rel="noopener noreferrer">
                                <Button type="button" size="icon" variant="ghost" className="rounded-xl w-8 h-8 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50">
                                  <Eye className="w-4 h-4" />
                                </Button>
                              </a>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="rounded-xl w-8 h-8 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50"
                                onClick={() => handleEditPost(post)}
                              >
                                <Pencil className="w-4 h-4" />
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="rounded-xl w-8 h-8 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                onClick={() => {
                                  if (!canDelete) {
                                    toast({ title: 'Access Denied', description: 'Deleting blog posts is not allowed.', variant: 'destructive' });
                                    return;
                                  }
                                  handleDeletePost(post.id);
                                }}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pagination */}
            {!isLoading && totalPages > 1 && (
              <div className="flex items-center justify-between mt-6">
                <p className="text-sm font-bold text-slate-400">
                  Showing <span className="text-slate-900 dark:text-white">{(currentPage - 1) * itemsPerPage + 1}</span> to{' '}
                  <span className="text-slate-900 dark:text-white">{Math.min(currentPage * itemsPerPage, totalPosts)}</span> of{' '}
                  <span className="text-slate-900 dark:text-white">{totalPosts}</span> posts
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="rounded-xl font-bold border-slate-200 dark:border-slate-800"
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="rounded-xl font-bold border-slate-200 dark:border-slate-800"
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Categories Management Modal */}
      <Dialog open={isCatDialogOpen} onOpenChange={setIsCatDialogOpen}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black text-xl">Store Blog Categories</DialogTitle>
            <DialogDescription>Organize store blog posts by editorial topic.</DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateCategory} className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label className="text-[10px] font-black uppercase text-slate-400">Category Name</Label>
              <Input
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="e.g., Study Guides"
                className="h-11 rounded-xl font-bold"
                required
              />
            </div>
            <div className="space-y-2">
              <Label className="text-[10px] font-black uppercase text-slate-400">Description (optional)</Label>
              <Input
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                placeholder="Short summary for editorial header"
                className="h-11 rounded-xl font-bold"
              />
            </div>
            <Button type="submit" disabled={isSavingCat} className="w-full h-11 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs uppercase">
              {isSavingCat ? 'Adding...' : 'Add Category'}
            </Button>
          </form>

          <div className="mt-4 space-y-2 max-h-60 overflow-y-auto">
            {categories.map((cat) => (
              <div key={cat.id} className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700">
                <div>
                  <p className="font-bold text-sm text-slate-900 dark:text-white">{cat.name}</p>
                  <p className="text-[11px] text-slate-400">/{cat.slug}</p>
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => handleDeleteCategory(cat.id)}
                  className="text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
