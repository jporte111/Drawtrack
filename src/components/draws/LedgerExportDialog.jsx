import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { LEDGER_COLUMNS, DEFAULT_LEDGER_COLUMN_IDS } from "@/lib/ledgerExport";

const initialRows = () => [
  ...DEFAULT_LEDGER_COLUMN_IDS.map((id) => ({ id, checked: true })),
  ...LEDGER_COLUMNS.filter((c) => !DEFAULT_LEDGER_COLUMN_IDS.includes(c.id)).map((c) => ({
    id: c.id,
    checked: false,
  })),
];

const labelFor = (id) => LEDGER_COLUMNS.find((c) => c.id === id)?.label || id;

export default function LedgerExportDialog({ open, onOpenChange, onExport }) {
  const [rows, setRows] = useState(initialRows);

  useEffect(() => {
    if (open) setRows(initialRows());
  }, [open]);

  const toggle = (id) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, checked: !r.checked } : r)));

  const move = (index, delta) =>
    setRows((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const selected = rows.filter((r) => r.checked).map((r) => r.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Export draw ledger</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-slate-500">
          Tick the columns to include and use the arrows to set their order in the spreadsheet.
        </p>
        <div className="border rounded-lg divide-y">
          {rows.map((row, index) => (
            <div key={row.id} className="flex items-center gap-3 px-3 py-2">
              <Checkbox checked={row.checked} onCheckedChange={() => toggle(row.id)} />
              <span className="flex-1 text-sm text-slate-700">{labelFor(row.id)}</span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-slate-400"
                onClick={() => move(index, -1)}
                disabled={index === 0}
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-slate-400"
                onClick={() => move(index, 1)}
                disabled={index === rows.length - 1}
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={selected.length === 0}
            onClick={() => {
              onExport(selected);
              onOpenChange(false);
            }}
          >
            <Download className="w-4 h-4 mr-1" />Export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}