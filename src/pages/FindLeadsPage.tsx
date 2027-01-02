import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Globe2,
  History,
  Info,
  MapPin,
  Phone,
  Plus,
  Radar,
  Search,
  Star,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { apiFetch, ApiError, errorMessage } from '@/lib/api';
import { buildQuery, downloadTextFile, formatDate, formatRelative, scoreColorClass } from '@/lib/utils';
import { toCsv } from '../../shared/csv';
import { TARGET_INDUSTRIES } from '../../shared/constants';
import type { DiscoveredBusiness, LeadSearchResult, SearchHistoryEntry } from '../../shared/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
} from '@/components/ui/primitives';
import { Checkbox } from '@/components/ui/overlays';

const COUNTRY_SUGGESTIONS = ['United States', 'United Kingdom', 'Canada', 'Australia', 'United Arab Emirates', 'Germany', 'France', 'Spain', 'India', 'Singapore', 'South Africa', 'Brazil'];
const NICHE_SUGGESTIONS = ['Dental clinics', 'Restaurants', 'Law firms', 'Real estate agencies', 'Beauty salons', 'Hotels', 'Fitness studios', 'Construction companies', 'E-commerce stores', 'Digital marketing agencies', 'Auto repair shops', 'Accounting firms'];

interface SearchForm {
  niche: string;
  category: string;
  business_name: string;
  city: string;
  country: string;
  website_filter: 'any' | 'has_website' | 'no_website_listed';
  website_quality: 'any' | 'needs_audit' | 'weak' | 'fair' | 'strong';
}

const EMPTY_FORM: SearchForm = {
  niche: '',
  category: '',
  business_name: '',
  city: '',
  country: 'United States',
  website_filter: 'any',
  website_quality: 'any',
};

function sourceLabelFor(item: DiscoveredBusiness): string {
  return item.map_url?.includes('openstreetmap.org') ? 'OpenStreetMap' : 'Google Places';
}

function mapLinkLabel(url: string | null): string {
  if (!url) return 'Map';
  if (url.includes('openstreetmap.org')) return 'OpenStreetMap';
  if (url.includes('google.')) return 'Google Maps';
  return 'Map';
}

function searchParams(form: SearchForm, pageToken = '', page = 1): string {
  return buildQuery({
    niche: form.niche.trim(),
    category: form.category.trim(),
    business_name: form.business_name.trim(),
    city: form.city.trim(),
    country: form.country.trim(),
    website_filter: form.website_filter,
    website_quality: form.website_quality,
    pageToken,
    page,
  });
}

