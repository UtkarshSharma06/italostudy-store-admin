import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { BookOpen, Loader2, Plus, X, Search, CheckCircle2 } from 'lucide-react';
import { Input } from '@/components/ui/input';

interface CourseAdsSelectorProps {
  formData: any;
  setFormData: (data: any) => void;
}

export default function CourseAdsSelector({ formData, setFormData }: CourseAdsSelectorProps) {
  const [courses, setCourses] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    const fetchCourses = async () => {
      setIsLoading(true);
      const { data, error } = await (supabase.from('courses' as any) as any)
        .select('id, title, price_eur, discount_price_eur, banner_url')
        .eq('is_active', true)
        .order('created_at', { ascending: false });

      if (!error && data) {
        setCourses(data);
      }
      setIsLoading(false);
    };
    fetchCourses();
  }, []);

  const ctaData = formData.cta_data || {};
  const selectedIds: string[] = Array.isArray(ctaData.ad_course_ids) ? ctaData.ad_course_ids : [];

  const toggleCourse = (id: string) => {
    const newIds = selectedIds.includes(id)
      ? selectedIds.filter(cid => cid !== id)
      : [...selectedIds, id];

    setFormData({
      ...formData,
      cta_data: {
        ...ctaData,
        ad_course_ids: newIds
      }
    });
  };

  const removeCourse = (id: string) => {
    setFormData({
      ...formData,
      cta_data: {
        ...ctaData,
        ad_course_ids: selectedIds.filter(cid => cid !== id)
      }
    });
  };

  const filteredCourses = courses.filter(c =>
    (c.title || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const selectedCourses = courses.filter(c => selectedIds.includes(c.id));

  return (
    <div className="space-y-8">
      <div className="bg-white dark:bg-slate-900 p-8 rounded-xl border border-slate-100 dark:border-slate-800 shadow-sm">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 bg-indigo-50 dark:bg-indigo-950/40 rounded-xl flex items-center justify-center text-indigo-600">
            <BookOpen className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-xl font-black text-slate-900 dark:text-white">Course Advertisements</h3>
            <p className="text-sm font-bold text-slate-500 dark:text-slate-400">Select courses to dynamically feature alongside this blog post.</p>
          </div>
        </div>

        <div className="mb-8 p-6 bg-slate-50 dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
          <Label className="text-[10px] font-black uppercase text-slate-400 mb-4 block">
            Currently Selected ({selectedCourses.length})
          </Label>

          {selectedCourses.length === 0 ? (
            <p className="text-sm font-bold text-slate-400 text-center py-4">No courses selected yet. Search and add courses below.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {selectedCourses.map(c => (
                <div key={c.id} className="flex items-center gap-4 bg-white dark:bg-slate-900 p-4 rounded-xl border-2 border-indigo-100 dark:border-indigo-900 shadow-sm relative group">
                  <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0">
                    {c.banner_url ? (
                      <img src={c.banner_url} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-300"><BookOpen className="w-5 h-5" /></div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">{c.title}</h4>
                    <p className="text-xs font-black text-indigo-600">
                      {c.price_eur ? `€${c.discount_price_eur || c.price_eur}` : 'View Course'}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-slate-400 hover:text-rose-500 hover:bg-rose-50 rounded-xl"
                    onClick={() => removeCourse(c.id)}
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <Label className="text-[10px] font-black uppercase text-slate-400 mb-2 block">Available Courses</Label>
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
            <Input
              placeholder="Search courses by title..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="pl-12 h-12 rounded-xl bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700"
            />
          </div>

          <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden max-h-[400px] overflow-y-auto bg-slate-50 dark:bg-slate-800">
            {isLoading ? (
              <div className="flex flex-col items-center justify-center py-12">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-500 mb-4" />
                <p className="text-xs font-bold text-slate-400">Loading courses...</p>
              </div>
            ) : filteredCourses.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-sm font-bold text-slate-400">No courses found.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-700">
                {filteredCourses.map(c => {
                  const isSelected = selectedIds.includes(c.id);
                  return (
                    <div
                      key={c.id}
                      className={`flex items-center justify-between p-4 transition-colors hover:bg-white dark:hover:bg-slate-900 cursor-pointer ${isSelected ? 'bg-indigo-50 dark:bg-indigo-950/40' : ''}`}
                      onClick={() => toggleCourse(c.id)}
                    >
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 overflow-hidden shrink-0">
                          {c.banner_url ? (
                            <img src={c.banner_url} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-300"><BookOpen className="w-4 h-4" /></div>
                          )}
                        </div>
                        <div>
                          <h5 className="font-bold text-slate-900 dark:text-white text-sm">{c.title}</h5>
                          <span className="text-xs font-black text-indigo-600">
                            {c.price_eur ? `€${c.discount_price_eur || c.price_eur}` : 'View Course'}
                          </span>
                        </div>
                      </div>
                      <Button type="button" variant={isSelected ? 'default' : 'outline'} size="sm" className="rounded-xl pointer-events-none">
                        {isSelected ? <><CheckCircle2 className="w-4 h-4 mr-1" /> Selected</> : <><Plus className="w-4 h-4 mr-1" /> Add</>}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
