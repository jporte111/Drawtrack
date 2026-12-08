import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { FileText, Loader2, ExternalLink } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import useProjectVendorTotals from "@/hooks/useProjectVendorTotals";
import { buildProjectReleasePdf } from "@/lib/projectReleasePdf";

// One unconditional lien release for the whole project: every draw, every vendor.
export default function ProjectReleasesDialog({ open, onOpenChange, clientId }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [releaseUrl, setReleaseUrl] = useState(null);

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
  const { data: allDocs = [] } = useQuery({
    queryKey: ["documents"],
    queryFn: () => base44.entities.Document.list(),
    enabled: open,
  });

  const vendorMap = new Map(vendors.map((v) => [v.id, v]));
  const rows = Object.entries(projectTotals?.totalsByVendor || {})
    .map(([key, t]) => ({
      key,
      ...t,
      name: vendorMap.get(t.vendorId)?.name || t.vendorName || "Unassigned",
    }))
    .filter((r) => r.gross > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  const totals = rows.reduce(
    (acc, r) => {
      acc.gross += r.gross;
      acc.retained += r.retained;
      acc.net += r.net;
      acc.invoices += r.invoiceCount;
      r.drawIds.forEach((id) => acc.drawIds.add(id));
      if (r.throughDate > acc.throughDate) acc.throughDate = r.throughDate;
      return acc;
    },
    { gross: 0, retained: 0, net: 0, invoices: 0, drawIds: new Set(), throughDate: "" },
  );

  const existing = allDocs.find(
    (d) =>
      d.client_id === clientId &&
      d.document_type === "unconditional_lien_release" &&
      !d.client_vendor_id &&
      !d.draw_vendor_id,
  );
  const openUrl = releaseUrl || existing?.file_url || null;

  useEffect(() => {
    if (!open) {
      setBusy(false);
      setError(null);
      setReleaseUrl(null);
    }
  }, [open]);

  const handleGenerate = async () => {
    setBusy(true);
    setError(null);
    try {
      const { blob, fileName } = await buildProjectReleasePdf({
        clientName: client?.name || "",
        projectName: client?.project_name || "",
        location: client?.address || "",
        throughDate: totals.throughDate || projectTotals?.latestDrawDate || "",
        draws: projectTotals?.draws || [],
        vendors: rows.map((r) => ({ name: r.name, invoiceCount: r.invoiceCount, amount: r.net })),
        totalGross: totals.gross,
        totalRetained: totals.retained,
        totalNet: totals.net,
      });
      const file = new File([blob], fileName, { type: "application/pdf" });
      const up = await base44.integrations.Core.UploadFile({ file });

      const patch = {
        client_id: clientId,
        document_type: "unconditional_lien_release",
        file_url: up.file_url,
        amount: totals.net,
        status: "complete",
        source: "manual",
        notes: `Project-wide release — ${rows.length} vendors across ${totals.drawIds.size} draws`,
      };
      if (existing) await base44.entities.Document.update(existing.id, patch);
      else await base44.entities.Document.create(patch);

      setReleaseUrl(up.file_url);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (e) {
      setError(e.message || "Failed to generate release");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Project Lien Release</DialogTitle>
          <DialogDescription>
            One unconditional lien release covering every draw and every vendor on this project, with a schedule of the amounts released.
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
          <>
            <div className="bg-slate-50 rounded-lg p-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">Vendors covered:</span>
                <span className="font-medium text-slate-900">{rows.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Draws covered:</span>
                <span className="font-medium text-slate-900">{totals.drawIds.size}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Total invoiced:</span>
                <span className="font-medium text-slate-900">{formatCurrency(totals.gross)}</span>
              </div>
              {totals.retained > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Less retention withheld:</span>
                  <span className="font-medium text-slate-900">−{formatCurrency(totals.retained)}</span>
                </div>
              )}
              <div className="flex justify-between border-t pt-2">
                <span className="text-slate-600">Amount released:</span>
                <span className="font-semibold text-slate-900">{formatCurrency(totals.net)}</span>
              </div>
            </div>

            <div className="max-h-[40vh] overflow-y-auto -mx-1 px-1">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500 uppercase tracking-wide border-b">
                    <th className="py-2 pr-2 font-semibold">Vendor</th>
                    <th className="py-2 pr-2 font-semibold text-center">Invoices</th>
                    <th className="py-2 font-semibold text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className="border-b last:border-0">
                      <td className="py-2 pr-2 align-top">
                        <div className="font-medium text-slate-900">{r.name}</div>
                        <div className="text-xs text-slate-500">
                          {r.invoiceCount} invoice{r.invoiceCount === 1 ? "" : "s"} across {r.drawIds.length} draw{r.drawIds.length === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td className="py-2 pr-2 text-center text-slate-600 align-top">{r.invoiceCount}</td>
                      <td className="py-2 text-right font-medium tabular-nums align-top">{formatCurrency(r.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {openUrl && (
          <a
            href={openUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm text-slate-700 underline underline-offset-4"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {existing ? "Open the release on file" : "Open generated release"}
          </a>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Close</Button>
          <Button onClick={handleGenerate} disabled={busy || rows.length === 0}>
            {busy ? (
              <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Generating...</>
            ) : (
              <><FileText className="w-4 h-4 mr-1" />Generate Release</>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}