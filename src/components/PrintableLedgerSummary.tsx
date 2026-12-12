import { useState } from 'react';
import { ArrowLeft, FileDown, Printer } from 'lucide-react';
import { formatInr } from '../../server/tax_engine/paise.ts';
import { exportLedgerSummaryPdf } from '../lib/ledgerPdfExport.ts';
import type {
  ExportBuildResult,
  ExportReturnType,
  GstinProfile,
  Gstr3bSummaryResult,
} from '../types/gst.ts';

interface PrintableLedgerSummaryProps {
  profile: GstinProfile;
  fp: string;
  returnType: ExportReturnType;
  targetFps: string[];
  previewBuild: ExportBuildResult | null;
  gstr3bSummary: Gstr3bSummaryResult;
  onClose?: () => void;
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

export function PrintableLedgerSummary({
  profile,
  fp,
  returnType,
  targetFps,
  previewBuild,
  gstr3bSummary,
  onClose,
}: PrintableLedgerSummaryProps) {
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);

  const generatedLabel = new Date().toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const handleExportPdf = () => {
    const filename = exportLedgerSummaryPdf({
      profile,
      fp,
      returnType,
      targetFps,
      previewBuild,
      gstr3bSummary,
    });
    setPdfStatus(`Exported ${filename}`);
  };

  const totalOutwardTaxable = gstr3bSummary.totals.outwardTaxablePaise;
  const totalOutwardTax = gstr3bSummary.totals.outwardTaxPaise;
  const totalRcmTax = gstr3bSummary.totals.rcmTaxPaise;
  const grossLiabilityPaise = totalOutwardTax + totalRcmTax;
  const netEligibleItc = gstr3bSummary.totals.eligibleItcPaise;
  const itcUtilized = gstr3bSummary.totals.itcUtilizedPaise;
  const netCashPayable = gstr3bSummary.totals.cashPayablePaise;
  const closingItc = gstr3bSummary.totals.closingItcPaise;

  return (
    <div className="bg-white border border-slate-200 rounded-lg print:border-none print:rounded-none">
      {/* Screen-only Action Bar */}
      <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="space-y-0.5">
          <div className="text-sm font-semibold text-slate-900">
            Printable Return Period Ledger Summary
          </div>
          <p className="text-xs text-slate-500">
            Formatted for A4 portrait printing or browser Save as PDF with statutory Table 3.1, Table 4, and Table 6.1 tax liability totals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pdfStatus && (
            <span className="text-xs font-mono text-emerald-800 mr-1">{pdfStatus}</span>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Back to Period Builder
            </button>
          )}
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
            Export PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            Print
          </button>
        </div>
      </div>

      {/* Printable Ledger Sheet */}
      <div className="p-6 sm:p-8 print:p-0 space-y-6 text-slate-900">
        {/* Statutory Header */}
        <header className="border-b-2 border-slate-900 pb-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="space-y-1">
            <div className="text-[11px] font-mono uppercase tracking-wider text-slate-500">
              GST Compliance Ledger Summary · Statutory Working Sheet
            </div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900">
              {profile.legal_name}
            </h2>
            <div className="text-xs font-mono text-slate-700 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>GSTIN: {profile.gstin}</span>
              <span>·</span>
              <span>State Code: {profile.state_code}</span>
              <span>·</span>
              <span>Scheme: {profile.filing_scheme}</span>
              <span>·</span>
              <span>AATO: {profile.aato_band}</span>
            </div>
          </div>

          <div className="text-xs font-mono sm:text-right space-y-1 shrink-0">
            <div className="font-semibold text-slate-900">
              Return Period: {formatFpReadable(fp)}
            </div>
            <div className="text-slate-600">
              Scope Periods: {targetFps.join(', ')}
            </div>
            <div className="text-slate-600">
              Outward Mode: {returnType} · GSTR-3B Working
            </div>
            <div className="text-slate-500">Generated: {generatedLabel}</div>
          </div>
        </header>

