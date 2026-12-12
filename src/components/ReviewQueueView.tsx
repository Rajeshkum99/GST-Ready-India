import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import type { GstinProfile, InvoiceWithLines } from '../types/gst.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

interface ReviewQueueViewProps {
  profile: GstinProfile;
  isSignedIn: boolean;
  onSignIn: () => Promise<void>;
  onOpenUpload: () => void;
}

export function ReviewQueueView({
  profile,
  isSignedIn,
  onSignIn,
  onOpenUpload,
}: ReviewQueueViewProps) {
  const [invoices, setInvoices] = useState<InvoiceWithLines[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadInvoices = async () => {
    if (!isSignedIn) {
      setInvoices([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/invoices?gstin=${encodeURIComponent(profile.gstin)}`,
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load extracted invoices.');
      }
      const list: InvoiceWithLines[] = data.invoices ?? [];
      setInvoices(list);
      setSelectedId((prev) =>
        prev && list.some((inv) => inv.id === prev) ? prev : list[0]?.id ?? null,
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to fetch review queue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInvoices();
  }, [isSignedIn, profile.gstin]);

  const handleReviewDecision = async (
    invoiceId: string,
    status: 'APPROVED' | 'REJECTED',
  ) => {
    setActionMessage(null);
    setStatusUpdatingId(invoiceId);
    try {
      const res = await authFetch(`/api/invoices/${encodeURIComponent(invoiceId)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status, active_gstin: profile.gstin }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Unable to mark invoice as ${status}.`);
      }
      setActionMessage({
        type: 'ok',
        text: `Invoice status updated to ${status} and recorded in audit trail.`,
      });
      await loadInvoices();
    } catch (err: unknown) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Status update failed.',
      });
    } finally {
      setStatusUpdatingId(null);
    }
  };

  const selectedInvoice = invoices.find((inv) => inv.id === selectedId) ?? null;

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-6 py-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight text-balance">
            Extracted Invoice Review Queue
          </h1>
          <p className="text-sm text-slate-600">
            Draft invoices parsed by Gemini from uploaded PDF/JPG documents, validated deterministically against <span className="font-mono text-slate-900">{profile.gstin}</span>.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenUpload}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            Go to Upload
          </button>
          <button
            type="button"
            onClick={() => void loadInvoices()}
            disabled={!isSignedIn || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {!isSignedIn ? (
        <div className="px-6 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-xs text-slate-600">
            Sign in with Google to inspect extracted invoices in Cloud SQL and approve or reject drafts.
          </p>
          <GoogleSignInButton onClick={() => void onSignIn()} />
        </div>
      ) : (
        <>
          {error && (
            <div className="px-6 py-3 text-xs text-red-700 bg-red-50 border-b border-slate-200">
              {error}
            </div>
          )}
          {actionMessage && (
            <div
              className={`px-6 py-3 text-xs border-b border-slate-200 ${
                actionMessage.type === 'ok'
                  ? 'text-emerald-800 bg-emerald-50'
                  : 'text-red-800 bg-red-50'
              }`}
            >
              {actionMessage.text}
            </div>
          )}

          <div className="overflow-x-auto border-b border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="px-6 py-2.5">Invoice No.</th>
                  <th className="px-4 py-2.5">Date / FY</th>
                  <th className="px-4 py-2.5">Supplier GSTIN</th>
                  <th className="px-4 py-2.5">POS</th>
                  <th className="px-4 py-2.5 text-right">Value (₹)</th>
                  <th className="px-4 py-2.5">Tax Engine Gate</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-6 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                      Loading extracted invoices from Cloud SQL...
                    </td>
                  </tr>
                ) : invoices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                      No extracted invoices in the queue yet. Upload a PDF or JPG in the Upload tab and click Extract Draft Fields.
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => {
                    const isSelected = inv.id === selectedId;
                    const isValid = inv.validation?.valid ?? false;
                    return (
                      <tr
                        key={inv.id}
                        onClick={() => setSelectedId(inv.id)}
                        className={`cursor-pointer ${
                          isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/50'
                        }`}
                      >
                        <td className="px-6 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {inv.inum}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {inv.idt} · {inv.fy}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-800 whitespace-nowrap">
                          {inv.supplier_gstin}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
                          {inv.pos}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-900 font-medium whitespace-nowrap">
                          {inv.val}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              isValid ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {isValid ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                Valid
                              </>
                            ) : (
                              <>
                                <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                Blocked ({inv.validation?.issues.length ?? 0})
                              </>
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                          {inv.doc_status}
                        </td>
                        <td
                          className="px-6 py-3 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              disabled={!isValid || statusUpdatingId === inv.id}
                              onClick={() => void handleReviewDecision(inv.id, 'APPROVED')}
                              className="px-2.5 py-1 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={statusUpdatingId === inv.id}
                              onClick={() => void handleReviewDecision(inv.id, 'REJECTED')}
                              className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {selectedInvoice && (
            <div className="px-6 py-5 space-y-4 bg-slate-50/40">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-semibold text-slate-900">
                  Extracted Line Items — {selectedInvoice.inum} ({selectedInvoice.doc_file_name})
                </div>
                <div className="font-mono tabular-nums text-slate-600">
                  {selectedInvoice.doc_type} · {selectedInvoice.direction} · Reverse Charge {selectedInvoice.rchrg}
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-md bg-white">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                      <th className="px-4 py-2">Description</th>
                      <th className="px-3 py-2">HSN</th>
                      <th className="px-3 py-2">UQC</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Rate %</th>
                      <th className="px-3 py-2 text-right">Taxable (₹)</th>
                      <th className="px-3 py-2 text-right">IGST (₹)</th>
                      <th className="px-3 py-2 text-right">CGST (₹)</th>
                      <th className="px-3 py-2 text-right">SGST (₹)</th>
                      <th className="px-4 py-2 text-right">Cess (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs font-mono tabular-nums">
                    {selectedInvoice.lines.map((line) => (
                      <tr key={line.id}>
                        <td className="px-4 py-2 font-sans text-slate-900">{line.description}</td>
                        <td className="px-3 py-2 text-slate-700">{line.hsn || '—'}</td>
                        <td className="px-3 py-2 text-slate-600">{line.uqc}</td>
                        <td className="px-3 py-2 text-right text-slate-700">{line.qty}</td>
                        <td className="px-3 py-2 text-right text-slate-700">{line.rate}</td>
                        <td className="px-3 py-2 text-right text-slate-900">{line.txval}</td>
                        <td className="px-3 py-2 text-right text-slate-700">{line.iamt}</td>
                        <td className="px-3 py-2 text-right text-slate-700">{line.camt}</td>
                        <td className="px-3 py-2 text-right text-slate-700">{line.samt}</td>
                        <td className="px-4 py-2 text-right text-slate-700">{line.csamt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedInvoice.validation && (
                <div className="space-y-2">
                  <div className="text-xs font-mono tabular-nums text-slate-600">
                    Computed {formatInr(selectedInvoice.validation.summary.computedValPaise)} vs Declared {formatInr(selectedInvoice.validation.summary.declaredValPaise)} · Delta {selectedInvoice.validation.summary.diffPaise} paise · Match Key {selectedInvoice.validation.summary.normalizedInum}
                  </div>
                  {!selectedInvoice.validation.valid && (
                    <ul className="divide-y divide-slate-200 border border-red-200 rounded-md bg-white overflow-hidden">
                      {selectedInvoice.validation.issues.map((issue, idx) => (
                        <li key={idx} className="px-4 py-2 text-xs flex items-center justify-between gap-2">
                          <span className="text-red-900">{issue.message}</span>
                          <span className="font-mono text-red-700 shrink-0">{issue.code}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
