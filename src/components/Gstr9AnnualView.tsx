import { useState, useEffect } from 'react';
import { FileText, Download, Printer, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { formatInr, fromPaise } from '../../server/tax_engine/paise.ts';
import type { GstinProfile } from '../types/gst.ts';
import type { Gstr9SummaryResult } from '../../server/tax_engine/gstr9Annual.ts';

interface Gstr9AnnualViewProps {
  profile: GstinProfile;
}

export function Gstr9AnnualView({ profile }: Gstr9AnnualViewProps) {
  const [selectedFy, setSelectedFy] = useState<string>('2026-27');
  const [summary, setSummary] = useState<Gstr9SummaryResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);

  const fetchSummary = async (fy: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/period/gstr9-summary?gstin=${encodeURIComponent(profile.gstin)}&fy=${encodeURIComponent(fy)}`,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to compute GSTR-9 annual summary.');
      }
      setSummary(data.summary);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error computing GSTR-9.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSummary(selectedFy);
  }, [profile.gstin, selectedFy]);

  const handleDownloadJson = () => {
    if (!summary) return;
    const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `GSTR9_${profile.gstin}_${selectedFy.replace('-', '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setDownloadMsg('GSTR-9 JSON payload downloaded successfully.');
    setTimeout(() => setDownloadMsg(null), 3500);
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 shadow-xs flex flex-wrap items-center justify-between gap-4 print:hidden">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="w-6 h-6 text-indigo-800" />
            <h2 className="text-xl font-bold text-slate-900">GSTR-9 Annual Return Consolidation & Reconciliation</h2>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Annual consolidation of outward supplies, ITC availed vs GSTR-2B reconciliation, and tax paid for Financial Year {selectedFy}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label className="text-xs font-semibold text-slate-700">Financial Year:</label>
            <select
              value={selectedFy}
              onChange={(e) => setSelectedFy(e.target.value)}
              className="text-sm font-medium border border-slate-300 rounded-md px-3 py-1.5 bg-white text-slate-800 focus:ring-2 focus:ring-indigo-500"
            >
              <option value="2026-27">FY 2026-27</option>
              <option value="2025-26">FY 2025-26</option>
              <option value="2024-25">FY 2024-25</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => fetchSummary(selectedFy)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          {summary && (
            <>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md shadow-xs transition-colors"
              >
                <Download className="w-4 h-4" />
                Download GSTR-9 JSON
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md shadow-xs transition-colors"
              >
                <Printer className="w-4 h-4" />
                Print / PDF
              </button>
            </>
          )}
        </div>
      </div>

      {downloadMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 text-sm flex items-center gap-2 print:hidden">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          {downloadMsg}
        </div>
      )}

      {error && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          {error}
        </div>
      )}

      {loading && !summary && (
        <div className="py-16 text-center text-slate-500">
          <RefreshCw className="w-8 h-8 animate-spin mx-auto text-indigo-600 mb-3" />
          Computing GSTR-9 annual consolidation and 2B reconciliation across financial year {selectedFy}...
        </div>
      )}

      {summary && (
        <div className="space-y-6 bg-white border border-slate-200 rounded-lg p-6 shadow-xs print:border-none print:shadow-none">
          {/* Printable Document Title */}
          <div className="border-b border-slate-200 pb-4 mb-6">
            <div className="flex justify-between items-start">
              <div>
                <h1 className="text-2xl font-bold text-slate-900">FORM GSTR-9 (ANNUAL RETURN)</h1>
                <p className="text-sm font-medium text-slate-700 mt-0.5">{profile.legal_name} ({profile.gstin})</p>
                <p className="text-xs text-slate-500">State Code: {profile.state_code} · Filing Scheme: {profile.filing_scheme} · FY: {selectedFy}</p>
              </div>
              <div className="text-right text-xs text-slate-500">
                <p>Generated: {new Date(summary.metadata.generatedAt).toLocaleString('en-IN')}</p>
                <p>Invoices Processed: {summary.metadata.totalInvoicesProcessed}</p>
                <p>Portal 2B Entries: {summary.metadata.totalPortal2bEntriesProcessed}</p>
              </div>
            </div>
          </div>

          {/* Part II: Table 4 - Outward Supplies */}
          <div>
            <h3 className="text-base font-semibold text-slate-900 mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-600"></span>
              Part II: Details of Outward and Inward Supplies on which Tax is Payable (Table 4)
            </h3>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-slate-700 uppercase font-semibold border-b border-slate-200">
                  <tr>
                    <th className="p-3">Nature of Supplies</th>
                    <th className="p-3 text-center">Docs</th>
                    <th className="p-3 text-right">Taxable Value (₹)</th>
                    <th className="p-3 text-right">Integrated Tax (₹)</th>
                    <th className="p-3 text-right">Central Tax (₹)</th>
                    <th className="p-3 text-right">State/UT Tax (₹)</th>
                    <th className="p-3 text-right">Cess (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-800">
                  <tr>
                    <td className="p-3 font-medium">4A. Supplies made to unregistered persons (B2C)</td>
                    <td className="p-3 text-center">{summary.partII_Table4.b2cUnregistered.docCount}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2cUnregistered.txvalPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2cUnregistered.igstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2cUnregistered.cgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2cUnregistered.sgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2cUnregistered.cessPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">4B. Supplies made to registered persons (B2B)</td>
                    <td className="p-3 text-center">{summary.partII_Table4.b2bRegistered.docCount}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2bRegistered.txvalPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2bRegistered.igstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2bRegistered.cgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2bRegistered.sgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.b2bRegistered.cessPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">4C. Zero rated supplies (Exports) on payment of tax</td>
                    <td className="p-3 text-center">{summary.partII_Table4.exportsWithPayment.docCount}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.exportsWithPayment.txvalPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.exportsWithPayment.igstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.exportsWithPayment.cgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.exportsWithPayment.sgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.exportsWithPayment.cessPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">4E. Supplies on which tax is to be paid on reverse charge</td>
                    <td className="p-3 text-center">{summary.partII_Table4.rcmInwardSupplies.docCount}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.rcmInwardSupplies.txvalPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.rcmInwardSupplies.igstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.rcmInwardSupplies.cgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.rcmInwardSupplies.sgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.rcmInwardSupplies.cessPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium text-rose-700">4F. Credit Notes issued (-)</td>
                    <td className="p-3 text-center">{summary.partII_Table4.creditNotesIssued.docCount}</td>
                    <td className="p-3 text-right text-rose-700">{formatInr(summary.partII_Table4.creditNotesIssued.txvalPaise)}</td>
                    <td className="p-3 text-right text-rose-700">{formatInr(summary.partII_Table4.creditNotesIssued.igstPaise)}</td>
                    <td className="p-3 text-right text-rose-700">{formatInr(summary.partII_Table4.creditNotesIssued.cgstPaise)}</td>
                    <td className="p-3 text-right text-rose-700">{formatInr(summary.partII_Table4.creditNotesIssued.sgstPaise)}</td>
                    <td className="p-3 text-right text-rose-700">{formatInr(summary.partII_Table4.creditNotesIssued.cessPaise)}</td>
                  </tr>
                  <tr className="bg-slate-50 font-bold border-t border-slate-200">
                    <td className="p-3">Total Outward Supplies (Net)</td>
                    <td className="p-3 text-center">{summary.partII_Table4.totalOutwardSupplies.docCount}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.totalOutwardSupplies.txvalPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.totalOutwardSupplies.igstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.totalOutwardSupplies.cgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.totalOutwardSupplies.sgstPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partII_Table4.totalOutwardSupplies.cessPaise)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Part III: Table 6 & 8 - ITC Availed & GSTR-2B Reconciliation */}
          <div>
            <h3 className="text-base font-semibold text-slate-900 mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-600"></span>
              Part III: Details of ITC Availed and GSTR-2B Reconciliation (Table 6 & 8)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Table 6 ITC Availed */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-3">Table 6: ITC Availed during FY</h4>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">6B. Inward supplies (B2B regular)</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table6.b2bInwardAvailed.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">6C/6D. Inward supplies liable to RCM</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table6.rcmInwardAvailed.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">6E. Import of goods</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table6.importOfGoods.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">6F. Import of services</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table6.importOfServices.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-2 font-bold text-indigo-900 border-t border-slate-300">
                    <span>Total ITC Availed (6M)</span>
                    <span>{formatInr(summary.partIII_Table6.totalItcAvailed.totalTaxPaise)}</span>
                  </div>
                </div>
              </div>

              {/* Table 8 GSTR-2B Reconciliation */}
              <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/50">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-3">Table 8: GSTR-2B vs Books ITC Reconciliation</h4>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">8A. ITC as per GSTR-2B</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table8.gstr2bItcAvailable.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">8B. ITC availed as per Books</span>
                    <span className="font-semibold text-slate-900">{formatInr(summary.partIII_Table8.itcAvailedBooks.totalTaxPaise)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-600">8C. Difference (8A - 8B)</span>
                    <span className={`font-semibold ${summary.partIII_Table8.itcDifference.totalTaxPaise !== 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                      {formatInr(summary.partIII_Table8.itcDifference.totalTaxPaise)}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 font-bold text-indigo-900 border-t border-slate-300">
                    <span>Unavailed ITC / Lapsed</span>
                    <span>{formatInr(summary.partIII_Table8.unavailedItcLapsed.totalTaxPaise)}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Part IV: Table 9 - Tax Paid */}
          <div>
            <h3 className="text-base font-semibold text-slate-900 mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-600"></span>
              Part IV: Details of Tax Paid as Declared in Returns Filed (Table 9)
            </h3>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-slate-700 uppercase font-semibold border-b border-slate-200">
                  <tr>
                    <th className="p-3">Tax Description</th>
                    <th className="p-3 text-right">Tax Paid through Cash (₹)</th>
                    <th className="p-3 text-right">Interest (₹)</th>
                    <th className="p-3 text-right">Late Fee (₹)</th>
                    <th className="p-3 text-right">Total Paid (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-800">
                  <tr>
                    <td className="p-3 font-medium">Integrated Tax (IGST)</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.igstPaidPaise)}</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right font-semibold">{formatInr(summary.partIV_Table9.igstPaidPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">Central Tax (CGST)</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.cgstPaidPaise)}</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right font-semibold">{formatInr(summary.partIV_Table9.cgstPaidPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">State/UT Tax (SGST)</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.sgstPaidPaise)}</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right font-semibold">{formatInr(summary.partIV_Table9.sgstPaidPaise)}</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium">Cess</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.cessPaidPaise)}</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right">₹0.00</td>
                    <td className="p-3 text-right font-semibold">{formatInr(summary.partIV_Table9.cessPaidPaise)}</td>
                  </tr>
                  <tr className="bg-slate-50 font-bold border-t border-slate-200">
                    <td className="p-3">Total Tax Paid</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.totalTaxPaidPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.interestPaidPaise)}</td>
                    <td className="p-3 text-right">{formatInr(summary.partIV_Table9.lateFeePaidPaise)}</td>
                    <td className="p-3 text-right text-indigo-900">{formatInr(summary.partIV_Table9.totalTaxPaidPaise)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