        {/* Executive Tax Liability & Cash Payable Summary */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            1. Period Tax Liability &amp; Cash Payable Summary
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-slate-300 divide-y sm:divide-y-0 sm:divide-x divide-slate-300">
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Outward Taxable</div>
              <div className="text-xs font-mono tabular-nums font-semibold text-slate-900 mt-1">
                {formatInr(totalOutwardTaxable)}
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Output Tax (3.1a)</div>
              <div className="text-xs font-mono tabular-nums font-semibold text-slate-900 mt-1">
                {formatInr(totalOutwardTax)}
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">RCM Tax (3.1d)</div>
              <div className="text-xs font-mono tabular-nums font-semibold text-slate-900 mt-1">
                {formatInr(totalRcmTax)}
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Gross Liability</div>
              <div className="text-xs font-mono tabular-nums font-semibold text-slate-900 mt-1">
                {formatInr(grossLiabilityPaise)}
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">ITC Offset Used</div>
              <div className="text-xs font-mono tabular-nums font-semibold text-emerald-800 mt-1">
                {formatInr(itcUtilized)}
              </div>
            </div>
            <div className="p-3 bg-slate-50">
              <div className="text-[11px] font-medium text-slate-700">Net Cash Payable</div>
              <div className="text-xs font-mono tabular-nums font-bold text-slate-900 mt-1">
                {formatInr(netCashPayable)}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-600 pt-1">
            <span>
              Net Eligible ITC (4C): {formatInr(netEligibleItc)} · Closing ITC Carry-Forward:{' '}
              {formatInr(closingItc)}
            </span>
            {previewBuild && (
              <span>
                {returnType} Export Schema:{' '}
                {previewBuild.valid
                  ? `Valid (${previewBuild.summary.includedInvoiceIds.length} outward doc(s), ${previewBuild.summary.skippedLockedIds.length} IFF-locked skipped)`
                  : `${previewBuild.issues.length} schema issue(s)`}
              </span>
            )}
          </div>
        </section>

        {/* Section 2: Outward vs Inward Liability & ITC Breakdown */}
        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            2. GSTR-3B Table 3.1 (Outward &amp; RCM Liability) &amp; Table 4 (ITC Summary)
          </h3>
          <table className="w-full text-left border-collapse border border-slate-300 text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                <th className="px-3 py-2 border-r border-slate-300">Particulars</th>
                <th className="px-2 py-2 border-r border-slate-300 text-right">Docs</th>
                <th className="px-3 py-2 border-r border-slate-300 text-right">Taxable Value</th>
                <th className="px-3 py-2 border-r border-slate-300 text-right">IGST</th>
                <th className="px-3 py-2 border-r border-slate-300 text-right">CGST</th>
                <th className="px-3 py-2 border-r border-slate-300 text-right">SGST</th>
                <th className="px-3 py-2 text-right">Total Tax</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {[
                {
                  label: '3.1(a) Outward Taxable Supplies',
                  bucket: gstr3bSummary.table31.outwardTaxable,
                  emphasis: 'font-semibold bg-slate-50',
                },
                {
                  label: '  · B2B Registered Supplies',
                  bucket: gstr3bSummary.outwardBreakup.b2b,
                  emphasis: 'text-slate-600',
                },
                {
                  label: '  · B2CL Inter-State (> ₹2.5L)',
                  bucket: gstr3bSummary.outwardBreakup.b2cl,
                  emphasis: 'text-slate-600',
                },
                {
                  label: '  · B2CS Intra / Small Unregistered',
                  bucket: gstr3bSummary.outwardBreakup.b2cs,
                  emphasis: 'text-slate-600',
                },
                {
                  label: '  · Credit / Debit Notes',
                  bucket: gstr3bSummary.outwardBreakup.creditDebitNotes,
                  emphasis: 'text-slate-600',
                },
                {
                  label: '3.1(c) Nil Rated / Exempt Outward',
                  bucket: gstr3bSummary.table31.outwardNilExempt,
                  emphasis: 'font-medium',
                },
                {
                  label: '3.1(d) Inward Supplies Liable to RCM',
                  bucket: gstr3bSummary.table31.inwardRcm,
                  emphasis: 'font-semibold bg-slate-50',
                },
                {
                  label: '4(A)(3) Inward RCM Eligible ITC',
                  bucket: gstr3bSummary.table4.rcmItc,
                  emphasis: '',
                },
                {
                  label: '4(A)(5) All Other Eligible ITC',
                  bucket: gstr3bSummary.table4.allOtherItc,
                  emphasis: '',
                },
                {
                  label: 'Held Pending GSTR-2B Reconciliation',
                  bucket: gstr3bSummary.table4.heldItc,
                  emphasis: 'text-amber-800',
                },
                {
                  label: '4(D)(1) Ineligible / Blocked ITC (Sec 17(5))',
                  bucket: gstr3bSummary.table4.blocked175Itc,
                  emphasis: 'text-red-800',
                },
                {
                  label: '4(C) Net Eligible ITC Available',
                  bucket: gstr3bSummary.table4.netEligibleItc,
                  emphasis: 'font-semibold bg-slate-100',
                },
                {
                  label: 'Synced GSTR-2B Reference Total',
                  bucket: gstr3bSummary.table4.gstr2bReference,
                  emphasis: 'text-slate-600',
                },
              ].map((row) => (
                <tr key={row.label} className={row.emphasis}>
                  <td className="px-3 py-1.5 border-r border-slate-200 whitespace-nowrap">
                    {row.label}
                  </td>
                  <td className="px-2 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {row.bucket.docCount}
                  </td>
                  <td className="px-3 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.bucket.txvalPaise)}
                  </td>
                  <td className="px-3 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.bucket.igstPaise)}
                  </td>
                  <td className="px-3 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.bucket.cgstPaise)}
                  </td>
                  <td className="px-3 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.bucket.sgstPaise)}
                  </td>
                  <td className="px-3 py-1.5 font-mono tabular-nums text-right">
                    {formatInr(row.bucket.totalTaxPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* Section 3: Table 6.1 Rule 88A Payment of Tax */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            3. Table 6.1 — Tax Liability Offset (Rule 88A) &amp; Net Cash Payable
          </h3>
          <table className="w-full text-left border-collapse border border-slate-300 text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                <th className="px-3 py-2 border-r border-slate-300">Tax Head</th>
                <th className="px-2.5 py-2 border-r border-slate-300 text-right">Outward Tax</th>
                <th className="px-2.5 py-2 border-r border-slate-300 text-right">RCM Cash</th>
                <th className="px-2.5 py-2 border-r border-slate-300 text-right">Total Liability</th>
                <th className="px-2.5 py-2 border-r border-slate-300 text-right">Paid via ITC</th>
                <th className="px-2.5 py-2 border-r border-slate-300 text-right">Net Cash Payable</th>
                <th className="px-3 py-2 text-right">Closing ITC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {gstr3bSummary.table6.map((row) => (
                <tr
                  key={row.head}
                  className={
                    row.head === 'TOTAL' ? 'bg-slate-100 font-semibold text-slate-900' : ''
                  }
                >
                  <td className="px-3 py-1.5 border-r border-slate-200 font-mono">{row.head}</td>
                  <td className="px-2.5 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.outwardTaxPaise)}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.rcmTaxPaise)}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.totalTaxPayablePaise)}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right">
                    {formatInr(row.totalItcUtilizedPaise)}
                  </td>
                  <td className="px-2.5 py-1.5 border-r border-slate-200 font-mono tabular-nums text-right font-semibold">
                    {formatInr(row.netCashPayablePaise)}
                  </td>
                  <td className="px-3 py-1.5 font-mono tabular-nums text-right text-slate-600">
                    {formatInr(row.closingItcPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* Section 4: Itemized Period Register */}
        <section className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            4. Period Invoice &amp; Tax Register ({gstr3bSummary.outwardRows.length} Outward ·{' '}
            {gstr3bSummary.inwardRows.length} Inward)
          </h3>

          {gstr3bSummary.outwardRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-800">Outward Supplies Ledger</div>
              <table className="w-full text-left border-collapse border border-slate-300 text-[11px]">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Invoice No.</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Date</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Counterparty</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Bucket</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">Taxable</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">IGST</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">CGST</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">SGST</th>
                    <th className="px-2.5 py-1.5 text-right">Total Tax</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono tabular-nums">
                  {gstr3bSummary.outwardRows.map((row) => (
                    <tr key={row.id}>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 font-medium">
                        {row.inum}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">{row.idt}</td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">
                        {row.counterpartyGstin ?? 'Unregistered'}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">{row.category}</td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.txvalPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.igstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.cgstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.sgstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-semibold">
                        {formatInr(row.totalTaxPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {gstr3bSummary.inwardRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-800">
                Inward Supplies &amp; ITC Register
              </div>
              <table className="w-full text-left border-collapse border border-slate-300 text-[11px]">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Invoice No.</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Date</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">Supplier GSTIN</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300">ITC Status</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">Taxable</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">IGST</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">CGST</th>
                    <th className="px-2.5 py-1.5 border-r border-slate-300 text-right">SGST</th>
                    <th className="px-2.5 py-1.5 text-right">Total Tax</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono tabular-nums">
                  {gstr3bSummary.inwardRows.map((row) => (
                    <tr key={row.id}>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 font-medium">
                        {row.inum}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">{row.idt}</td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">
                        {row.counterpartyGstin ?? '—'}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200">{row.category}</td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.txvalPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.igstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.cgstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 border-r border-slate-200 text-right">
                        {formatInr(row.sgstPaise)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-semibold">
                        {formatInr(row.totalTaxPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Compliance Sign-off Footer */}
        <footer className="pt-6 border-t border-slate-300 grid grid-cols-2 gap-8 text-xs text-slate-600">
          <div>
            <div className="font-medium text-slate-800">Prepared &amp; Verified By</div>
            <div className="mt-8 border-t border-slate-300 pt-1 text-[11px]">
              Authorized Signatory / Tax Practitioner
            </div>
          </div>
          <div className="text-right">
            <div className="font-medium text-slate-800">{profile.legal_name}</div>
            <div className="mt-8 border-t border-slate-300 pt-1 text-[11px] font-mono">
              GSTIN {profile.gstin} · Period {fp}
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
