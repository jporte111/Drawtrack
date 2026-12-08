import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, FileText, ExternalLink, Sparkles, Download, AlertTriangle, GripVertical, CalendarClock } from "lucide-react";
import { readInvoiceDate } from "@/lib/invoiceDate";
import DocStatusButton from "./DocStatusButton";
import AddChargeDialog from "./AddChargeDialog";
import AddInvoiceDialog from "./AddInvoiceDialog";
import LedgerExportDialog from "./LedgerExportDialog";
import ProjectReleasesDialog from "./ProjectReleasesDialog";
import { categorizeExpense } from "@/lib/charges";
import { exportLedgerCsv } from "@/lib/ledgerExport";
import EditableAmount from "./EditableAmount";
import EditableCategory from "./EditableCategory";
import EditableVendorName from "./EditableVendorName";
import EditableText from "./EditableText";
import CategoryTotals from "./CategoryTotals";
import RetentionCell from "./RetentionCell";
import VendorRetentionTable from "./VendorRetentionTable";
import { DEFAULT_RETENTION_RATE, invoiceRetention, retentionPatch } from "@/lib/retention";
import { dedupeCategories, findOrCreateCategory, getAuthoritativeBudget, loadProjectCategories, totalsKey } from "@/lib/budgetCategories";
import { formatCurrency, formatDate } from "@/lib/format";
import { useToast } from "@/components/ui/use-toast";

// JLM and Jose are the same person — one payee, one label.
const RECIPIENTS = [
  { value: "vendor", label: "Vendor" },
  { value: "jlm", label: "JLM" },
  { value: "mike", label: "Mike" },
];

