import { jsPDF } from "jspdf";
import { JLM_LOGO_URL } from "@/lib/invoiceEmail";

const COMPANY = "JLM Development Inc.";
const MARGIN = 40;
const PAGE_W = 612;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = 726;

const money = (value) =>
  (Number(value) || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const longDate = (value) => {
  if (!value) return "";
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
};

async function loadLogo() {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = JLM_LOGO_URL;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    return { dataUrl: canvas.toDataURL("image/png"), width: img.naturalWidth, height: img.naturalHeight };
  } catch {
    return null;
  }
}

// A single unconditional lien release covering the whole project: every draw,
// every vendor, with the schedule of vendors and amounts attached.
export async function buildProjectReleasePdf({
  clientName,
  projectName,
  location,
  throughDate,
  draws = [],
  vendors = [],
  totalGross = 0,
  totalRetained = 0,
  totalNet = 0,
}) {
  const logo = await loadLogo();
  const doc = new jsPDF({ unit: "pt", format: "letter" });

  let y = MARGIN;
  if (logo) {
    const h = 30;
    const w = Math.min((logo.width / logo.height) * h, 150);
    doc.addImage(logo.dataUrl, "PNG", MARGIN, y, w, h);
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(COMPANY, PAGE_W - MARGIN, y + 12, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text("UNCONDITIONAL LIEN RELEASE", PAGE_W - MARGIN, y + 26, { align: "right" });

  y += 52;
  doc.setDrawColor(229, 231, 235);
  doc.line(MARGIN, y, PAGE_W - MARGIN, y);
  y += 26;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(projectName || clientName || "Project", MARGIN, y);
  y += 22;

  const meta = [
    ["Customer", clientName],
    ["Location", location],
    ["Through date", longDate(throughDate)],
    ["Draws covered", draws.map((d) => d.name).filter(Boolean).join(", ")],
  ].filter(([, value]) => value);

  doc.setFontSize(9.5);
  meta.forEach(([label, value]) => {
    doc.setFont("helvetica", "bold");
    doc.setTextColor(100, 116, 139);
    doc.text(label.toUpperCase(), MARGIN, y);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    const lines = doc.splitTextToSize(String(value), CONTENT_W - 110);
    lines.forEach((line, i) => doc.text(line, MARGIN + 110, y + i * 12));
    y += Math.max(15, lines.length * 12 + 3);
  });

  y += 10;
  const paragraph = `The undersigned claimant, for and in consideration of the payments received, unconditionally waives and releases any and all liens, claims and rights of lien upon the above-referenced property and improvements for all labor, services, equipment and materials furnished through ${longDate(throughDate) || "the date shown above"}. This release covers every draw and every vendor in the schedule below.`;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  const pLines = doc.splitTextToSize(paragraph, CONTENT_W);
  pLines.forEach((line, i) => doc.text(line, MARGIN, y + i * 12.5));
  y += pLines.length * 12.5 + 20;

  const cols = { invoices: 420, amount: 540 };

  const drawHead = () => {
    doc.setFillColor(241, 245, 249);
    doc.rect(MARGIN, y, CONTENT_W, 24, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text("VENDOR", MARGIN + 10, y + 16);
    doc.text("INVOICES", cols.invoices, y + 16, { align: "right" });
    doc.text("AMOUNT", cols.amount, y + 16, { align: "right" });
    y += 24;
  };

  drawHead();

  doc.setFontSize(9);
  vendors.forEach((vendor) => {
    const lines = doc.splitTextToSize(vendor.name || "Vendor", 330);
    const rowH = Math.max(22, lines.length * 11 + 11);
    if (y + rowH > BOTTOM) {
      doc.addPage();
      y = MARGIN;
      drawHead();
      doc.setFontSize(9);
    }
    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    lines.forEach((line, i) => doc.text(line, MARGIN + 10, y + 14 + i * 11));
    doc.text(String(vendor.invoiceCount ?? ""), cols.invoices, y + 14, { align: "right" });
    doc.text(money(vendor.amount), cols.amount, y + 14, { align: "right" });
    doc.setDrawColor(229, 231, 235);
    doc.line(MARGIN, y + rowH, PAGE_W - MARGIN, y + rowH);
    y += rowH;
  });

  if (y + 90 > BOTTOM) {
    doc.addPage();
    y = MARGIN;
  }

  y += 8;
  doc.setFillColor(241, 245, 249);
  doc.rect(MARGIN, y, CONTENT_W, 26, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text("TOTAL RELEASED", MARGIN + 10, y + 17);
  doc.text(money(totalNet), cols.amount, y + 17, { align: "right" });
  y += 34;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  const totalsLine = [
    `${vendors.length} vendor${vendors.length === 1 ? "" : "s"}`,
    `Total invoiced ${money(totalGross)}`,
    totalRetained > 0 ? `Less retention withheld ${money(totalRetained)}` : "",
  ]
    .filter(Boolean)
    .join("  ·  ");
  doc.text(totalsLine, MARGIN, y);
  y += 30;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text("CLAIMANT", MARGIN, y);
  y += 26;

  doc.setDrawColor(148, 163, 184);
  doc.line(MARGIN, y, MARGIN + 300, y);
  doc.line(MARGIN + 330, y, PAGE_W - MARGIN, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text("Authorized signature", MARGIN, y + 12);
  doc.text("Date", MARGIN + 330, y + 12);
  y += 38;
  doc.line(MARGIN, y, MARGIN + 300, y);
  doc.text("Printed name and title", MARGIN, y + 12);

  const safeName = String(projectName || clientName || "Project").replace(/[^A-Za-z0-9]+/g, "-");
  return { blob: doc.output("blob"), fileName: `Project Lien Release - ${safeName}.pdf` };
}