export default function FindLeadsPage() {
  const queryClient = useQueryClient();
  const [form, setForm] = React.useState<SearchForm>(EMPTY_FORM);
  const [submitted, setSubmitted] = React.useState<SearchForm | null>(null);
  const [pageToken, setPageToken] = React.useState('');
  const [pageNumber, setPageNumber] = React.useState(1);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [addedIds, setAddedIds] = React.useState<Set<string>>(new Set());
  const [tokenExpired, setTokenExpired] = React.useState(false);

  const searchKey = submitted ? ['lead-search', searchParams(submitted, pageToken, pageNumber)] : ['lead-search', 'idle'];

  const searchQuery = useQuery({
    queryKey: searchKey,
    queryFn: () => apiFetch<LeadSearchResult>(`/lead-search${searchParams(submitted as SearchForm, pageToken, pageNumber)}`),
    enabled: submitted !== null,
    retry: false,
    staleTime: 60_000,
  });

  const historyQuery = useQuery({
    queryKey: ['lead-search-history'],
    queryFn: () => apiFetch<{ items: SearchHistoryEntry[] }>('/lead-search/history'),
  });

  const clearHistory = useMutation({
    mutationFn: () => apiFetch('/lead-search/history', { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lead-search-history'] });
      toast.success('Search history cleared.');
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const items = searchQuery.data?.items ?? [];
  const resultKey = searchQuery.data ? JSON.stringify(searchQuery.data.filters_echo) + String(pageNumber) : '';

  React.useEffect(() => {
    setSelected(new Set());
    setAddedIds(new Set());
    setTokenExpired(false);
  }, [resultKey]);

  // If the search page token expired, offer to restart from page 1.
  React.useEffect(() => {
    if (searchQuery.error instanceof ApiError && /token|expired/i.test(searchQuery.error.message) && pageNumber > 1) {
      setTokenExpired(true);
    }
  }, [searchQuery.error, pageNumber]);

  function update<K extends keyof SearchForm>(key: K, value: SearchForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function runSearch(event?: React.FormEvent) {
    event?.preventDefault();
    if (!form.niche.trim() && !form.category.trim() && !form.business_name.trim()) {
      toast.error('Enter a niche, category or business name to search.');
      return;
    }
    if (!form.city.trim() && !form.country.trim() && !form.business_name.trim()) {
      toast.error('Add a city or country to focus your search.');
      return;
    }
    setPageToken('');
    setPageNumber(1);
    setSubmitted({ ...form });
    setTokenExpired(false);
  }

  function nextPage() {
    const token = searchQuery.data?.next_page_token;
    if (!token) return;
    setPageToken(token);
    setPageNumber((value) => value + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function previousPage() {
    // Google page tokens are forward-only; restart from the first page.
    setPageToken('');
    setPageNumber(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function applyHistory(entry: SearchHistoryEntry) {
    const next: SearchForm = {
      ...EMPTY_FORM,
      niche: entry.filters.niche || '',
      category: entry.filters.category || '',
      business_name: entry.filters.business_name || '',
      city: entry.filters.city || '',
      country: entry.filters.country || '',
      website_filter: (entry.filters.website_filter as SearchForm['website_filter']) || 'any',
      website_quality: (entry.filters.website_quality as SearchForm['website_quality']) || 'any',
    };
    setForm(next);
    setPageToken('');
    setPageNumber(1);
    setSubmitted(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const addableItems = items.filter((item) => !item.existing_lead_id && !addedIds.has(item.place_id));
  const allAddableSelected = addableItems.length > 0 && addableItems.every((item) => selected.has(item.place_id));

  function toggleAll() {
    setSelected((current) => {
      if (allAddableSelected) return new Set();
      return new Set(addableItems.map((item) => item.place_id));
    });
  }

  const bulkAdd = useMutation({
    mutationFn: async (targets: DiscoveredBusiness[]) => {
      const added: string[] = [];
      const failures: string[] = [];
      for (const item of targets) {
        try {
          await apiFetch('/leads', {
            method: 'POST',
            body: {
              business_name: item.business_name,
              contact_name: null,
              email: item.email,
              phone: item.phone,
              website: item.website,
              country: item.country,
              city: item.city,
              industry: (TARGET_INDUSTRIES as readonly string[]).includes(item.industry) ? item.industry : 'Other',
              source: sourceLabelFor(item),
              place_id: item.place_id,
              priority: null,
              status: 'New',
              notes: item.address ? `Address: ${item.address}${item.map_url ? `\nMap: ${item.map_url}` : ''}` : '',
              next_followup_at: null,
              opt_out: false,
              assigned_owner: null,
            },
          });
          added.push(item.place_id);
        } catch (error) {
          failures.push(`${item.business_name}: ${errorMessage(error)}`);
        }
      }
      return { added, failures };
    },
    onSuccess: ({ added, failures }) => {
      setAddedIds((current) => new Set([...current, ...added]));
      setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['lead-search-history'] });
      if (added.length > 0) toast.success(`${added.length} business${added.length === 1 ? '' : 'es'} added to your CRM.`);
      if (failures.length > 0) toast.error(`${failures.length} could not be added: ${failures[0]}`);
    },
  });

  function addSelected() {
    const targets = items.filter((item) => selected.has(item.place_id) && !item.existing_lead_id && !addedIds.has(item.place_id));
    if (targets.length === 0) return;
    bulkAdd.mutate(targets);
    void queryClient.invalidateQueries({ queryKey: searchKey });
  }

  function addOne(item: DiscoveredBusiness) {
    bulkAdd.mutate([item], {
      onSuccess: () => {
        // Refresh results so existing_lead_id updates come from the server.
        void queryClient.invalidateQueries({ queryKey: ['lead-search'] });
      },
    });
  }

  function exportCsv() {
    if (items.length === 0) return;
    const headers = ['Business Name', 'Category', 'Industry', 'Address', 'City', 'Country', 'Phone', 'Email', 'Website', 'Website Status', 'Map URL', 'Rating', 'Rating Count', 'Existing Lead', 'Audit Score'];
    const rows = items.map((item) => [
      item.business_name,
      item.category ?? '',
      item.industry,
      item.address ?? '',
      item.city ?? '',
      item.country ?? '',
      item.phone ?? '',
      item.email ?? '',
      item.website ?? '',
      item.website_listing === 'listed' ? 'Website listed' : 'No website listed',
      item.map_url ?? '',
      item.rating ?? '',
      item.rating_count ?? '',
      item.existing_lead_id ? 'Yes' : 'No',
      item.existing_audit_score ?? '',
    ]);
    // Guard against spreadsheet formula injection in exported values.
    const safeRows = rows.map((row) => row.map((cell) => (typeof cell === 'string' && /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell)));
    const safeHeaders = headers.map((header) => (header === 'Phone' ? 'Phone (text)' : header));
    const csv = toCsv(safeHeaders, safeRows);
    downloadTextFile(`discovered-leads-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    toast.success('Search results exported to CSV.');
  }

  const hasSearched = submitted !== null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Lead discovery"
        title="Find Leads"
        description="Discover local businesses, filter by website presence, and add qualified prospects to your CRM. Uses Google Places when configured, or the free OpenStreetMap source with no API key."
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-5">
          {/* Search form */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Search className="h-3.5 w-3.5" /></span>
                Search businesses
              </CardTitle>
              <CardDescription>Combine a niche or category with a location. Results are filtered to your city, country and website criteria.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={runSearch} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Niche / keywords" htmlFor="niche" hint="What type of business are you looking for?">
                    <Input id="niche" list="niche-suggestions" placeholder="e.g. Dental clinics" value={form.niche} onChange={(event) => update('niche', event.target.value)} maxLength={100} />
                    <datalist id="niche-suggestions">
                      {NICHE_SUGGESTIONS.map((value) => <option key={value} value={value} />)}
                    </datalist>
                  </Field>
                  <Field label="Business category" htmlFor="category" hint="Optional category label (e.g. Dentist).">
                    <Input id="category" placeholder="e.g. Dentist" value={form.category} onChange={(event) => update('category', event.target.value)} maxLength={100} />
                  </Field>
                  <Field label="Business name" htmlFor="business_name" hint="Optional — search for a specific business by name.">
                    <Input id="business_name" placeholder="e.g. Bright Smile Dental" value={form.business_name} onChange={(event) => update('business_name', event.target.value)} maxLength={120} />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="City" htmlFor="city">
                      <Input id="city" placeholder="e.g. Austin" value={form.city} onChange={(event) => update('city', event.target.value)} maxLength={100} />
                    </Field>
                    <Field label="Country" htmlFor="country">
                      <Input id="country" list="country-suggestions" placeholder="e.g. United States" value={form.country} onChange={(event) => update('country', event.target.value)} maxLength={100} />
                      <datalist id="country-suggestions">
                        {COUNTRY_SUGGESTIONS.map((value) => <option key={value} value={value} />)}
                      </datalist>
                    </Field>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Website status" htmlFor="website_filter" hint="“No website listed” only means the source listing has no website link.">
                    <Select id="website_filter" value={form.website_filter} onChange={(event) => update('website_filter', event.target.value as SearchForm['website_filter'])}>
                      <option value="any">Any website status</option>
                      <option value="has_website">Website listed</option>
                      <option value="no_website_listed">No website listed</option>
                    </Select>
                  </Field>
                  <Field label="Website quality (from your audits)" htmlFor="website_quality" hint="Filter by audit scores already stored in your CRM.">
                    <Select id="website_quality" value={form.website_quality} onChange={(event) => update('website_quality', event.target.value as SearchForm['website_quality'])}>
                      <option value="any">Any quality</option>
                      <option value="needs_audit">Needs an audit (no score yet)</option>
                      <option value="weak">Weak (score under 55)</option>
                      <option value="fair">Fair (55–74)</option>
                      <option value="strong">Strong (75+)</option>
                    </Select>
                  </Field>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-100 bg-indigo-50/50 px-4 py-3">
                  <p className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                    Free OpenStreetMap search returns up to 300 results (Google Places up to 60) across pages of 20. Duplicate businesses already in your CRM are flagged automatically.
                  </p>
                  <Button type="submit" variant="gradient" loading={searchQuery.isFetching && hasSearched} className="shrink-0">
                    <Search /> Search businesses
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Results */}
          {hasSearched ? (
            <Card>
              <CardHeader className="flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle>Search results</CardTitle>
                  <CardDescription>
                    {searchQuery.data
                      ? `${searchQuery.data.returned} result${searchQuery.data.returned === 1 ? '' : 's'} returned${searchQuery.data.next_page_token ? ' — more available' : ''} · Page ${pageNumber} · ${searchQuery.data.source === 'openstreetmap' ? 'OpenStreetMap (free)' : 'Google Places'}`
                      : 'Running your search…'}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selected.size > 0 ? (
                    <Button size="sm" onClick={addSelected} loading={bulkAdd.isPending}>
                      <UserPlus /> Add selected ({selected.size})
                    </Button>
                  ) : addableItems.length > 0 ? (
                    <Button size="sm" variant="outline" onClick={toggleAll}>
                      <Check /> {allAddableSelected ? 'Clear selection' : 'Select all new'}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="outline" onClick={exportCsv} disabled={items.length === 0}>
                    <Download /> Export CSV
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="px-0 pb-0 sm:px-0">
                {searchQuery.isLoading ? (
                  <div className="space-y-3 px-5 pb-5 sm:px-6">
                    {[0, 1, 2, 3, 4].map((index) => <Skeleton key={index} className="h-20 w-full" />)}
                  </div>
                ) : searchQuery.isError ? (
                  <div className="px-5 pb-5 sm:px-6">
                    {tokenExpired ? (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center">
                        <p className="text-sm font-medium text-amber-900">The search page expired before this page was loaded.</p>
                        <p className="mt-1 text-xs text-amber-700">Page tokens are short-lived. Restart from the first page to keep browsing.</p>
                        <Button variant="outline" size="sm" className="mt-3" onClick={previousPage}>Back to page 1</Button>
                      </div>
                    ) : (
                      <ErrorState message={errorMessage(searchQuery.error)} onRetry={() => void searchQuery.refetch()} />
                    )}
                  </div>
                ) : items.length === 0 ? (
                  <EmptyState
                    icon={Radar}
                    title="No businesses matched"
                    description={searchQuery.data?.notice || 'Try a broader niche, remove a filter, or search a nearby city.'}
                    className="pb-12"
                  />
                ) : (
                  <>
                    {searchQuery.data?.notice ? (
                      <div className="mx-5 mb-4 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 sm:mx-6">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>{searchQuery.data.notice}</span>
                      </div>
                    ) : null}
                    <ul className="divide-y divide-slate-100 border-t border-slate-100">
                      {items.map((item) => {
                        const isExisting = Boolean(item.existing_lead_id) || addedIds.has(item.place_id);
                        const isAdded = addedIds.has(item.place_id);
                        const checked = selected.has(item.place_id);
                        return (
                          <li key={item.place_id} className={`flex gap-3 px-5 py-4 transition sm:gap-4 sm:px-6 ${checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50/70'}`}>
                            <div className="pt-1">
                              <Checkbox
                                checked={checked}
                                disabled={isExisting}
                                onCheckedChange={() => toggle(item.place_id)}
                                aria-label={`Select ${item.business_name}`}
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="text-[15px] font-semibold tracking-tight text-slate-900">{item.business_name}</h3>
                                    {isAdded ? (
                                      <Badge tone="emerald"><CheckCircle2 className="h-3 w-3" /> Added to CRM</Badge>
                                    ) : item.existing_lead_id ? (
                                      <Badge tone="blue"><Building2 className="h-3 w-3" /> Already in CRM</Badge>
                                    ) : null}
                                    {item.website_listing === 'not_listed' ? (
                                      <Badge tone="amber">No website listed</Badge>
                                    ) : (
                                      <Badge tone="emerald"><Globe2 className="h-3 w-3" /> Website listed</Badge>
                                    )}
                                  </div>
                                  <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500">
                                    {item.category ? <span className="font-medium text-slate-600">{item.category}</span> : null}
                                    {item.address ? (
                                      <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5 text-slate-400" />{item.address}</span>
                                    ) : null}
                                    {item.phone ? (
                                      <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5 text-slate-400" />{item.phone}</span>
                                    ) : null}
                                    {item.rating !== null ? (
                                      <span className="inline-flex items-center gap-1"><Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />{item.rating.toFixed(1)}{item.rating_count ? ` (${item.rating_count})` : ''}</span>
                                    ) : null}
                                  </div>
                                  <div className="mt-2 flex flex-wrap items-center gap-2">
                                    {item.website ? (
                                      <a href={item.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex max-w-full items-center gap-1 truncate rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-indigo-600 transition hover:border-indigo-200 hover:bg-indigo-50">
                                        <Globe2 className="h-3 w-3 shrink-0" /><span className="truncate">{item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span><ExternalLink className="h-3 w-3 shrink-0" />
                                      </a>
                                    ) : null}
                                    {item.email ? (
                                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600">{item.email}</span>
                                    ) : null}
                                    {item.map_url ? (
                                      <a href={item.map_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-700">
                                        {mapLinkLabel(item.map_url)} <ExternalLink className="h-3 w-3" />
                                      </a>
                                    ) : null}
                                    {item.existing_audit_score !== null ? (
                                      <span className="text-xs text-slate-500">Audit score <span className={`font-semibold ${scoreColorClass(item.existing_audit_score)}`}>{item.existing_audit_score}/100</span></span>
                                    ) : null}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  {item.existing_lead_id ? (
                                    <Button variant="outline" size="sm" onClick={() => { window.location.href = `/leads?lead=${encodeURIComponent(item.existing_lead_id as string)}`; }}>
                                      Open lead <ArrowRight />
                                    </Button>
                                  ) : item.website && !isAdded ? (
                                    <>
                                      <Button variant="outline" size="sm" onClick={() => addOne(item)} loading={bulkAdd.isPending && selected.size === 0}>
                                        <Plus /> Add to CRM
                                      </Button>
                                      <Button variant="subtle" size="sm" onClick={() => { window.location.href = `/audits?url=${encodeURIComponent(item.website as string)}`; }}>
                                        Audit site
                                      </Button>
                                    </>
                                  ) : !isAdded ? (
                                    <Button variant="outline" size="sm" onClick={() => addOne(item)} loading={bulkAdd.isPending && selected.size === 0}>
                                      <Plus /> Add to CRM
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-100 px-5 py-4 text-sm text-slate-500 sm:flex-row sm:px-6">
                      <span>
                        {searchQuery.data?.duplicates_in_page ? `${searchQuery.data.duplicates_in_page} duplicate listing(s) hidden. ` : ''}
                        Showing page {pageNumber}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" disabled={pageNumber <= 1} onClick={previousPage}>Back to page 1</Button>
                        <Button variant="outline" size="sm" disabled={!searchQuery.data?.next_page_token} onClick={nextPage}>
                          Next page <ArrowRight />
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <EmptyState
                icon={Radar}
                title="Start discovering prospects"
                description="Describe the businesses you want to reach — for example “Dental clinics” in “Austin”, “United States”. Results include website presence, contact details and CRM duplicate checks."
                className="py-16"
              />
            </Card>
          )}
        </div>

        {/* History sidebar */}
        <div className="space-y-5">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-[15px]"><History className="h-4 w-4 text-slate-400" /> Recent searches</CardTitle>
              </div>
              {(historyQuery.data?.items.length ?? 0) > 0 ? (
                <Button variant="ghost" size="icon-sm" aria-label="Clear search history" onClick={() => clearHistory.mutate()} loading={clearHistory.isPending}>
                  <Trash2 />
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="px-3 pb-3 sm:px-3 sm:pb-3">
              {historyQuery.isLoading ? (
                <div className="space-y-2 px-2">
                  {[0, 1, 2].map((index) => <Skeleton key={index} className="h-14 w-full" />)}
                </div>
              ) : (historyQuery.data?.items.length ?? 0) === 0 ? (
                <p className="px-3 pb-3 text-xs leading-relaxed text-slate-500">Your first-page searches are saved here so you can re-run them in one click.</p>
              ) : (
                <ul className="space-y-0.5">
                  {historyQuery.data?.items.map((entry) => (
                    <li key={entry.id}>
                      <button type="button" onClick={() => applyHistory(entry)} className="w-full rounded-xl px-3 py-2.5 text-left transition hover:bg-slate-50">
                        <div className="truncate text-[13px] font-medium text-slate-800">
                          {[entry.filters.niche || entry.filters.category || entry.filters.business_name || 'Any business', entry.filters.city, entry.filters.country].filter(Boolean).join(' · ')}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{formatRelative(entry.searched_at)}</span>
                          <span>·</span>
                          <span>{entry.result_count} result{entry.result_count === 1 ? '' : 's'}</span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card className="border-amber-200/70 bg-amber-50/50 p-5 shadow-none">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-900"><Info className="h-4 w-4" /> About website status</div>
            <p className="mt-2 text-xs leading-relaxed text-amber-800/90">
              Lead sources only tell us whether a website link is present on a business listing. <strong>“No website listed”</strong> is not proof the business has no website — it simply means none appears in the source listing (Google Maps or OpenStreetMap). Always verify before making claims.
            </p>
          </Card>

          <Card className="p-5">
            <div className="text-sm font-semibold text-slate-900">Discovery tips</div>
            <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-slate-500">
              <li>• Pair a specific niche with one city for the most relevant results.</li>
              <li>• Search “no website listed” to find digital-presence opportunities.</li>
              <li>• Add an audit score filter to focus on weak or unaudited sites.</li>
              <li>• Existing CRM leads are matched by place ID, website, phone and name.</li>
            </ul>
            <div className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-400">Last search {submitted ? formatDate(new Date().toISOString()) : '—'}</div>
          </Card>
        </div>
      </div>
    </div>
  );
}
