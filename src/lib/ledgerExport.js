// Flattens the draw ledger into a spreadsheet-friendly CSV (opens directly in Excel).
// The user picks which columns to export and in what order.

const shortDate = (value) => {
  if (!value) return "";
  const raw = String(value);
  const d = new Date(raw.length <= 10 ? `${raw}T12:00:00` : raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
};

const descriptionOf = (line) => line.invoice?.notes || line.scopeOfWork || line.notes || "";

export const LEDGER_COLUMNS = [
  { id: "invoice_date", label: "Date", value: (g, l) => shortDate(l.invoiceDate) },
  { id: "vendor", label: "Vendor", value: (g, l) => l.vendorName || "" },
  { id: "invoice_number", label: "Invoice #", value: (g, l) => l.invoiceNumber || "" },
  { id: "category", label: "Category", value: (g) => g.name || "" },
  { id: "description", label: "Description", value: (g, l) => descriptionOf(l) },
  { id: "amount", label: "Amount", numeric: true, value: (g, l) => l.validAmount },
  { id: "payment_to", label: "Payment To", value: (g, l) => l.recipient || "" },
  { id: "document", label: "Supporting Document", value: (g, l) => l.invoice?.file_url || "" },
  { id: "missing_invoice", label: "Missing Invoice", value: (g, l) => (l.invoice?.file_url ? "" : "MISSING") },
];

export const DEFAULT_LEDGER_COLUMN_IDS = [
  "invoice_date",
  "vendor",
  "invoice_number",
  "category",
  "description",
  "amount",
];

const byId = new Map(LEDGER_COLUMNS.map((c) => [c.id, c]));

const cell = (value) => `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;

export function exportLedgerCsv({ groupList, draw, columns = DEFAULT_LEDGER_COLUMN_IDS }) {
  const selected = columns.map((id) => byId.get(id)).filter(Boolean);
  if (selected.length === 0) return;

  const rows = selected.map((col) => cell(col.label));
  let total = 0;

  groupList.forEach((group) => {
    group.lines.forEach((line) => {
      total += line.validAmount || 0;
      rows.push(
        selected
          .map((col) => {
            const value = col.value(group, line);
            if (col.numeric) return value == null || value === "" ? "" : Number(value).toFixed(2);
            return cell(value);
          })
          .join(","),
      );
    });
  });

  // One closing total line, in the amount column when it is part of the export.
  rows.push(
    selected
      .map((col, index) => {
        if (col.id === "amount") return total.toFixed(2);
        return cell(index === 0 ? "Total" : "");
      })
      .join(","),
  );

  const csv = rows.join("\r\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const safeDraw = String(draw?.name || "draw").replace(/[^A-Za-z0-9_-]+/g, "-");
  link.href = url;
  link.download = `Draw-Ledger-${safeDraw}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}