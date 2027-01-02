import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import Papa from 'papaparse';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Building2,
  Download,
  Filter,
  Globe2,
  KanbanSquare,
  Mail,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Table2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch, downloadFromApi, errorMessage } from '@/lib/api';
import { buildQuery, cn, formatDate, formatDateTime, scoreColorClass } from '@/lib/utils';
import { CATEGORY_LABELS, LEAD_STATUSES, OPPORTUNITY_CATEGORIES, PRIORITIES, TARGET_INDUSTRIES } from '../../shared/constants';
import type { Lead, LeadListResult } from '../../shared/types';
import { LEAD_IMPORT_ALIASES, normalizeHeader, parseCsvBoolean, parseCsvDate } from '../../shared/csv';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, EmptyState, ErrorState, Field, Input, PageHeader, Pagination, Select, Skeleton } from '@/components/ui/primitives';
import { Checkbox, ConfirmDialog, Dialog, DialogContent, DialogFooter, Tabs, TabsList, TabsTrigger } from '@/components/ui/overlays';
import { CATEGORY_TONES, LEAD_STATUS_TONES, PRIORITY_TONES } from '@/lib/domain';
import { LeadFormModal } from '@/components/leads/LeadFormModal';
import { LeadDetailDrawer } from '@/components/leads/LeadDetailDrawer';

const PAGE_SIZE = 25;

const COLUMNS: { status: (typeof LEAD_STATUSES)[number]; accent: string }[] = [
  { status: 'New', accent: 'bg-slate-400' },
  { status: 'Qualified', accent: 'bg-indigo-500' },
  { status: 'Contacted', accent: 'bg-sky-500' },
  { status: 'Replied', accent: 'bg-blue-500' },
  { status: 'Interested', accent: 'bg-teal-500' },
  { status: 'Meeting Scheduled', accent: 'bg-violet-500' },
  { status: 'Proposal Sent', accent: 'bg-amber-500' },
  { status: 'Won', accent: 'bg-emerald-500' },
  { status: 'Lost', accent: 'bg-rose-400' },
];

type ImportRow = Record<string, unknown>;

function parseImportCsv(text: string): { rows: ImportRow[]; errors: string[] } {
  const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: 'greedy', transformHeader: (header) => header.trim() });
  const errors: string[] = [];
  if (parsed.errors.length > 0) errors.push(`${parsed.errors.length} CSV syntax issue(s) were found and skipped.`);
  const headerMap = new Map<string, string>();
  const rawHeaders = parsed.meta.fields || [];
  for (const raw of rawHeaders) {
    const normalized = normalizeHeader(raw);
    for (const [field, aliases] of Object.entries(LEAD_IMPORT_ALIASES)) {
      if (field === headerMap.get(raw)) continue;
      if (aliases.some((alias) => normalizeHeader(alias) === normalized) || normalized === field) {
        if (!headerMap.has(raw)) headerMap.set(raw, field);
      }
    }
  }
  const rows: ImportRow[] = [];
  parsed.data.forEach((rawRow, index) => {
    const row: ImportRow = {};
    for (const [rawHeader, field] of headerMap) {
      const value = (rawRow[rawHeader] ?? '').trim();
      if (value === '') {
        if (['next_followup_at', 'priority', 'email', 'website', 'contact_name', 'assigned_owner', 'place_id'].includes(field)) row[field] = null;
        continue;
      }
      row[field] = value;
    }
    const businessName = typeof row.business_name === 'string' ? row.business_name.trim() : '';
    if (!businessName) {
      errors.push(`Row ${index + 2}: missing business name â€” skipped.`);
      return;
    }
    row.business_name = businessName;
    row.industry = typeof row.industry === 'string' && (TARGET_INDUSTRIES as readonly string[]).includes(row.industry) ? row.industry : 'Other';
    row.source = typeof row.source === 'string' && row.source ? row.source : 'CSV Import';
    const statusValue = typeof row.status === 'string' ? row.status : '';
    row.status = (LEAD_STATUSES as readonly string[]).includes(statusValue) ? statusValue : 'New';
    const priorityValue = typeof row.priority === 'string' ? row.priority : '';
    row.priority = (PRIORITIES as readonly string[]).includes(priorityValue) ? priorityValue : null;
    row.opt_out = typeof row.opt_out === 'string' ? parseCsvBoolean(row.opt_out) : false;
    if (typeof row.next_followup_at === 'string') row.next_followup_at = parseCsvDate(row.next_followup_at) || null;
    row.notes = typeof row.notes === 'string' ? row.notes.slice(0, 5000) : '';
    rows.push(row);
  });
  return { rows, errors };
}

