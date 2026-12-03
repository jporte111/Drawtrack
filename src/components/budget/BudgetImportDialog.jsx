import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, AlertCircle, FileSpreadsheet } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { normCategoryName } from "@/lib/budgetCategories";

// Reads the budget amounts out of the linked budget file and saves them as
// budget categories for this budget.
export default function BudgetImportDialog({ open, onOpenChange, clientId, budgetId, url, onImported }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState([]);
  const [existing, setExisting] = useState([]);
  const [selected, setSelected] = useState({});
  const [targets, setTargets] = useState({});
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError("");
      setRows([]);
      setFileName("");
      setSelected({});
      setTargets({});
      try {
        const categories = budgetId
          ? await base44.entities.BudgetCategory.filter({ budget_id: budgetId })
          : [];
        if (cancelled) return;
        setExisting(categories.filter((c) => c.status !== "archived"));

        const res = await base44.functions.invoke("importBudgetFromLink", { url });
        if (cancelled) return;
        const data = res.data || {};
        if (data.error) {
          setError(data.error);
          return;
        }
        const list = Array.isArray(data.categories) ? data.categories : [];
        if (list.length === 0) {
          setError("No budget lines with amounts were found in that file.");
          return;
        }
        setFileName(data.file_name || "");
        setRows(list);
        setSelected(Object.fromEntries(list.map((r) => [r.name, true])));
        setTargets(
          Object.fromEntries(
            list.map((r) => {
              const match = categories.find((c) => normCategoryName(c.name) === normCategoryName(r.name));
              return [r.name, match ? match.id : "new"];
            }),
          ),
        );
      } catch (e) {
        if (!cancelled) setError(e?.response?.data?.error || e?.message || "Could not read that budget file.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, url, budgetId]);

  const chosenRows = useMemo(() => rows.filter((r) => selected[r.name]), [rows, selected]);
  const chosenTotal = useMemo(
    () =>
      chosenRows.reduce(
        (sum, r) => sum + (r.revised_budget != null ? r.revised_budget : r.original_budget || 0),
        0,
      ),
    [chosenRows],
  );
  const updateCount = chosenRows.filter((r) => targets[r.name] && targets[r.name] !== "new").length;

  const toggleAll = (value) => {
    setSelected(Object.fromEntries(rows.map((r) => [r.name, value])));
  };

  const handleImport = async () => {
    if (!budgetId || chosenRows.length === 0) return;
    setApplying(true);
    try {
      const existingById = new Map(existing.map((c) => [c.id, c]));
      const updates = [];
      const creations = [];
      let sortOrder = existing.length;

      for (const row of chosenRows) {
        const target = targets[row.name] || "new";
        const amounts = {};
        if (row.original_budget != null) amounts.original_budget = row.original_budget;
        if (row.revised_budget != null) amounts.revised_budget = row.revised_budget;

        if (target !== "new" && existingById.has(target)) {
          updates.push({ id: target, ...amounts });
        } else {
          creations.push({
            budget_id: budgetId,
            client_id: clientId,
            name: row.name,
            status: "active",
            sort_order: sortOrder++,
            ...amounts,
          });
        }
      }

      if (updates.length > 0) await base44.entities.BudgetCategory.bulkUpdate(updates);
      let created = 0;
      for (let i = 0; i < creations.length; i += 20) {
        const batch = await base44.entities.BudgetCategory.bulkCreate(creations.slice(i, i + 20));
        created += (Array.isArray(batch) ? batch : batch?.items || []).length;
      }

      if (onImported) onImported({ updated: updates.length, created });
      if (created < creations.length) {
        setError(`Saved ${created} of ${creations.length} new categories. Run the import again to add the rest.`);
        return;
      }
      onOpenChange(false);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not save the budget amounts.");
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
            Import Budget from Link
          </DialogTitle>
          <DialogDescription>
            {fileName
              ? `Amounts read from ${fileName}. Choose which lines to bring into this budget.`
              : "Reading the budget amounts from the linked file."}
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="py-12 text-center text-slate-500">
            <Loader2 className="w-6 h-6 mx-auto mb-3 animate-spin text-slate-400" />
            Reading the budget file. This can take up to half a minute.
          </div>
        )}

        {!loading && error && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!loading && !error && rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-sm text-slate-500">
              <span>
                {chosenRows.length} of {rows.length} lines selected
                {updateCount > 0 ? `, ${updateCount} update an existing category` : ""}
              </span>
              <div className="flex gap-2">
                <button type="button" className="text-xs text-slate-500 hover:text-slate-900 underline" onClick={() => toggleAll(true)}>
                  Select all
                </button>
                <button type="button" className="text-xs text-slate-500 hover:text-slate-900 underline" onClick={() => toggleAll(false)}>
                  Clear
                </button>
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto border rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 sticky top-0 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2 w-8"></th>
                    <th className="px-3 py-2 font-semibold">Line Item</th>
                    <th className="px-3 py-2 font-semibold text-right">Original</th>
                    <th className="px-3 py-2 font-semibold text-right">Revised</th>
                    <th className="px-3 py-2 font-semibold">Saves To</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const target = targets[row.name] || "new";
                    const matched = existing.find((c) => c.id === target);
                    return (
                      <tr key={row.name} className="border-t">
                        <td className="px-3 py-2">
                          <Checkbox
                            checked={!!selected[row.name]}
                            onCheckedChange={(checked) =>
                              setSelected((prev) => ({ ...prev, [row.name]: !!checked }))
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-slate-900">{row.name}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-600">{formatCurrency(row.original_budget)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{formatCurrency(row.revised_budget)}</td>
                        <td className="px-3 py-2">
                          {existing.length === 0 ? (
                            <span className="text-xs text-slate-400">New category</span>
                          ) : (
                            <Select
                              value={target}
                              onValueChange={(value) => setTargets((prev) => ({ ...prev, [row.name]: value }))}
                            >
                              <SelectTrigger className="h-8 text-xs w-full min-w-[150px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="new">New category</SelectItem>
                                {existing.map((c) => (
                                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                          {matched && <div className="text-[11px] text-emerald-600 mt-1">Updates existing</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between text-sm font-semibold text-slate-900">
              <span>Selected total</span>
              <span className="tabular-nums">{formatCurrency(chosenTotal)}</span>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleImport} disabled={loading || applying || chosenRows.length === 0}>
            {applying ? "Saving..." : chosenRows.length > 0 ? `Import ${chosenRows.length} Categories` : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}