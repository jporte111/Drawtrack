import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { invoiceRetention } from "@/lib/retention";

// Cumulative invoice totals per vendor across every draw in the project.
// Unconditional lien releases cover the whole project, so they use these totals
// instead of a single draw's invoices.
export default function useProjectVendorTotals(clientId) {
  return useQuery({
    queryKey: ["projectVendorTotals", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const draws = await base44.entities.DrawCycle.filter({ client_id: clientId });
      const drawIds = new Set(draws.map((d) => d.id));
      const drawVendors = (await base44.entities.DrawVendor.list()).filter((dv) =>
        drawIds.has(dv.draw_cycle_id)
      );
      const dvIds = new Set(drawVendors.map((dv) => dv.id));
      const invoices = (await base44.entities.Document.list()).filter(
        (d) =>
          dvIds.has(d.draw_vendor_id) &&
          (d.document_type === "invoice" || d.document_type === "receipt")
      );

      const dvById = new Map(drawVendors.map((dv) => [dv.id, dv]));
      const totalsByVendor = {};

      for (const inv of invoices) {
        const dv = dvById.get(inv.draw_vendor_id);
        if (!dv) continue;
        const key = dv.vendor_id || `name:${dv.vendor_name || ""}`;
        const entry = (totalsByVendor[key] ||= {
          vendorId: dv.vendor_id || null,
          vendorName: dv.vendor_name || "",
          gross: 0,
          retained: 0,
          net: 0,
          invoiceCount: 0,
          drawIds: [],
          throughDate: "",
        });
        const r = invoiceRetention(inv);
        entry.gross += r.gross;
        entry.retained += r.retained;
        entry.net += r.net;
        entry.invoiceCount += 1;
        if (!entry.drawIds.includes(dv.draw_cycle_id)) entry.drawIds.push(dv.draw_cycle_id);
        const date = inv.invoice_date || "";
        if (date > entry.throughDate) entry.throughDate = date;
      }

      const latestDrawDate = draws
        .map((d) => d.draw_date || "")
        .sort()
        .pop() || "";

      return { totalsByVendor, latestDrawDate, draws };
    },
  });
}