export default function LeadsPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = React.useState<'table' | 'board'>('table');
  const [search, setSearch] = React.useState(searchParams.get('search') || '');
  const [debouncedSearch, setDebouncedSearch] = React.useState(searchParams.get('search') || '');
  const [status, setStatus] = React.useState(searchParams.get('status') || '');
  const [category, setCategory] = React.useState(searchParams.get('category') || '');
  const [priority, setPriority] = React.useState(searchParams.get('priority') || '');
  const [industry, setIndustry] = React.useState(searchParams.get('industry') || '');
  const [sortBy, setSortBy] = React.useState('created_at');
  const [sortDir, setSortDir] = React.useState<'asc' | 'desc'>('desc');
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = React.useState('');
  const [bulkOpen, setBulkOpen] = React.useState(false);
  const [showFilters, setShowFilters] = React.useState(false);

  const [formOpen, setFormOpen] = React.useState(searchParams.get('new') === '1');
  const [editingLead, setEditingLead] = React.useState<Lead | null>(null);
  const [detailLeadId, setDetailLeadId] = React.useState<string | null>(searchParams.get('lead'));

  const [importOpen, setImportOpen] = React.useState(false);
  const [importText, setImportText] = React.useState('');
  const [importPreview, setImportPreview] = React.useState<{ rows: ImportRow[]; errors: string[] } | null>(null);
  const [importResult, setImportResult] = React.useState<{ imported: number; skipped: number; skipped_rows: { row: number; business_name: string; reason: string }[] } | null>(null);

  const [boardItems, setBoardItems] = React.useState<Lead[] | null>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  React.useEffect(() => {
    const leadParam = searchParams.get('lead');
    if (leadParam) setDetailLeadId(leadParam);
    if (searchParams.get('new') === '1') setFormOpen(true);
  }, [searchParams]);

  const queryString = buildQuery({
    page: view === 'board' ? 1 : page,
    pageSize: view === 'board' ? 200 : PAGE_SIZE,
    search: debouncedSearch,
    status: status || undefined,
    category: category || undefined,
    priority: priority || undefined,
    industry: industry || undefined,
    sortBy,
    sortDir,
  });

  const leadsQuery = useQuery({
    queryKey: ['leads', queryString],
    queryFn: () => apiFetch<LeadListResult>(`/leads${queryString}`),
  });

  // Board needs leads across all statuses, so fetch without the status filter.
  const boardQuery = useQuery({
    queryKey: ['leads', 'board', debouncedSearch, category, priority, industry],
    queryFn: () => apiFetch<LeadListResult>(`/leads${buildQuery({ page: 1, pageSize: 200, search: debouncedSearch, status: view === 'board' && status ? status : undefined, category: category || undefined, priority: priority || undefined, industry: industry || undefined, sortBy: 'updated_at', sortDir: 'desc' })}`),
    enabled: view === 'board',
  });

  React.useEffect(() => {
    setBoardItems(null);
  }, [debouncedSearch, category, priority, industry, status, view]);

  const data = leadsQuery.data;
  const statusCounts = data?.statusCounts ?? {};
  const totalWithoutStatus = Object.values(statusCounts).reduce((sum, count) => sum + count, 0);
  const anyFilter = Boolean(debouncedSearch || status || category || priority || industry);

  function updateParams(patch: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  }

  // Campaigns links here with ?industry=...; apply it whenever the query string supplies one.
  const industryParam = searchParams.get('industry') || '';
  React.useEffect(() => {
    if (industryParam) {
      setIndustry(industryParam);
      setPage(1);
    }
  }, [industryParam]);

  function clearFilters() {
    setSearch('');
    setStatus('');
    setCategory('');
    setPriority('');
    setIndustry('');
    setPage(1);
    updateParams({ search: null, status: null, category: null, priority: null, industry: null, new: null });
  }

  function closeDetail() {
    setDetailLeadId(null);
    updateParams({ lead: null });
  }

  function openDetail(id: string) {
    setDetailLeadId(id);
    updateParams({ lead: id });
  }

  function openCreate() {
    setEditingLead(null);
    setFormOpen(true);
  }

  function openEdit(lead: Lead) {
    setEditingLead(lead);
    setFormOpen(true);
  }

  function closeForm(open: boolean) {
    setFormOpen(open);
    if (!open) {
      setEditingLead(null);
      updateParams({ new: null });
    }
  }

  function toggleSelect(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const pageItems = data?.items ?? [];
  const allSelected = pageItems.length > 0 && pageItems.every((lead) => selected.has(lead.lead_id));

  function toggleSelectAll() {
    setSelected((current) => {
      if (allSelected) {
        const next = new Set(current);
        for (const lead of pageItems) next.delete(lead.lead_id);
        return next;
      }
      return new Set([...current, ...pageItems.map((lead) => lead.lead_id)]);
    });
  }

  const bulkMutation = useMutation({
    mutationFn: (payload: { ids: string[]; status: string }) => apiFetch<{ updated: number }>('/leads/bulk', { method: 'POST', body: payload }),
    onSuccess: ({ updated }) => {
      toast.success(`${updated} lead${updated === 1 ? '' : 's'} moved to ${bulkStatus}.`);
      setSelected(new Set());
      setBulkStatus('');
      setBulkOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['followups'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const boardMove = useMutation({
    mutationFn: ({ leadId, nextStatus }: { leadId: string; nextStatus: string }) => apiFetch<{ lead: Lead }>(`/leads/${encodeURIComponent(leadId)}`, { method: 'PATCH', body: { status: nextStatus } }),
    onSuccess: ({ lead }) => {
      toast.success(`${lead.business_name} moved to ${lead.status}.`);
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['followups'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const importMutation = useMutation({
    mutationFn: (rows: ImportRow[]) => apiFetch<{ imported: number; skipped: number; skipped_rows: { row: number; business_name: string; reason: string }[] }>('/leads/import', { method: 'POST', body: { rows, source: 'CSV Import' } }),
    onSuccess: (result) => {
      setImportResult(result);
      setImportPreview(null);
      setImportText('');
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      if (result.imported > 0) toast.success(`Imported ${result.imported} lead${result.imported === 1 ? '' : 's'}${result.skipped ? `, skipped ${result.skipped}` : ''}.`);
      else toast.warning('No rows were imported. Review the skipped rows below.');
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 6500 }),
  });

  function handleImportFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error('CSV file is too large. Imports are limited to 2 MB / 500 rows at a time.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setImportText(text);
      const parsed = parseImportCsv(text);
      setImportPreview(parsed);
      setImportResult(null);
    };
    reader.onerror = () => toast.error('Could not read the selected file.');
    reader.readAsText(file);
  }

  function previewPasted() {
    if (!importText.trim()) {
      toast.error('Paste CSV text or choose a .csv file first.');
      return;
    }
    const parsed = parseImportCsv(importText);
    setImportPreview(parsed);
    setImportResult(null);
  }

  function submitImport() {
    if (!importPreview || importPreview.rows.length === 0) return;
    if (importPreview.rows.length > 500) {
      toast.error('Imports are limited to 500 rows at a time. Split the file and try again.');
      return;
    }
    importMutation.mutate(importPreview.rows.slice(0, 500));
  }

  function exportCsv() {
    const params = buildQuery({ search: debouncedSearch, status: status || undefined, category: category || undefined, priority: priority || undefined, industry: industry || undefined, sortBy, sortDir });
    downloadFromApi(`/leads/export${params}`, `leads-export-${new Date().toISOString().slice(0, 10)}.csv`)
      .then(() => toast.success('Leads exported to CSV.'))
      .catch((error) => toast.error(errorMessage(error)));
  }

  function editFromDrawer(lead: Lead) {
    setEditingLead(lead);
    setFormOpen(true);
  }

  function sortHeader(field: string, label: string) {
    const active = sortBy === field;
    function toggle() {
      if (active) setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
      else {
        setSortBy(field);
        setSortDir(field === 'business_name' ? 'asc' : 'desc');
      }
      setPage(1);
    }
    return (
      <button type="button" onClick={toggle} className="inline-flex items-center gap-1 hover:text-slate-800">
        {label}
        {active ? (sortDir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ArrowUpDown className="h-3 w-3 opacity-40" />}
      </button>
    );
  }

  const activeBoard = boardQuery.data?.items ?? [];
  const boardLeads = activeBoard;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Pipeline"
        title="Lead CRM"
        description="Every prospect, qualification, audit, conversation and follow-up in one place."
        actions={
          <>
            <Button variant="outline" onClick={() => { setImportOpen(true); setImportResult(null); setImportPreview(null); }}>
              <Upload /> Import CSV
            </Button>
            <Button variant="outline" onClick={exportCsv}>
              <Download /> Export CSV
            </Button>
            <Button variant="gradient" onClick={openCreate}>
              <Plus /> Add lead
            </Button>
          </>
        }
      />

      {/* Status pills */}
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
        <button
          type="button"
          onClick={() => { setStatus(''); setPage(1); updateParams({ status: null }); }}
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition',
            !status ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
          )}
        >
          All leads <span className="rounded-full bg-white/70 px-1.5 text-[11px] font-semibold">{totalWithoutStatus || data?.total || 0}</span>
        </button>
        {LEAD_STATUSES.map((entry) => (
          <button
            key={entry}
            type="button"
            onClick={() => { setStatus(entry); setPage(1); setView('table'); updateParams({ status: entry }); }}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition',
              status === entry ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
            )}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', status === entry ? 'bg-indigo-500' : 'bg-slate-300')} />
            {entry} <span className="rounded-full bg-slate-50 px-1.5 text-[11px] font-semibold text-slate-500">{statusCounts[entry] ?? 0}</span>
          </button>
        ))}
      </div>

      <Card>
        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search leadsâ€¦" className="pl-9" />
            </div>
            <Button variant={showFilters || category || priority || industry ? 'subtle' : 'outline'} size="sm" onClick={() => setShowFilters((value) => !value)} className="shrink-0">
              <Filter /> Filters {(category ? 1 : 0) + (priority ? 1 : 0) + (industry ? 1 : 0) > 0 ? `(${(category ? 1 : 0) + (priority ? 1 : 0) + (industry ? 1 : 0)})` : ''}
            </Button>
            {anyFilter ? (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="shrink-0"><X /> Clear</Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button type="button" onClick={() => setView('table')} className={cn('inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] font-medium transition', view === 'table' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700')}>
                <Table2 className="h-3.5 w-3.5" /> Table
              </button>
              <button type="button" onClick={() => setView('board')} className={cn('inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] font-medium transition', view === 'board' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700')}>
                <KanbanSquare className="h-3.5 w-3.5" /> Board
              </button>
            </div>
            <Button variant="outline" size="icon" aria-label="Refresh leads" onClick={() => void leadsQuery.refetch()}>
              <RefreshCw className={leadsQuery.isFetching ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>

        {showFilters ? (
          <div className="grid gap-3 border-b border-slate-100 bg-slate-50/60 p-4 sm:grid-cols-3 sm:p-5">
            <Field label="Opportunity category" htmlFor="filter-category">
              <Select id="filter-category" value={category} onChange={(event) => { setCategory(event.target.value); setPage(1); updateParams({ category: event.target.value || null }); }}>
                <option value="">All categories</option>
                {OPPORTUNITY_CATEGORIES.map((entry) => <option key={entry} value={entry}>{CATEGORY_LABELS[entry]}</option>)}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="filter-priority">
              <Select id="filter-priority" value={priority} onChange={(event) => { setPriority(event.target.value); setPage(1); updateParams({ priority: event.target.value || null }); }}>
                <option value="">All priorities</option>
                {PRIORITIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </Select>
            </Field>
            <Field label="Industry" htmlFor="filter-industry">
              <Select id="filter-industry" value={industry} onChange={(event) => { setIndustry(event.target.value); setPage(1); }}>
                <option value="">All industries</option>
                {TARGET_INDUSTRIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </Select>
            </Field>
          </div>
        ) : null}

        {/* Bulk bar */}
        {selected.size > 0 && view === 'table' ? (
          <div className="flex flex-wrap items-center gap-3 border-b border-indigo-100 bg-indigo-50/60 px-4 py-3 sm:px-5">
            <span className="text-[13px] font-medium text-indigo-900">{selected.size} selected</span>
            <Select value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value)} className="h-9 w-auto min-w-[170px]">
              <option value="">Change status toâ€¦</option>
              {LEAD_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
            </Select>
            <Button size="sm" disabled={!bulkStatus} onClick={() => setBulkOpen(true)}>Apply</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear selection</Button>
          </div>
        ) : null}

        {view === 'table' ? (
          <>
            {leadsQuery.isLoading ? (
              <div className="space-y-3 p-5">
                {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} className="h-12 w-full" />)}
              </div>
            ) : leadsQuery.isError ? (
              <ErrorState message={errorMessage(leadsQuery.error)} onRetry={() => void leadsQuery.refetch()} />
            ) : pageItems.length === 0 ? (
              <EmptyState
                icon={Building2}
                title={anyFilter ? 'No leads match these filters' : 'Your CRM is empty'}
                description={anyFilter ? 'Try clearing filters or searching for something else.' : 'Add a lead manually, import a CSV, or discover businesses in Find Leads.'}
                action={anyFilter ? <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button> : <Button variant="gradient" size="sm" onClick={openCreate}><Plus /> Add your first lead</Button>}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1040px] border-collapse">
                  <thead className="bg-slate-50/70">
                    <tr>
                      <th className="table-th w-10">
                        <Checkbox checked={allSelected} onCheckedChange={toggleSelectAll} aria-label="Select all leads on this page" />
                      </th>
                      <th className="table-th">{sortHeader('business_name', 'Business')}</th>
                      <th className="table-th">Contact</th>
                      <th className="table-th">{sortHeader('status', 'Status')}</th>
                      <th className="table-th">Opportunity</th>
                      <th className="table-th">{sortHeader('audit_score', 'Audit')}</th>
                      <th className="table-th">Priority</th>
                      <th className="table-th">{sortHeader('next_followup_at', 'Follow-up')}</th>
                      <th className="table-th">{sortHeader('created_at', 'Added')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pageItems.map((lead) => (
                      <tr key={lead.lead_id} className={cn('cursor-pointer transition hover:bg-indigo-50/30', selected.has(lead.lead_id) && 'bg-indigo-50/40')} onClick={() => openDetail(lead.lead_id)}>
                        <td className="table-td" onClick={(event) => event.stopPropagation()}>
                          <Checkbox checked={selected.has(lead.lead_id)} onCheckedChange={() => toggleSelect(lead.lead_id)} aria-label={`Select ${lead.business_name}`} />
                        </td>
                        <td className="table-td">
                          <div className="flex items-center gap-3">
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-50 to-blue-50 text-[12px] font-semibold text-indigo-600">
                              {lead.business_name.slice(0, 2).toUpperCase()}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate font-medium text-slate-900">{lead.business_name}</div>
                              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                                <span className="truncate">{lead.industry}</span>
                                {lead.city ? <><span>Â·</span><MapPin className="h-3 w-3 shrink-0" /><span className="truncate">{lead.city}</span></> : null}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="table-td">
                          <div className="max-w-[190px]">
                            {lead.contact_name ? <div className="truncate text-[13px] text-slate-700">{lead.contact_name}</div> : null}
                            {lead.email ? <div className="flex items-center gap-1 truncate text-xs text-slate-500"><Mail className="h-3 w-3 shrink-0" />{lead.email}</div> : !lead.contact_name ? <span className="text-xs text-slate-400">No contact</span> : null}
                          </div>
                        </td>
                        <td className="table-td"><Badge tone={LEAD_STATUS_TONES[lead.status]}>{lead.status}</Badge></td>
                        <td className="table-td">
                          {lead.opportunity_category ? (
                            <Badge tone={CATEGORY_TONES[lead.opportunity_category]}>{CATEGORY_LABELS[lead.opportunity_category]}</Badge>
                          ) : (
                            <span className="text-xs text-slate-400">{lead.website ? 'Not qualified' : 'No website listed'}</span>
                          )}
                        </td>
                        <td className="table-td">
                          {lead.audit_score !== null ? (
                            <span className={cn('font-semibold', scoreColorClass(lead.audit_score))}>{lead.audit_score}<span className="text-[11px] font-normal text-slate-400">/100</span></span>
                          ) : lead.website ? (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-400"><Globe2 className="h-3 w-3" />Not audited</span>
                          ) : (
                            <span className="text-xs text-amber-600">No website listed</span>
                          )}
                        </td>
                        <td className="table-td">{lead.priority ? <Badge tone={PRIORITY_TONES[lead.priority]}>{lead.priority}</Badge> : <span className="text-xs text-slate-400">â€”</span>}</td>
                        <td className="table-td">
                          {lead.next_followup_at ? (
                            <span className={cn('text-[13px]', new Date(lead.next_followup_at).getTime() < Date.now() ? 'font-medium text-rose-600' : 'text-slate-600')}>{formatDate(lead.next_followup_at, { year: undefined })}</span>
                          ) : (
                            <span className="text-xs text-slate-400">â€”</span>
                          )}
                        </td>
                        <td className="table-td whitespace-nowrap text-xs text-slate-500">{formatDate(lead.created_at, { year: undefined })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pagination page={data?.page ?? 1} totalPages={data?.totalPages ?? 1} total={data?.total} pageSize={data?.pageSize} onPageChange={setPage} />
          </>
        ) : (
          <div className="p-4 sm:p-5">
            {boardQuery.isLoading ? (
              <div className="flex gap-4 overflow-x-auto">
                {[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-72 w-72 shrink-0" />)}
              </div>
            ) : boardQuery.isError ? (
              <ErrorState message={errorMessage(boardQuery.error)} onRetry={() => void boardQuery.refetch()} />
            ) : activeBoard.length === 0 ? (
              <EmptyState icon={KanbanSquare} title="No leads to show on the board" description="Add or discover leads, then drag them between pipeline stages â€” or use the menu on each card." />
            ) : (
              <div className="flex gap-4 overflow-x-auto pb-3 scrollbar-thin">
                {COLUMNS.filter((column) => !status || column.status === status).map((column) => {
                  const columnLeads = boardLeads.filter((lead) => lead.status === column.status);
                  return (
                    <div key={column.status} className="flex w-[280px] shrink-0 flex-col rounded-2xl bg-slate-50/80 p-3">
                      <div className="mb-2.5 flex items-center justify-between px-1">
                        <div className="flex items-center gap-2">
                          <span className={cn('h-2 w-2 rounded-full', column.accent)} />
                          <span className="text-[13px] font-semibold text-slate-800">{column.status}</span>
                        </div>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-500 shadow-sm">{columnLeads.length}</span>
                      </div>
                      <div className="space-y-2.5">
                        {columnLeads.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">No leads in this stage</div>
                        ) : (
                          columnLeads.map((lead) => (
                            <div key={lead.lead_id} className="card p-3.5 shadow-none transition hover:shadow-card">
                              <button type="button" onClick={() => openDetail(lead.lead_id)} className="w-full text-left">
                                <div className="flex items-start justify-between gap-2">
                                  <span className="text-[13px] font-semibold leading-snug text-slate-900">{lead.business_name}</span>
                                  {lead.audit_score !== null ? <span className={cn('shrink-0 text-sm font-semibold', scoreColorClass(lead.audit_score))}>{lead.audit_score}</span> : null}
                                </div>
                                <div className="mt-1 text-xs text-slate-500">{[lead.industry, lead.city].filter(Boolean).join(' Â· ')}</div>
                                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                  {lead.opportunity_category ? <Badge tone={CATEGORY_TONES[lead.opportunity_category]} className="px-1.5 py-0 text-[10px]">{CATEGORY_LABELS[lead.opportunity_category]}</Badge> : null}
                                  {lead.priority ? <Badge tone={PRIORITY_TONES[lead.priority]} className="px-1.5 py-0 text-[10px]">{lead.priority}</Badge> : null}
                                </div>
                                {lead.next_followup_at ? <div className="mt-2 text-[11px] text-slate-500">Follow-up {formatDate(lead.next_followup_at, { year: undefined })}</div> : null}
                              </button>
                              <div className="mt-2.5 border-t border-slate-100 pt-2">
                                <Select
                                  aria-label={`Move ${lead.business_name} to another stage`}
                                  value={lead.status}
                                  disabled={boardMove.isPending}
                                  onChange={(event) => {
                                    const nextStatus = event.target.value;
                                    if (nextStatus !== lead.status) boardMove.mutate({ leadId: lead.lead_id, nextStatus });
                                  }}
                                  className="h-8 w-full rounded-lg text-xs"
                                >
                                  {LEAD_STATUSES.map((entry) => <option key={entry} value={entry}>Move to: {entry}</option>)}
                                </Select>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="mt-3 text-xs text-slate-400">Board shows up to 200 most recently updated leads matching your search and filters. Use the stage selector on a card to move it.</p>
          </div>
        )}
      </Card>

      <LeadFormModal open={formOpen} onOpenChange={closeForm} lead={editingLead} onSaved={(saved) => { if (!editingLead) openDetail(saved.lead_id); }} />

      <LeadDetailDrawer leadId={detailLeadId} onClose={closeDetail} onEdit={editFromDrawer} />

      <ConfirmDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        title={`Update ${selected.size} lead${selected.size === 1 ? '' : 's'}?`}
        description={`Selected leads will be moved to â€œ${bulkStatus}â€. Closed stages (Won / Lost) clear scheduled follow-ups.`}
        confirmLabel="Update statuses"
        loading={bulkMutation.isPending}
        onConfirm={() => { if (bulkStatus) bulkMutation.mutate({ ids: [...selected], status: bulkStatus }); }}
      />

      {/* Import dialog */}
      <Dialog open={importOpen} onOpenChange={(open) => { if (!importMutation.isPending) setImportOpen(open); }}>
        <DialogContent title="Import leads from CSV" description="Upload or paste a CSV with a header row. Duplicate leads are detected automatically and skipped." size="lg">
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs leading-relaxed text-slate-600">
              <span className="font-semibold text-slate-800">Recognised columns:</span> business_name (required), contact_name, email, phone, website, country, city, industry, status, priority, source, notes, assigned_owner, next_followup_at, opt_out. Common aliases like â€œCompanyâ€, â€œBusiness Emailâ€ or â€œWebsite URLâ€ also work.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-[13px] font-medium text-indigo-700 transition hover:bg-indigo-100">
                <Upload className="h-4 w-4" /> Choose CSV file
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={handleImportFile} />
              </label>
              <span className="text-xs text-slate-400">or paste CSV below</span>
            </div>
            <Field label="CSV content" htmlFor="import-csv">
              <textarea
                id="import-csv"
                value={importText}
                onChange={(event) => { setImportText(event.target.value); setImportPreview(null); setImportResult(null); }}
                rows={6}
                placeholder={'business_name,email,phone,website,city,country\nBright Smile Dental,hello@brightsmile.com,+1 555 010 2000,https://brightsmile.com,Austin,United States'}
                className="textarea-base font-mono text-xs"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={previewPasted}><RefreshCw /> Preview rows</Button>
              {importPreview ? (
                <span className="text-xs text-slate-500">{importPreview.rows.length} valid row{importPreview.rows.length === 1 ? '' : 's'} to import{importPreview.errors.length ? ` Â· ${importPreview.errors.length} issue(s)` : ''}</span>
              ) : null}
            </div>
            {importPreview && importPreview.errors.length > 0 ? (
              <ul className="max-h-28 space-y-1 overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                {importPreview.errors.slice(0, 12).map((issue, index) => <li key={index}>â€¢ {issue}</li>)}
              </ul>
            ) : null}
            {importPreview && importPreview.rows.length > 0 ? (
              <div className="max-h-48 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr><th className="px-3 py-2">Business</th><th className="px-3 py-2">Contact</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importPreview.rows.slice(0, 8).map((row, index) => (
                      <tr key={index}>
                        <td className="px-3 py-2 font-medium text-slate-800">{String(row.business_name ?? '')}</td>
                        <td className="px-3 py-2 text-slate-600">{String(row.contact_name ?? 'â€”')}</td>
                        <td className="px-3 py-2 text-slate-600">{String(row.email ?? 'â€”')}</td>
                        <td className="px-3 py-2 text-slate-600">{String(row.status ?? 'New')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {importPreview.rows.length > 8 ? <div className="border-t border-slate-100 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">â€¦and {importPreview.rows.length - 8} more row(s)</div> : null}
              </div>
            ) : null}
            {importResult ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
                <div className="font-semibold">Import finished: {importResult.imported} imported, {importResult.skipped} skipped.</div>
                {importResult.skipped_rows.length > 0 ? (
                  <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-xs text-emerald-800">
                    {importResult.skipped_rows.slice(0, 20).map((row, index) => <li key={index}>Row {row.row} â€” {row.business_name}: {row.reason}</li>)}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <DialogFooter className="mt-2">
              <Button variant="outline" onClick={() => setImportOpen(false)} disabled={importMutation.isPending}>Close</Button>
              <Button variant="gradient" onClick={submitImport} loading={importMutation.isPending} disabled={!importPreview || importPreview.rows.length === 0}>
                <UserPlus /> Import {importPreview?.rows.length ? `${Math.min(importPreview.rows.length, 500)} lead${importPreview.rows.length === 1 ? '' : 's'}` : 'leads'}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
