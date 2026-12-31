import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Eye, Plus, Search, Pencil, Trash2, ChevronLeft, ChevronRight, Download } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import DataTable from "@/components/DataTable";
import CrudForm from "@/components/CrudForm";
import { useToast } from "@/components/ui/use-toast";

export default function CrudPage({
  entityName, title, description, columns, formFields, searchKeys,
  defaultValues, readOnly, statusActions, filters, customForm, formMaxWidth,
  onCreate, onView, refreshKey, editFields, canModify = true,
  tabs, tab, onTabChange, quickFilter, loadPage = null, beforeSave = (values) => values,
}) {
  const { toast } = useToast();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterValues, setFilterValues] = useState(/** @type {Record<string, string>} */ ({}));
  const [quickOn, setQuickOn] = useState(false);
  const [selectedPage, setPage] = useState(1);
  const pageSize = 10;
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [lookups, setLookups] = useState({});

  const [result, setResult] = useState({ total: 0, count: 0 });
  const sequence = React.useRef(0);
  const options = { tab, search, status: filterValues.status, pending: quickOn };

  const load = async () => {
    const current = ++sequence.current;
    setLoading(true);
    try {
      if (loadPage) {
        const response = await loadPage({ ...options, page: selectedPage, size: pageSize });
        if (current !== sequence.current) return;
        setResult(response);
        setItems(response.items);
        setPage(Math.min(selectedPage, Math.max(1, Math.ceil(response.total / pageSize))));
      } else {
        setItems(await base44.entities[entityName].list("-updated_date", 500));
      }
      const lk = {};
      for (const f of formFields || []) {
        if (f.optionsEntity && !lk[f.optionsEntity]) {
          try {
            const rows = await base44.entities[f.optionsEntity].list("-updated_date", 500);
            lk[f.optionsEntity] = rows.reduce((m, r) => {
              m[r.id] = f.optionsLabelFn ? f.optionsLabelFn(r) : r[f.optionsLabel] || r.id;
              return m;
            }, {});
          } catch (e) { /* ignore */ }
        }
      }
      setLookups(lk);
    } catch (e) {
      if (current !== sequence.current) return;
      if (loadPage) {
        setItems([]);
        setResult({ total: 0, count: 0 });
      }
      toast({ title: "Failed to load", description: e.message, variant: "destructive" });
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!loadPage) { load(); return; }
    setLoading(true);
    const timer = setTimeout(load, search ? 200 : 0);
    return () => { clearTimeout(timer); sequence.current++; };
  }, [refreshKey, loadPage, tab, loadPage && selectedPage, loadPage && search,
    loadPage && filterValues, loadPage && quickOn]);

  // Both are optional: `tabs` split the list, `quickFilter` narrows one of them.
  const activeTab = tabs?.find((t) => t.value === tab);
  const inTab = activeTab && !loadPage ? items.filter(activeTab.match) : items;
  const showQuick = !!quickFilter && quickFilter.tab === tab;
  const quickMatches = showQuick && !loadPage ? inTab.filter(quickFilter.match) : [];
  const visible = !loadPage && showQuick && quickOn ? quickMatches : inTab;

  const filtered = useMemo(() => {
    if (loadPage) return visible;
    let result = visible;
    if (search) {
      const q = search.toLowerCase();
      const keys = searchKeys || columns.map((c) => c.key);
      result = result.filter((it) => keys.some((k) => String(it[k] ?? "").toLowerCase().includes(q)));
    }
    if (filters) {
      for (const f of filters) {
        const v = filterValues[f.key];
        if (v) result = result.filter((it) => String(it[f.key]) === String(v));
      }
    }
    return result;
  }, [visible, search, filterValues, searchKeys, columns, filters, loadPage]);

  const total = loadPage ? result.total : filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(selectedPage, totalPages); // the list may have become shorter
  const paged = loadPage ? filtered : filtered.slice((page - 1) * pageSize, page * pageSize);

  const handleSubmit = async (values) => {
    setSaving(true);
    try {
      if (editing) {
        await base44.entities[entityName].update(editing.id, beforeSave(values));
        toast({ title: `${title} updated` });
      } else {
        const record = beforeSave({ ...defaultValues, ...values });
        if (onCreate) await onCreate(record);
        else await base44.entities[entityName].create(record);
        toast({ title: `${title} created` });
      }
      setModalOpen(false); setEditing(null); load();
    } catch (e) {
      toast({ title: "Save failed", description: e.message, variant: "destructive" });
    } finally { setSaving(false); }
  };

  const handleDelete = async () => {
    try {
      await base44.entities[entityName].delete(deleteTarget.id);
      toast({ title: `${title} deleted` });
      setDeleteTarget(null); load();
    } catch (e) {
      toast({ title: "Delete failed", description: e.message, variant: "destructive" });
    }
  };

  const transition = async (row, action) => {
    try {
      await base44.entities[entityName].update(row.id, { status: action.to });
      toast({ title: `${title} ${action.label.toLowerCase()}` });
      load();
    } catch (e) {
      toast({ title: "Action failed", description: e.message, variant: "destructive" });
    }
  };

  const exportCsv = async () => {
    const records = loadPage ? [] : filtered;
    if (loadPage) {
      try {
        for (let p = 1; ; p++) {
          const response = await loadPage({ ...options, page: p, size: 100 });
          records.push(...response.items);
          if (!response.items.length || records.length >= response.total) break;
        }
      } catch (error) {
        toast({ title: "Export failed", description: error.message, variant: "destructive" });
        return;
      }
    }
    const headers = columns.map((c) => c.label);
    const lines = [headers.join(",")];
    records.forEach((r) => {
      lines.push(columns.map(({ key: k, value }) => `"${String((value ? value(r) : r[k]) ?? "").replace(/"/g, '""')}"`).join(","));
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${title.replace(/\s+/g, "_")}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const rowActions = (row) => (
    <div className="flex justify-end items-center gap-1">
      {onView && (
        <button onClick={() => onView(row)} aria-label="View details" className="p-1.5 rounded hover:bg-muted">
          <Eye className="h-4 w-4 text-muted-foreground" />
        </button>
      )}
      {(statusActions || []).filter((a) => !a.match || a.match === row.status).map((a) => (
        <button
          key={a.to}
          onClick={() => transition(row, a)}
          className={`px-2 py-1 rounded text-xs font-medium border ${
            a.variant === "destructive"
              ? "border-rose-200 text-rose-600 hover:bg-rose-50"
              : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"
          }`}
        >
          {a.label}
        </button>
      ))}
      {!readOnly && canModify && (
        <>
          <button onClick={() => { setEditing(row); setModalOpen(true); }} className="p-1.5 rounded hover:bg-muted">
            <Pencil className="h-4 w-4 text-muted-foreground" />
          </button>
          <button onClick={() => setDeleteTarget(row)} className="p-1.5 rounded hover:bg-muted">
            <Trash2 className="h-4 w-4 text-destructive" />
          </button>
        </>
      )}
    </div>
  );

  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={exportCsv}><Download className="h-4 w-4 mr-1" /> Export</Button>
            {!readOnly && (
              <Button onClick={() => { setEditing(null); setModalOpen(true); }}>
                <Plus className="h-4 w-4 mr-1" /> Add {title}
              </Button>
            )}
          </div>
        }
      />
      {tabs && (
        <Tabs value={tab} onValueChange={(v) => { onTabChange(v); setPage(1); }} className="mb-4">
          <TabsList>
            {tabs.map((t) => <TabsTrigger key={t.value} value={t.value}>{t.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      )}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search..." className="pl-9" />
        </div>
        {filters && filters.map((f) => (
          <Select key={f.key} value={filterValues[f.key] || ""} onValueChange={(v) => { setPage(1); setFilterValues((s) => ({ ...s, [f.key]: v })); }}>
            <SelectTrigger className="w-[160px]"><SelectValue placeholder={f.label} /></SelectTrigger>
            <SelectContent>
              {(f.options || []).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
        ))}
        {showQuick && (
          <Button type="button" variant={quickOn ? "default" : "outline"} aria-pressed={quickOn}
            onClick={() => { setQuickOn(!quickOn); setPage(1); }}>
            {quickFilter.label} ({loadPage ? result.count : quickMatches.length})
          </Button>
        )}
      </div>
      <DataTable columns={columns} data={paged} loading={loading} lookups={lookups} rowActions={rowActions} />
      {total > pageSize && (
        <div className="flex items-center justify-between mt-4">
          <p className="text-sm text-muted-foreground">
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
          </p>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
            <Button variant="outline" size="sm" disabled={page === totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      )}
      <Dialog open={modalOpen} onOpenChange={(o) => { setModalOpen(o); if (!o) setEditing(null); }}>
        <DialogContent className={`${formMaxWidth || "max-w-2xl"} max-h-[85vh] overflow-y-auto`}>
          <DialogHeader><DialogTitle>{editing ? `Edit ${title}` : `Add ${title}`}</DialogTitle></DialogHeader>
          {customForm ? (
            React.createElement(customForm, {
              initial: editing,
              onSubmit: handleSubmit,
              onCancel: () => { setModalOpen(false); setEditing(null); },
              saving,
              lookups,
            })
          ) : (
            <CrudForm fields={(editing && editFields) || formFields} initial={editing} onSubmit={handleSubmit} onCancel={() => { setModalOpen(false); setEditing(null); }} saving={saving} />
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {title}?</AlertDialogTitle>
            <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}