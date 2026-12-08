import React, { useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Loader2, FileText, Upload } from "lucide-react";
import LienFormFields from "./LienFormFields";
import useLienContext from "@/hooks/useLienContext";
import useProjectVendorTotals from "@/hooks/useProjectVendorTotals";
import { formatCurrency } from "@/lib/format";

export default function UnconditionalLienDialog({ open, onOpenChange, clientVendorId, drawVendorId, vendorName, projectName, drawAmount, grossAmount, retentionAmount }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(null); // 'generate' | 'upload'
  const [error, setError] = useState(null);
  const { client, drawCycle, drawVendor } = useLienContext({ drawVendorId, clientVendorId });
  const [fields, setFields] = useState({});
  const amountTouched = useRef(false);

  // An unconditional release covers the vendor's whole project, not one draw.
  const { data: projectTotals } = useProjectVendorTotals(open ? client?.id || drawCycle?.client_id : null);
  const vendorKey = drawVendor?.vendor_id || `name:${drawVendor?.vendor_name || ""}`;
  const projectTotal = projectTotals?.totalsByVendor?.[vendorKey];
  const projectGross = projectTotal?.gross ?? grossAmount ?? 0;
  const projectRetention = projectTotal?.retained ?? retentionAmount ?? 0;
  const projectNet = projectTotal?.net ?? drawAmount ?? 0;
  const throughDate =
    projectTotal?.throughDate || projectTotals?.latestDrawDate || drawCycle?.draw_date || "";

  useEffect(() => {
    if (!open) {
      amountTouched.current = false;
      return;
    }
    setFields({
      customer: client?.name || "",
      owner: client?.name || "",
      location: client?.address || drawCycle?.project_name || projectName || "",
      throughDate,
      amount: projectTotal ? projectNet : (drawAmount ?? ""),
    });
  }, [open, client?.id, drawCycle?.id]);

  // Fill in the project-wide amount and through date once the totals arrive.
  useEffect(() => {
    if (!open || !projectTotal) return;
    setFields((f) => ({
      ...f,
      throughDate: throughDate || f.throughDate,
      amount: amountTouched.current ? f.amount : projectNet,
    }));
  }, [open, projectTotal, projectNet, throughDate]);

  const handleFieldsChange = (next) => {
    if (next.amount !== fields.amount) amountTouched.current = true;
    setFields(next);
  };

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  // One release per vendor: replace the vendor's existing unconditional release if there is one.
  const saveReleaseFile = async (fileUrl, amount) => {
    const existing = await base44.entities.Document.filter({
      client_vendor_id: clientVendorId,
      document_type: "unconditional_lien_release",
    });
    const patch = { file_url: fileUrl, status: "complete", amount, source: "manual" };
    if (existing[0]) {
      await base44.entities.Document.update(existing[0].id, patch);
    } else {
      await base44.entities.Document.create({
        client_vendor_id: clientVendorId,
        document_type: "unconditional_lien_release",
        ...patch,
      });
    }
  };

  const handleGenerate = async () => {
    setBusy("generate");
    setError(null);
    try {
      const res = await base44.functions.invoke("generateLienReleaseForm", {
        form_type: "unconditional",
        vendor_name: vendorName,
        project_name: projectName,
        draw_amount: projectNet,
        fields: {
          claimant: vendorName,
          customer: fields.customer,
          owner: fields.owner,
          location: fields.location,
          through_date: fields.throughDate,
          amount: fields.amount === "" ? null : Number(fields.amount),
        },
      });
      const data = res.data;
      const byteChars = atob(data.pdf_base64);
      const bytes = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
      const file = new File([bytes], data.filename, { type: "application/pdf" });
      const up = await base44.integrations.Core.UploadFile({ file });
      await saveReleaseFile(up.file_url, fields.amount === "" ? null : Number(fields.amount));
      refresh();
      onOpenChange(false);
    } catch (e) {
      setError(e.message || "Failed to generate form");
    } finally {
      setBusy(null);
    }
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy("upload");
    setError(null);
    try {
      const up = await base44.integrations.Core.UploadFile({ file });
      await saveReleaseFile(up.file_url, projectNet || null);
      refresh();
      onOpenChange(false);
    } catch (err) {
      setError(err.message || "Upload failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Unconditional Lien Release</DialogTitle>
          <DialogDescription>
            One per vendor per project. Pre-filled with this vendor's total across every draw — review the fields, then generate or upload a signed copy.
          </DialogDescription>
        </DialogHeader>

        <div className="bg-slate-50 rounded-lg p-4 space-y-2 text-sm mb-2">
          <div className="flex justify-between"><span className="text-slate-500">Vendor (Claimant):</span><span className="font-medium text-slate-900">{vendorName}</span></div>
          <div className="flex justify-between"><span className="text-slate-500">Project:</span><span className="font-medium text-slate-900">{drawCycle?.project_name || projectName || "—"}</span></div>
        </div>

        <div className="bg-slate-50 rounded-lg p-4 space-y-2 text-sm mb-2">
          <div className="flex justify-between"><span className="text-slate-500">Total invoiced (all draws):</span><span className="font-medium text-slate-900">{formatCurrency(projectGross)}</span></div>
          {projectRetention > 0 && (
            <div className="flex justify-between"><span className="text-slate-500">Less retention withheld:</span><span className="font-medium text-slate-900">−{formatCurrency(projectRetention)}</span></div>
          )}
          <div className="flex justify-between border-t pt-2"><span className="text-slate-600">Amount paid (on release):</span><span className="font-semibold text-slate-900">{formatCurrency(projectNet)}</span></div>
          {projectTotal && (
            <div className="text-xs text-slate-500">
              {projectTotal.invoiceCount} invoice{projectTotal.invoiceCount === 1 ? "" : "s"} across {projectTotal.drawIds.length} draw{projectTotal.drawIds.length === 1 ? "" : "s"}
            </div>
          )}
        </div>

        <LienFormFields values={fields} onChange={handleFieldsChange} />

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="space-y-3">
          <div className="flex items-center justify-between p-3 border rounded-lg">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-slate-400" />
              <span className="text-sm font-medium text-slate-900">Generate pre-filled form</span>
            </div>
            <Button size="sm" onClick={handleGenerate} disabled={!!busy}>
              {busy === "generate" ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Generating...</> : "Generate & Save"}
            </Button>
          </div>
          <div className="flex items-center justify-between p-3 border rounded-lg">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-slate-400" />
              <span className="text-sm font-medium text-slate-900">Upload signed copy</span>
            </div>
            <label className="cursor-pointer">
              <span className="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground h-8 px-3 text-xs font-medium">
                {busy === "upload" ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Uploading...</> : "Choose File"}
              </span>
              <input type="file" className="hidden" accept="application/pdf,image/*" onChange={handleUpload} disabled={!!busy} />
            </label>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}