export default function InvoiceLedger({ drawId }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [addChargeOpen, setAddChargeOpen] = useState(false);
  const [addInvoiceOpen, setAddInvoiceOpen] = useState(false);
  const [addInvoiceDVId, setAddInvoiceDVId] = useState(null);
  const [categorizing, setCategorizing] = useState(false);
  const [catProgress, setCatProgress] = useState("");
  const [droppedFiles, setDroppedFiles] = useState([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [releasesOpen, setReleasesOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [dating, setDating] = useState(false);
  const [dateProgress, setDateProgress] = useState("");
  // Drag-to-reorder: the line being dragged, plus the order each group shows while it settles.
  const [drag, setDrag] = useState(null);
  const [dragTarget, setDragTarget] = useState(null);
  const [orderOverride, setOrderOverride] = useState({});

  const { data: drawCycle } = useQuery({
    queryKey: ["drawCycle", drawId],
    queryFn: () => base44.entities.DrawCycle.get(drawId),
  });
  const { data: drawVendors = [] } = useQuery({
    queryKey: ["drawVendors", drawId],
    queryFn: () => base44.entities.DrawVendor.filter({ draw_cycle_id: drawId }),
  });
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors"],
    queryFn: () => base44.entities.Vendor.list(),
  });
  const { data: allDocs = [] } = useQuery({
    queryKey: ["documents"],
    queryFn: () => base44.entities.Document.list(),
  });
  // One authoritative category list per project: its most recently modified budget.
  const { data: projectBudget = null } = useQuery({
    queryKey: ["projectBudget", drawCycle?.client_id],
    queryFn: () => getAuthoritativeBudget(drawCycle.client_id),
    enabled: !!drawCycle?.client_id,
  });
  const { data: budgetCategories = [] } = useQuery({
    queryKey: ["projectCategories", drawCycle?.client_id],
    queryFn: () => loadProjectCategories(drawCycle.client_id).then((r) => r.categories),
    enabled: !!drawCycle?.client_id,
  });
  const { data: clientVendors = [] } = useQuery({
    queryKey: ["clientVendors", drawCycle?.client_id],
    queryFn: () => base44.entities.ClientVendor.filter({ client_id: drawCycle.client_id }),
    enabled: !!drawCycle?.client_id,
  });
  const { data: client } = useQuery({
    queryKey: ["client", drawCycle?.client_id],
    queryFn: () => base44.entities.Client.get(drawCycle.client_id),
    enabled: !!drawCycle?.client_id,
  });

  // Duplicate category records sharing a name collapse into a single row.
  const { categories: uniqueCategories, idToKept } = useMemo(
    () => dedupeCategories(budgetCategories),
    [budgetCategories],
  );

  const derived = useMemo(() => {
    const vendorMap = new Map(vendors.map((v) => [v.id, v]));
    const catMap = new Map(uniqueCategories.map((c) => [c.id, c]));
    const catFor = (catId) => (catId ? idToKept.get(catId) || null : null);
    const cvByVendor = new Map(clientVendors.map((cv) => [cv.vendor_id, cv.id]));
    const dvIds = new Set(drawVendors.map((dv) => dv.id));

    const drawDocs = allDocs.filter((d) => dvIds.has(d.draw_vendor_id));
    const invoicesByDV = {};
    const condByInvoice = {};
    const condByDV = {};
    const uncondByCV = {};
    for (const d of drawDocs) {
      if (d.document_type === "invoice" || d.document_type === "receipt") {
        (invoicesByDV[d.draw_vendor_id] ||= []).push(d);
      } else if (d.document_type === "conditional_lien_release") {
        if (d.related_invoice_document_id) condByInvoice[d.related_invoice_document_id] = d;
        else condByDV[d.draw_vendor_id] = d;
      }
    }
    // Unconditional releases belong to the client vendor (one per vendor), not to a single draw.
    const cvIdsForUncond = new Set(clientVendors.map((cv) => cv.id));
    for (const d of allDocs) {
      if (d.document_type === "unconditional_lien_release" && cvIdsForUncond.has(d.client_vendor_id)) {
        uncondByCV[d.client_vendor_id] = d;
      }
    }

    const groups = {};
    const uncategorized = { key: "__uncategorized", name: "Uncategorized", sortOrder: 9999, lines: [] };
    const recipientTotals = { vendor: 0, jlm: 0, mike: 0 };
    const vendorRetention = [];
    let grandTotal = 0;

    const addLine = (catId, line) => {
      const amt = typeof line.amount === "number" && isFinite(line.amount) ? line.amount : null;
      line.validAmount = amt;
      const cat = catFor(catId);
      line.categoryId = cat ? cat.id : null;
      line.categoryName = cat?.name || "Uncategorized";
      if (amt != null) {
        grandTotal += amt;
        const r = line.recipient === "jose" ? "jlm" : line.recipient || "vendor";
        recipientTotals[r] = (recipientTotals[r] || 0) + amt;
      }
      if (cat) {
        const groupKey = totalsKey(cat.name) || cat.id;
        if (!groups[groupKey]) {
          groups[groupKey] = { key: groupKey, name: cat.name, sortOrder: cat.sort_order || 0, lines: [] };
        }
        groups[groupKey].lines.push(line);
      } else {
        uncategorized.lines.push(line);
      }
    };

    drawVendors.forEach((dv) => {
      const vendor = vendorMap.get(dv.vendor_id);
      const recipient = dv.payment_recipient || "vendor";
      const cvId = cvByVendor.get(dv.vendor_id);
      const invoices = (invoicesByDV[dv.id] || [])
        .slice()
        .sort((a, b) => (a.invoice_date || "").localeCompare(b.invoice_date || ""));
      const vendorTotal = invoices.reduce((s, inv) => s + (inv.amount || 0), 0);
      const retention = invoices.length
        ? invoices.reduce(
            (acc, inv) => {
              const r = invoiceRetention(inv);
              return { gross: acc.gross + r.gross, retained: acc.retained + r.retained, net: acc.net + r.net };
            },
            { gross: 0, retained: 0, net: 0 },
          )
        : { gross: dv.amount || 0, retained: 0, net: dv.amount || 0 };
      vendorRetention.push({ id: dv.id, name: vendor?.name || dv.vendor_name || "Unassigned", ...retention });
      const base = {
        drawVendorId: dv.id,
        vendorName: vendor?.name || dv.vendor_name || "Unassigned",
        recipient,
        clientVendorId: cvId,
        vendorTotal,
        vendorRetention: retention,
        scopeOfWork: dv.scope_of_work || "",
        notes: dv.notes || "",
      };
      if (invoices.length > 0) {
        invoices.forEach((inv, i) => {
          addLine(inv.budget_category_id || dv.budget_category_id, {
            ...base,
            id: inv.id,
            hasInvoice: true,
            invoice: inv,
            invoiceNumber: inv.invoice_number || "",
            invoiceDate: inv.invoice_date || "",
            amount: inv.amount,
            cond: condByInvoice[inv.id] || condByDV[dv.id],
            uncond: cvId ? uncondByCV[cvId] : undefined,
            docKind: inv.document_type === "receipt" ? "Receipt" : "Invoice",
            sortOrder: inv.sort_order,
            index: i,
          });
        });
      } else {
        addLine(dv.budget_category_id, {
          ...base,
          id: `noinv-${dv.id}`,
          hasInvoice: false,
          invoice: null,
          invoiceNumber: "",
          invoiceDate: "",
          amount: dv.amount,
          sortOrder: dv.sort_order,
          cond: null,
          uncond: cvId ? uncondByCV[cvId] : undefined,
        });
      }
    });

    const groupList = Object.values(groups).sort((a, b) => a.sortOrder - b.sortOrder);
    if (uncategorized.lines.length > 0) groupList.push(uncategorized);

    // A manually dragged order wins; lines never reordered keep their natural order.
    const bySort = (a, b) => {
      const av = typeof a.sortOrder === "number" ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const bv = typeof b.sortOrder === "number" ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      return av - bv;
    };
    groupList.forEach((g) => g.lines.sort(bySort));

    return { groupList, grandTotal, recipientTotals, vendorRetention };
  }, [drawVendors, vendors, allDocs, uniqueCategories, idToKept, clientVendors]);

  const { groupList, grandTotal, recipientTotals, vendorRetention } = derived;
  const retentionEnabled = !!client?.retention_enabled;

  const categoryTotals = groupList
    .map((g) => ({
      name: g.name,
      count: g.lines.length,
      total: g.lines.reduce((s, l) => s + (l.validAmount || 0), 0),
    }))
    .sort((a, b) => b.total - a.total);

  const categoryOptions = uniqueCategories
    .filter((c) => c.status !== "archived")
    .slice()
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || (a.name || "").localeCompare(b.name || ""));

  const updateRecipient = async (dvId, recipient) => {
    await base44.entities.DrawVendor.update(dvId, { payment_recipient: recipient });
    queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
  };

  const updateDVAmount = async (dvId, amount) => {
    await base44.entities.DrawVendor.update(dvId, { amount });
    queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
  };

  const updateInvoiceAmount = async (docId, amount) => {
    const doc = allDocs.find((d) => d.id === docId);
    const patch = { amount };
    if (doc?.retention_rate != null) Object.assign(patch, retentionPatch(amount, doc.retention_rate));
    await base44.entities.Document.update(docId, patch);
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const saveRetention = async (docId, patch) => {
    await base44.entities.Document.update(docId, patch);
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const updateInvoiceField = async (docId, patch) => {
    await base44.entities.Document.update(docId, patch);
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const applyCategory = async (line, categoryId) => {
    if (line.hasInvoice) {
      const patch = { budget_category_id: categoryId || "" };
      if (categoryId && line.invoice.review_status === "needs_review") patch.review_status = "approved";
      await base44.entities.Document.update(line.invoice.id, patch);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } else {
      await base44.entities.DrawVendor.update(line.drawVendorId, { budget_category_id: categoryId || "" });
      queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
    }
  };

  const createCategory = async (line, name) => {
    try {
      const category = await findOrCreateCategory({
        clientId: drawCycle.client_id,
        projectName: drawCycle.project_name,
        name,
        budget: projectBudget,
        categories: budgetCategories,
      });
      if (!category) return;
      await queryClient.invalidateQueries({ queryKey: ["projectCategories", drawCycle?.client_id] });
      await queryClient.invalidateQueries({ queryKey: ["projectBudget", drawCycle?.client_id] });
      await queryClient.invalidateQueries({ queryKey: ["budgetCategories"] });
      await applyCategory(line, category.id);
      toast({ title: "Category assigned", description: `${category.name} is in the project budget.` });
    } catch (e) {
      toast({ variant: "destructive", title: "Could not add category", description: e.message });
    }
  };

  const renameVendor = async (line, name) => {
    try {
      const dv = drawVendors.find((v) => v.id === line.drawVendorId);
      if (dv?.vendor_id) {
        await base44.entities.Vendor.update(dv.vendor_id, { name });
        queryClient.invalidateQueries({ queryKey: ["vendors"] });
      } else {
        await base44.entities.DrawVendor.update(line.drawVendorId, { vendor_name: name });
        queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
      }
    } catch (e) {
      toast({ variant: "destructive", title: "Could not save vendor name", description: e.message });
    }
  };

  const flagForReview = async (line) => {
    if (!line.hasInvoice) return;
    await base44.entities.Document.update(line.invoice.id, { review_status: "needs_review" });
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const suggestCategory = async (line) => {
    try {
      const result = await categorizeExpense({
        categories: categoryOptions,
        fileUrl: line.invoice?.file_url,
        description: line.invoice?.notes || line.scopeOfWork || line.vendorName,
      });
      if (result.categoryId) {
        await applyCategory(line, result.categoryId);
        toast({ title: "Category assigned", description: categoryOptions.find((c) => c.id === result.categoryId)?.name });
      } else {
        await flagForReview(line);
        toast({ variant: "destructive", title: "No budget category matched", description: "Flagged for manual review." });
      }
    } catch (e) {
      toast({ variant: "destructive", title: "Categorization failed", description: e.message });
    }
  };

  const autoCategorizeAll = async () => {
    const targets = [];
    groupList.forEach((g) => g.lines.forEach((line) => {
      if (!line.categoryId) targets.push(line);
    }));
    if (targets.length === 0) {
      toast({ title: "Nothing to categorize", description: "Every line already sits in a budget category." });
      return;
    }
    if (categoryOptions.length === 0) {
      toast({ variant: "destructive", title: "No budget categories for this project", description: "Upload the project's Schedule of Values first." });
      return;
    }
    setCategorizing(true);
    let assigned = 0;
    let flagged = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        const line = targets[i];
        setCatProgress(`${i + 1}/${targets.length}: ${line.vendorName}`);
        try {
          const result = await categorizeExpense({
            categories: categoryOptions,
            fileUrl: line.invoice?.file_url,
            description: line.invoice?.notes || line.scopeOfWork || line.vendorName,
          });
          if (result.categoryId) {
            await applyCategory(line, result.categoryId);
            assigned++;
          } else {
            await flagForReview(line);
            flagged++;
          }
        } catch (e) { /* skip individual */ }
      }
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
      toast({
        title: "Categorization complete",
        description: `${assigned} matched to budget categories, ${flagged} flagged for review.`,
      });
    } finally {
      setCategorizing(false);
      setCatProgress("");
    }
  };

  const openAddInvoice = (dvId) => {
    setAddInvoiceDVId(dvId);
    setAddInvoiceOpen(true);
  };

  // Reads the date off each invoice file that has none yet.
  const fillMissingDates = async () => {
    const targets = [];
    groupList.forEach((g) =>
      g.lines.forEach((line) => {
        if (line.hasInvoice && line.invoice?.file_url && !line.invoiceDate) targets.push(line.invoice);
      }),
    );
    if (targets.length === 0) {
      toast({ title: "Every invoice already has a date" });
      return;
    }
    setDating(true);
    let filled = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        setDateProgress(`${i + 1}/${targets.length}`);
        try {
          const date = await readInvoiceDate(targets[i].file_url);
          if (date) {
            await base44.entities.Document.update(targets[i].id, { invoice_date: date });
            filled += 1;
          }
        } catch (e) { /* skip this file */ }
      }
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      toast({
        title: "Invoice dates updated",
        description: `${filled} of ${targets.length} invoice${targets.length === 1 ? "" : "s"} dated from their files.`,
      });
    } finally {
      setDating(false);
      setDateProgress("");
    }
  };

  // Reorder by dragging a row's handle; the new order is saved on the records.
  const linesById = useMemo(() => {
    const map = new Map();
    groupList.forEach((g) => g.lines.forEach((l) => map.set(l.id, l)));
    return map;
  }, [groupList]);

  const displayLines = (group) => {
    const order = orderOverride[group.key];
    if (!order) return group.lines;
    const byId = new Map(group.lines.map((l) => [l.id, l]));
    const ordered = order.map((id) => byId.get(id)).filter(Boolean);
    const seen = new Set(ordered.map((l) => l.id));
    return [...ordered, ...group.lines.filter((l) => !seen.has(l.id))];
  };

  const persistOrder = async (order) => {
    const updates = [];
    order.forEach((id, i) => {
      const line = linesById.get(id);
      if (!line) return;
      const sort_order = (i + 1) * 10;
      if (line.sortOrder === sort_order) return;
      updates.push(
        line.hasInvoice
          ? base44.entities.Document.update(line.invoice.id, { sort_order })
          : base44.entities.DrawVendor.update(line.drawVendorId, { sort_order }),
      );
    });
    if (updates.length === 0) return;
    await Promise.all(updates);
    queryClient.invalidateQueries({ queryKey: ["documents"] });
    queryClient.invalidateQueries({ queryKey: ["drawVendors", drawId] });
  };

  const startDrag = (groupKey, lineId) => (e) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", lineId);
    setDrag({ groupKey, lineId });
    setDragTarget(null);
  };

  const dragEnter = (groupKey, lineId) => (e) => {
    if (!drag || drag.groupKey !== groupKey || drag.lineId === lineId) return;
    e.preventDefault();
    setDragTarget({ groupKey, lineId });
  };

  const endDrag = () => {
    setDrag(null);
    setDragTarget(null);
  };

  // Dropping a line onto another in its own group moves it to that slot and saves the order.
  const dropOn = (group) => async (e) => {
    if (!drag || drag.groupKey !== group.key || !dragTarget) return;
    e.preventDefault();
    const draggedId = drag.lineId;
    const targetId = dragTarget.lineId;
    endDrag();
    const ids = displayLines(group).map((l) => l.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setOrderOverride((prev) => ({ ...prev, [group.key]: ids }));
    await persistOrder(ids);
  };

  const lineCount = groupList.reduce((s, g) => s + g.lines.length, 0);
  const missingCount = groupList.reduce(
    (sum, g) => sum + g.lines.filter((l) => !l.invoice?.file_url).length,
    0,
  );
  const ownerNames = [client?.name].filter(Boolean).join(", ");

  // Invoice files can be dropped anywhere on the ledger, for every client's draw.
  const isFileDrag = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

  const handleDragOver = (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false);
  };

  const handleFileDrop = (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files || []).filter((f) => /\.(pdf|png|jpe?g)$/i.test(f.name));
    if (!files.length) return;
    setDroppedFiles(files);
    setAddChargeOpen(true);
  };

  return (
    <div onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleFileDrop}>
      <div className="mb-4 rounded-lg border bg-slate-50/70 p-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="text-base font-semibold text-slate-900 truncate">
              {drawCycle?.project_name || client?.project_name || "Project"}
            </div>
            {client?.address && <div className="text-sm text-slate-500 truncate">{client.address}</div>}
          </div>
          <div className="text-sm text-slate-600 sm:text-right shrink-0">
            <div className="font-medium text-slate-900">{drawCycle?.name || "Draw"}</div>
            <div>{ownerNames || "No client on file"}</div>
          </div>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Draw Ledger</h2>
          <p className="text-sm text-slate-500">Invoices and amounts grouped by the project's budget categories</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button size="sm" variant="outline" onClick={autoCategorizeAll} disabled={categorizing}>
            <Sparkles className="w-4 h-4 mr-1" />{categorizing ? (catProgress || "Categorizing...") : "Auto-Categorize"}
          </Button>
          <Button size="sm" variant="outline" onClick={fillMissingDates} disabled={dating}>
            <CalendarClock className="w-4 h-4 mr-1" />
            {dating ? (dateProgress ? `Reading dates ${dateProgress}` : "Reading dates...") : "Get Invoice Dates"}
          </Button>
          <div className="rounded-md">
            <Button
              size="sm"
              onClick={() => setAddChargeOpen(true)}
              className={dragOver ? "bg-slate-900 ring-2 ring-slate-900/30 ring-offset-1" : ""}
            >
              <Plus className="w-4 h-4 mr-1" />{dragOver ? "Drop invoices here" : "Add Invoice"}
            </Button>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setReleasesOpen(true)}
            disabled={lineCount === 0}
          >
            <FileText className="w-4 h-4 mr-1" />Project Releases
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setExportOpen(true)}
            disabled={lineCount === 0}
          >
            <Download className="w-4 h-4 mr-1" />Export to Excel
          </Button>
        </div>
      </div>

      {missingCount > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {missingCount} line{missingCount === 1 ? "" : "s"} missing a supporting invoice.
        </div>
      )}

      {lineCount === 0 ? (
        <div className="text-center py-10 text-slate-400 border border-dashed rounded-lg">
          <FileText className="w-10 h-10 mx-auto mb-2 text-slate-300" />
          No line items for this draw yet.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto border rounded-xl">
            <table className="w-full text-sm min-w-[820px]">
              <thead>
                <tr className="border-b bg-slate-50 text-left text-xs text-slate-500 uppercase tracking-wide">
                  <th className="px-3 py-2.5 font-semibold">Vendor</th>
                  <th className="px-3 py-2.5 font-semibold">Category</th>
                  <th className="px-3 py-2.5 font-semibold">Invoice #</th>
                  <th className="px-3 py-2.5 font-semibold">Date</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Amount</th>
                  <th className="px-3 py-2.5 font-semibold">Payment To</th>
                  <th className="px-3 py-2.5 font-semibold">Documents / Status</th>
                </tr>
              </thead>
              <tbody>
                {groupList.map((group) => {
                  const groupedLines = displayLines(group);
                  const subtotal = group.lines.reduce((s, l) => s + (l.validAmount || 0), 0);
                  const needsReview = group.lines.some((l) => l.validAmount == null);
                  return (
                    <React.Fragment key={group.key}>
                      <tr className="bg-slate-100/70 border-b">
                        <td colSpan={7} className="px-3 py-2">
                          <div className="flex items-center justify-end">
                            {needsReview && <span className="mr-3 text-xs text-amber-600 font-medium">Amount needs review</span>}
                            <span className="text-xs text-slate-500">
                              Category Total: <span className="font-semibold text-slate-800">{formatCurrency(subtotal)}</span>
                            </span>
                          </div>
                        </td>
                      </tr>
                      {groupedLines.map((line) => (
                        <tr
                          key={line.id}
                          onDragOver={(e) => {
                            if (drag && drag.groupKey === group.key) e.preventDefault();
                          }}
                          onDragEnter={dragEnter(group.key, line.id)}
                          onDrop={dropOn(group)}
                          className={`border-b last:border-0 hover:bg-slate-50 ${
                            drag?.lineId === line.id ? "opacity-40" : ""
                          } ${drag && dragTarget?.lineId === line.id ? "bg-slate-100" : ""}`}
                        >
                          <td className="px-3 py-2.5 font-medium text-slate-900 align-top">
                            <div className="flex items-start gap-1">
                              <span
                                draggable
                                onDragStart={startDrag(group.key, line.id)}
                                onDragEnd={endDrag}
                                onClick={(e) => e.preventDefault()}
                                title="Drag to reorder this line"
                                className="mt-0.5 shrink-0 cursor-grab text-slate-300 hover:text-slate-500 active:cursor-grabbing"
                              >
                                <GripVertical className="w-3.5 h-3.5" />
                              </span>
                              <div className="min-w-0">
                                <EditableVendorName name={line.vendorName} onSave={(name) => renameVendor(line, name)} />
                              </div>
                            </div>
                            {(!line.hasInvoice || line.index === 0) && (
                              <>
                                {line.scopeOfWork && (
                                  <div className="mt-1 max-w-[240px] text-xs font-normal whitespace-pre-line text-slate-500">
                                    {line.scopeOfWork}
                                  </div>
                                )}
                                {line.notes && (
                                  <div className="mt-1 max-w-[240px] text-xs font-normal italic whitespace-pre-line text-slate-400">
                                    {line.notes}
                                  </div>
                                )}
                              </>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 align-top">
                            <EditableCategory
                              categoryId={line.categoryId}
                              categoryName={line.categoryName}
                              categories={categoryOptions}
                              onSave={(categoryId) => applyCategory(line, categoryId)}
                              onCreate={(name) => createCategory(line, name)}
                            />
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            {line.hasInvoice ? (
                              <div className="flex items-start gap-1.5">
                                {line.invoice.file_url && (
                                  <a
                                    href={line.invoice.file_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-600 hover:underline mt-1 shrink-0"
                                    title="Open the invoice file"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                                <div>
                                  <div className="text-xs text-slate-400">{line.docKind}</div>
                                  <EditableText
                                    value={line.invoiceNumber}
                                    onSave={(v) => updateInvoiceField(line.invoice.id, { invoice_number: v || "" })}
                                    display={(v) => v || `#${line.index + 1}`}
                                    placeholder={`#${line.index + 1}`}
                                    title="Click to edit the invoice number"
                                    inputClassName="w-[110px]"
                                  />
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">No Invoice</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 align-top">
                            {line.hasInvoice ? (
                              <EditableText
                                type="date"
                                value={line.invoiceDate}
                                onSave={(v) => updateInvoiceField(line.invoice.id, { invoice_date: v || "" })}
                                display={(v) => (v ? formatDate(v) : "Add date")}
                                placeholder="Add date"
                                title="Click to edit the invoice date"
                                inputClassName="w-[130px]"
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums font-medium text-slate-900 align-top">
                            {line.validAmount == null && line.hasInvoice ? (
                              <EditableAmount
                                amount={line.invoice.amount || 0}
                                onSave={(v) => updateInvoiceAmount(line.invoice.id, v)}
                                className="justify-end"
                              />
                            ) : line.validAmount == null ? (
                              <span className="text-amber-600 text-xs font-medium">Amount Needs Review</span>
                            ) : line.hasInvoice ? (
                              <EditableAmount
                                amount={line.validAmount}
                                onSave={(v) => updateInvoiceAmount(line.invoice.id, v)}
                                className="justify-end"
                              />
                            ) : (
                              <EditableAmount
                                amount={line.validAmount || 0}
                                onSave={(v) => updateDVAmount(line.drawVendorId, v)}
                                className="justify-end"
                              />
                            )}
                            {retentionEnabled && line.hasInvoice && (
                              <RetentionCell
                                invoice={line.invoice}
                                defaultRate={client?.retention_rate ?? DEFAULT_RETENTION_RATE}
                                onSave={(patch) => saveRetention(line.invoice.id, patch)}
                              />
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <Select value={line.recipient} onValueChange={(v) => updateRecipient(line.drawVendorId, v)}>
                              <SelectTrigger className="h-7 text-xs w-24"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {RECIPIENTS.map((r) => (
                                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <DocStatusButton line={line} projectName={drawCycle?.project_name} onAddInvoice={openAddInvoice} onSuggestCategory={suggestCategory} />
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 bg-slate-100 font-semibold">
                  <td className="px-3 py-3 text-slate-900" colSpan={4}>Grand Total</td>
                  <td className="px-3 py-3 text-right tabular-nums text-slate-900">{formatCurrency(grandTotal)}</td>
                  <td colSpan={2}></td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <SummaryCard label="Vendor Payments" value={recipientTotals.vendor} />
            <SummaryCard label="JLM" value={recipientTotals.jlm} />
            <SummaryCard label="Mike Reimbursements" value={recipientTotals.mike} />
            <SummaryCard label="Grand Total" value={grandTotal} strong />
          </div>

          <CategoryTotals rows={categoryTotals} grandTotal={grandTotal} />

          {retentionEnabled && <VendorRetentionTable rows={vendorRetention} />}
        </>
      )}

      <AddChargeDialog
        open={addChargeOpen}
        onOpenChange={(o) => {
          setAddChargeOpen(o);
          if (!o) setDroppedFiles([]);
        }}
        drawId={drawId}
        clientId={drawCycle?.client_id}
        categories={categoryOptions}
        initialFiles={droppedFiles}
      />
      <LedgerExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        onExport={(columns) => exportLedgerCsv({ groupList, draw: drawCycle, columns })}
      />
      <AddInvoiceDialog
        open={addInvoiceOpen}
        onOpenChange={setAddInvoiceOpen}
        drawVendorId={addInvoiceDVId}
        drawId={drawId}
        retentionRate={retentionEnabled ? client?.retention_rate ?? DEFAULT_RETENTION_RATE : null}
      />
      <ProjectReleasesDialog
        open={releasesOpen}
        onOpenChange={setReleasesOpen}
        clientId={drawCycle?.client_id}
      />
    </div>
  );
}

function SummaryCard({ label, value, strong }) {
  return (
    <div className={`border rounded-lg p-3 ${strong ? "bg-slate-900 border-slate-900" : "bg-white"}`}>
      <div className={`text-xs ${strong ? "text-slate-300" : "text-slate-500"}`}>{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${strong ? "text-white" : "text-slate-900"}`}>
        {formatCurrency(value || 0)}
      </div>
    </div>
  );
}