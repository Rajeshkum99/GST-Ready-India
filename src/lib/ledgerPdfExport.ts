import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatInr } from '../../server/tax_engine/paise.ts';
import type {
  ExportBuildResult,
  ExportReturnType,
  GstinProfile,
  Gstr3bSummaryResult,
} from '../types/gst.ts';

function formatPdfRs(paise: number): string {
  return formatInr(paise).replace('₹', 'Rs. ');
}

function formatFpReadable(fp: string): string {
  if (!/^\d{6}$/.test(fp)) return fp;
  const monthIdx = Number(fp.slice(0, 2)) - 1;
  const year = fp.slice(2);
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return `${names[monthIdx] ?? fp.slice(0, 2)} ${year} (${fp})`;
}

function getFinalY(doc: jsPDF, fallbackY: number): number {
  const typed = doc as unknown as { lastAutoTable?: { finalY?: number } };
  return typed.lastAutoTable?.finalY ?? fallbackY;
}

export interface LedgerPdfParams {
  profile: GstinProfile;
  fp: string;
  returnType: ExportReturnType;
  targetFps: string[];
  previewBuild: ExportBuildResult | null;
  gstr3bSummary: Gstr3bSummaryResult;
}

export function exportLedgerSummaryPdf({
  profile,
  fp,
  returnType,
  targetFps,
  previewBuild,
  gstr3bSummary,
}: LedgerPdfParams): string {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2;
  let y = 14;

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('GST COMPLIANCE LEDGER SUMMARY  |  STATUTORY WORKING SHEET', marginX, y);

  y += 5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(profile.legal_name, marginX, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Return Period: ${formatFpReadable(fp)}`, pageWidth - marginX, y, { align: 'right' });

  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `GSTIN: ${profile.gstin}  |  State: ${profile.state_code}  |  Scheme: ${profile.filing_scheme}  |  AATO: ${profile.aato_band}`,
    marginX,
    y,
  );
  doc.text(
    `Scope: ${targetFps.join(', ')}  |  Mode: ${returnType} + GSTR-3B`,
    pageWidth - marginX,
    y,
    { align: 'right' },
  );

  y += 4;
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  const generatedAt = new Date().toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  doc.text(`Generated: ${generatedAt}`, pageWidth - marginX, y, { align: 'right' });

  y += 2.5;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(marginX, y, pageWidth - marginX, y);

  // Section 1: Period Tax Liability & Cash Payable Summary
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('1. PERIOD TAX LIABILITY & CASH PAYABLE SUMMARY', marginX, y);

  const grossLiability = gstr3bSummary.totals.outwardTaxPaise + gstr3bSummary.totals.rcmTaxPaise;
  autoTable(doc, {
    startY: y + 2,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 2.2,
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [51, 65, 85],
      fontStyle: 'bold',
      fontSize: 7.5,
    },
    head: [
      [
        'Outward Taxable',
        'Output Tax (3.1a)',
        'RCM Tax (3.1d)',
        'Gross Liability',
        'ITC Offset Used',
        'Net Cash Payable',
      ],
    ],
    body: [
      [
        formatPdfRs(gstr3bSummary.totals.outwardTaxablePaise),
        formatPdfRs(gstr3bSummary.totals.outwardTaxPaise),
        formatPdfRs(gstr3bSummary.totals.rcmTaxPaise),
        formatPdfRs(grossLiability),
        formatPdfRs(gstr3bSummary.totals.itcUtilizedPaise),
        formatPdfRs(gstr3bSummary.totals.cashPayablePaise),
      ],
    ],
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.column.index === 5) {
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fillColor = [248, 250, 252];
      }
    },
  });

  y = getFinalY(doc, y + 18) + 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  const schemaText = previewBuild
    ? previewBuild.valid
      ? `${returnType} Schema: Valid (${previewBuild.summary.includedInvoiceIds.length} outward doc(s), ${previewBuild.summary.skippedLockedIds.length} IFF-locked skipped)`
      : `${returnType} Schema: ${previewBuild.issues.length} issue(s)`
    : '';
  doc.text(
    `Net Eligible ITC (4C): ${formatPdfRs(gstr3bSummary.totals.eligibleItcPaise)}  |  Closing ITC Balance: ${formatPdfRs(gstr3bSummary.totals.closingItcPaise)}${schemaText ? `  |  ${schemaText}` : ''}`,
    marginX,
    y,
  );

  // Section 2: GSTR-3B Table 3.1 & Table 4
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('2. GSTR-3B TABLE 3.1 (OUTWARD & RCM LIABILITY) & TABLE 4 (ITC SUMMARY)', marginX, y);

  const table31And4Rows = [
    {
      label: '3.1(a) Outward Taxable Supplies',
      bucket: gstr3bSummary.table31.outwardTaxable,
      bold: true,
      fill: [248, 250, 252] as [number, number, number],
    },
    {
      label: '   - B2B Registered Supplies',
      bucket: gstr3bSummary.outwardBreakup.b2b,
      bold: false,
      fill: null,
    },
    {
      label: '   - B2CL Inter-State (> Rs. 2.5L)',
      bucket: gstr3bSummary.outwardBreakup.b2cl,
      bold: false,
      fill: null,
    },
    {
      label: '   - B2CS Intra / Small Unregistered',
      bucket: gstr3bSummary.outwardBreakup.b2cs,
      bold: false,
      fill: null,
    },
    {
      label: '   - Credit / Debit Notes',
      bucket: gstr3bSummary.outwardBreakup.creditDebitNotes,
      bold: false,
      fill: null,
    },
    {
      label: '3.1(c) Nil Rated / Exempt Outward',
      bucket: gstr3bSummary.table31.outwardNilExempt,
      bold: true,
      fill: null,
    },
    {
      label: '3.1(d) Inward Supplies Liable to RCM',
      bucket: gstr3bSummary.table31.inwardRcm,
      bold: true,
      fill: [248, 250, 252] as [number, number, number],
    },
    {
      label: '4(A)(3) Inward RCM Eligible ITC',
      bucket: gstr3bSummary.table4.rcmItc,
      bold: false,
      fill: null,
    },
    {
      label: '4(A)(5) All Other Eligible ITC',
      bucket: gstr3bSummary.table4.allOtherItc,
      bold: false,
      fill: null,
    },
    {
      label: 'Held Pending GSTR-2B Reconciliation',
      bucket: gstr3bSummary.table4.heldItc,
      bold: false,
      fill: null,
    },
    {
      label: '4(D)(1) Ineligible / Blocked ITC (Sec 17(5))',
      bucket: gstr3bSummary.table4.blocked175Itc,
      bold: false,
      fill: null,
    },
    {
      label: '4(C) Net Eligible ITC Available',
      bucket: gstr3bSummary.table4.netEligibleItc,
      bold: true,
      fill: [241, 245, 249] as [number, number, number],
    },
    {
      label: 'Synced GSTR-2B Reference Total',
      bucket: gstr3bSummary.table4.gstr2bReference,
      bold: false,
      fill: null,
    },
  ];

  autoTable(doc, {
    startY: y + 2,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      cellPadding: 1.8,
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [51, 65, 85],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 62 },
      1: { halign: 'right', cellWidth: 11 },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
    },
    head: [['Particulars', 'Docs', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Total Tax']],
    body: table31And4Rows.map((item) => [
      item.label,
      String(item.bucket.docCount),
      formatPdfRs(item.bucket.txvalPaise),
      formatPdfRs(item.bucket.igstPaise),
      formatPdfRs(item.bucket.cgstPaise),
      formatPdfRs(item.bucket.sgstPaise),
      formatPdfRs(item.bucket.totalTaxPaise),
    ]),
    didParseCell: (hookData) => {
      if (hookData.section === 'body') {
        const meta = table31And4Rows[hookData.row.index];
        if (meta?.bold) {
          hookData.cell.styles.fontStyle = 'bold';
        }
        if (meta?.fill) {
          hookData.cell.styles.fillColor = meta.fill;
        }
      }
    },
  });

  // Section 3: Table 6.1 Rule 88A
  y = getFinalY(doc, y + 60) + 6;
  if (y > 240) {
    doc.addPage();
    y = 16;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('3. TABLE 6.1 — TAX LIABILITY OFFSET (RULE 88A) & NET CASH PAYABLE', marginX, y);

  autoTable(doc, {
    startY: y + 2,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      cellPadding: 1.8,
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [51, 65, 85],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
    },
    head: [
      [
        'Tax Head',
        'Outward Tax',
        'RCM Cash',
        'Total Payable',
        'Paid via ITC',
        'Net Cash Payable',
        'Closing ITC',
      ],
    ],
    body: gstr3bSummary.table6.map((row) => [
      row.head,
      formatPdfRs(row.outwardTaxPaise),
      formatPdfRs(row.rcmTaxPaise),
      formatPdfRs(row.totalTaxPayablePaise),
      formatPdfRs(row.totalItcUtilizedPaise),
      formatPdfRs(row.netCashPayablePaise),
      formatPdfRs(row.closingItcPaise),
    ]),
    didParseCell: (hookData) => {
      if (hookData.section === 'body') {
        const row = gstr3bSummary.table6[hookData.row.index];
        if (row?.head === 'TOTAL') {
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.fillColor = [241, 245, 249];
        }
      }
    },
  });

  // Section 4: Outward & Inward Period Registers
  y = getFinalY(doc, y + 30) + 6;
  if (gstr3bSummary.outwardRows.length > 0) {
    if (y > 245) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `4A. OUTWARD SUPPLIES LEDGER (${gstr3bSummary.outwardRows.length} INVOICE(S))`,
      marginX,
      y,
    );

    autoTable(doc, {
      startY: y + 2,
      margin: { left: marginX, right: marginX },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7,
        cellPadding: 1.5,
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        textColor: [15, 23, 42],
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [51, 65, 85],
        fontStyle: 'bold',
      },
      columnStyles: {
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
      },
      head: [
        ['Invoice No.', 'Date', 'Counterparty', 'Bucket', 'Taxable', 'IGST', 'CGST', 'SGST', 'Total Tax'],
      ],
      body: gstr3bSummary.outwardRows.map((row) => [
        row.inum,
        row.idt,
        row.counterpartyGstin ?? 'Unregistered',
        row.category,
        formatPdfRs(row.txvalPaise),
        formatPdfRs(row.igstPaise),
        formatPdfRs(row.cgstPaise),
        formatPdfRs(row.sgstPaise),
        formatPdfRs(row.totalTaxPaise),
      ]),
    });

    y = getFinalY(doc, y + 20) + 6;
  }

  if (gstr3bSummary.inwardRows.length > 0) {
    if (y > 245) {
      doc.addPage();
      y = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `4B. INWARD SUPPLIES & ITC REGISTER (${gstr3bSummary.inwardRows.length} INVOICE(S))`,
      marginX,
      y,
    );

    autoTable(doc, {
      startY: y + 2,
      margin: { left: marginX, right: marginX },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7,
        cellPadding: 1.5,
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        textColor: [15, 23, 42],
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [51, 65, 85],
        fontStyle: 'bold',
      },
      columnStyles: {
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
      },
      head: [
        [
          'Invoice No.',
          'Date',
          'Supplier GSTIN',
          'ITC Status',
          'Taxable',
          'IGST',
          'CGST',
          'SGST',
          'Total Tax',
        ],
      ],
      body: gstr3bSummary.inwardRows.map((row) => [
        row.inum,
        row.idt,
        row.counterpartyGstin ?? '-',
        row.category,
        formatPdfRs(row.txvalPaise),
        formatPdfRs(row.igstPaise),
        formatPdfRs(row.cgstPaise),
        formatPdfRs(row.sgstPaise),
        formatPdfRs(row.totalTaxPaise),
      ]),
    });

    y = getFinalY(doc, y + 20) + 6;
  }

  // Sign-off Block
  if (y > 260) {
    doc.addPage();
    y = 20;
  }
  y += 6;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.line(marginX, y, marginX + 65, y);
  doc.line(pageWidth - marginX - 65, y, pageWidth - marginX, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Authorized Signatory / Tax Practitioner', marginX, y + 4);
  doc.text(
    `${profile.legal_name} (${profile.gstin})`,
    pageWidth - marginX,
    y + 4,
    { align: 'right' },
  );

  // Page numbering footer
  const totalPages = doc.getNumberOfPages();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `GST Ledger Compliance Summary · ${profile.gstin} · Period ${fp}`,
      marginX,
      pageHeight - 6,
    );
    doc.text(`Page ${i} of ${totalPages}`, marginX + contentWidth, pageHeight - 6, {
      align: 'right',
    });
  }

  const filename = `LEDGER_SUMMARY_${profile.gstin}_${fp}.pdf`;
  doc.save(filename);
  return filename;
}
