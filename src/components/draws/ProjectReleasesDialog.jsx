import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { FileText, Loader2 } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import useProjectVendorTotals from "@/hooks/useProjectVendorTotals";

// One unconditional lien release per vendor, carrying that vendor's total across
// every draw in the project.
export default function ProjectReleasesDialog({ open, onOpenChange, clientId }) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState({});
  const [savedByKey, setSavedByKey] = useState({});
  const [busy, setBusy] = useState(null); // { done, total }
  const [error, setError] = useState(null);

  const { data: client } = useQuery({
    queryKey: ["client", clientId],
    queryFn: () => base44.entities.Client.get(clientId),
    enabled: !!clientId && open,
  });
  const { data: projectTotals, isLoading } = useProjectVendorTotals(open ? clientId : null);
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors"],
    queryFn: () => base44.entities.Vendor.list(),
    enabled: open,
  });
  const { data: clientVendors = [] } = useQuery({
    queryKey: ["clientVendors", clientId],
    queryFn: () => base44.entities.ClientVendor.filter({ client_id: clientId }),
    enabled: !!clientId && open,
  });
  const { data: allDocs = [] } = useQuery({
    queryKey: ["documents"],
    queryFn: () => base44.entities.Document.list(),
    enabled: open,
  });

  const vendorMap = useMemo(() => new Map(vendors.map((v) => [v.id, v])), [vendors]);
  const cvByVendor = useMemo(() => new Map(clientVendors.map((cv) => [cv.vendor_id, cv])), [clientVendors]);
  const existingByCV = useMemo(() => {
    const cvIds = new Set(clientVendors.map((cv) => cv.id));
    const map = new Map();
    allDocs.forEach((d) => {
      if (d.document_type === "unconditional_lien_release" && cvIds.has(d.client_vendor_id)) {
        map.set(d.client_vendor_id, d);
      }
    });
    return map;
  }, [allDocs, clientVendors]);

  const rows = useMemo(
    () =>
      Object.entries(projectTotals?.totalsByVendor || {})
        .map(([key, t]) => ({
          key,
          ...t,
          name: vendorMap.get(t.vendorId)?.name || t.vendorName || "Unassigned",
          existing: t.vendorId ? existingByCV.get(cvByVendor.get(t.vendorId)?.id) : null,
        }))
        .filter((r) => r.gross > 0)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [projectTotals, vendorMap, existingByCV, cvByVendor],
  );

  useEffect(() => {
    if (!open) {
      setSelected({});
      setBusy(null);
      setError(null);
      return;
    }
    setSelected((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const next = {};
      rows.forEach((r) => {
        next[r.key] = !r.existing?.file_url;
      });
      return next;
    });
  }, [open, rows]);

  const targets = rows.filter((r) => selected[r.key]);
  const selectedTotal = targets.reduce((s, r) => s + r.net, 0);

  const toggle = (key) => setSelected((prev) => ({ ...prev, [key]: !prev[key] }));

  const handleGenerate = async () => {
    if (targets.length === 0) return;
    setBusy({ done: 0, total: targets.length });
    setError(null);
    const saved = { ...savedByKey };
    try {
      for (let i = 0; i < targets.length; i++) {
        const row = targets[i];
        const res = await base44.functions.invoke("generateLienReleaseForm", {
          form_type: "unconditional",
          vendor_name: row.name,
          project_name: client?.project_name || "",
          draw_amount: row.net,
          fields: {
            claimant: row.name,
            customer: client?.name || "",
            owner: client?.name || "",
            location: client?.address || client?.project_name || "",
            through_date: row.throughDate || projectTotals?.latestDrawDate || "",
            amount: row.net,
          },
        });
        const data = res.data;
        const byteChars = atob(data.pdf_base64);
        const bytes = new Uint8Array(byteChars.length);
        for (let j = 0; j < byteChars.length; j++) bytes[j] = byteChars.charCodeAt(j);
        const file = new File([bytes], data.filename, { type: "application/pdf" });
        const up = await base44.integrations.Core.UploadFile({ file });

        let cv = row.vendorId ? cvByVendor.get(row.vendorId) : null;
        if (!cv && row.vendorId) {
          cv = await base44.entities.ClientVendor.create({
            client_id: clientId,
            vendor_id: row.vendorId,
            status: "active",
          });
        }
        const patch = {
          file_url: up.file_url,
          status: "complete",
          amount: row.net,
          source: "manual",
        };
        const existingId = saved[row.key] || row.existing?.id;
        if (existingId) {
          await base44.entities.Document.update(existingId, patch);
          saved[row.key] = existingId;
        } else {
          const created = await base44.entities.Document.create({
            client_vendor_id: cv?.id,
            document_type: "unconditional_lien_release",
            ...patch,
          });
          saved[row.key] = created.id;
        }
        setSavedByKey({ ...saved });
        setBusy({ done: i + 1, total: targets.length });
      }
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      queryClient.invalidateQueries({ queryKey: ["clientVendors", clientId] });
    } catch (e) {
      setError(e.message || "Failed to generate releases");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Project Unconditional Releases</DialogTitle>
          <DialogDescription>
            One unconditional lien release per vendor, covering that vendor's total across every draw in this project.
          </DialogDescription>
        </DialogHeader>

        {error && <p className="text-sm text-red-600">{error}</p>}

        {isLoading ? (
          <div className="py-8 text-center text-sm text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin inline mr-2" />Totaling invoices...
          </div>
        ) : rows.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400 border border-dashed rounded-lg">
            No invoices on this project yet.
          </div>
        ) : (
          <div className="max-h-[50vh] overflow-y-auto -mx-1 px-1">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 uppercase tracking-wide border-b">
                  <th className="py-2 pr-2 w-8"></th>
                  <th className="py-2 pr-2 font-semibold">Vendor</th>
                  <th className="py-2 pr-2 font-semibold text-center">Invoices</th>
                  <th className="py-2 font-semibold text-right">Project Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b last:border-0">
                    <td className="py-2 pr-2 align-top">
                      <Checkbox
                        checked={!!selected[r.key]}
                        onCheckedChange={() => toggle(r.key)}
                        disabled={!!busy}
                      />
                    </td>
                    <td className="py-2 pr-2 align-top">
                      <div className="font-medium text-slate-900">{r.name}</div>
                      <div className="text-xs text-slate-500">
                        {r.invoiceCount} invoice{r.invoiceCount === 1 ? "" : "s"} across {r.drawIds.length} draw{r.drawIds.length === 1 ? "" : "s"}
                        {r.existing?.file_url ? " · release on file" : ""}
                      </div>
                    </td>
                    <td className="py-2 pr-2 text-center text-slate-600 align-top">{r.invoiceCount}</td>
                    <td className="py-2 text-right font-medium tabular-nums align-top">{formatCurrency(r.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <DialogFooter className="sm:items-center sm:justify-between gap-2">
          <div className="text-sm text-slate-600">
            {targets.length} selected · {formatCurrency(selectedTotal)}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={!!busy}>Close</Button>
            <Button onClick={handleGenerate} disabled={!!busy || targets.length === 0}>
              {busy ? (
                <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Generating {busy.done + 1} of {busy.total}...</>
              ) : (
                <><FileText className="w-4 h-4 mr-1" />Generate {targets.length} Release{targets.length === 1 ? "" : "s"}</>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}