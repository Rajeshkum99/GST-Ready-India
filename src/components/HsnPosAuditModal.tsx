import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSearch,
  Sparkles,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

interface HsnPosAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoices?: Array<{
    id: string;
    inum: string;
    supplierGstin: string;
    pos: string;
    val: string | number;
    direction: string;
    lines: Array<{
      description: string;
      hsn: string;
      txval: string | number;
      iamt: string | number;
      camt: string | number;
      samt: string | number;
    }>;
  }>;
}

export function HsnPosAuditModal({ isOpen, onClose, invoices = [] }: HsnPosAuditModalProps) {
  const [activeTab, setActiveTab] = useState<'hsn' | 'pos'>('hsn');
  const [descriptionsInput, setDescriptionsInput] = useState(
    'Laptop computer\nAccounting software license\nCotton T-Shirt\nConsulting services',
  );
  const [hsnResults, setHsnResults] = useState<
    Array<{ description: string; suggestedHsn: string; suggestedSac: string; suggestedRate: number; reason: string }>
  >([]);
  const [loadingHsn, setLoadingHsn] = useState(false);
  const [hsnError, setHsnError] = useState<string | null>(null);

  const [auditFindings, setAuditFindings] = useState<
    Array<{
      invoiceId?: string;
      inum: string;
      supplierGstin: string;
      issueType: string;
      severity: string;
      description: string;
      recommendedAction: string;
    }>
  >([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditRan, setAuditRan] = useState(false);

  if (!isOpen) return null;

  const handleAutoFetchHsn = async () => {
    const list = descriptionsInput
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.length === 0) {
      setHsnError('Please enter at least one product or service description.');
      return;
    }
    setLoadingHsn(true);
    setHsnError(null);
    try {
      const res = await authFetch('/api/ai/auto-hsn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ descriptions: list }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to auto-fetch HSN codes.');
      }
      setHsnResults(Array.isArray(data.results) ? data.results : []);
    } catch (err) {
      setHsnError(err instanceof Error ? err.message : 'Failed to auto-fetch HSN codes.');
    } finally {
      setLoadingHsn(false);
    }
  };

  const handleRunAudit = async () => {
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const res = await authFetch('/api/ai/audit-bills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoices }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to audit bills and POS.');
      }
      setAuditFindings(Array.isArray(data.findings) ? data.findings : []);
      setAuditRan(true);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Failed to run bill audit.');
    } finally {
      setLoadingAudit(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md"
    >
      <div className="relative w-full max-w-2xl bg-white/95 backdrop-blur-2xl border border-white/80 rounded-2xl shadow-2xl p-6 sm:p-7 space-y-5 text-slate-900 overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-indigo-600/10 text-indigo-700 rounded-lg">
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              </span>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                AI Auto-Fetch HSN/SAC & POS / Bill Auditor
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Instantly classify products/services with AI HSN/SAC codes and audit purchase bills for wrong Place of Supply (POS) and tax split mismatches.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center p-1 bg-slate-100 rounded-xl border border-slate-200 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('hsn')}
            className={`flex-1 flex items-center justify-center gap-2 py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
              activeTab === 'hsn'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
            <span>Auto-Fetch HSN / SAC</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('pos');
              if (!auditRan && invoices.length > 0) {
                void handleRunAudit();
              }
            }}
            className={`flex-1 flex items-center justify-center gap-2 py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
              activeTab === 'pos'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSearch className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
            <span>Wrong POS & Bill Auditor ({invoices.length})</span>
          </button>
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto space-y-4 pr-1">
          {activeTab === 'hsn' ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  Enter Item Descriptions (one per line):
                </label>
                <textarea
                  value={descriptionsInput}
                  onChange={(e) => setDescriptionsInput(e.target.value)}
                  rows={4}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
                  placeholder="Enter product or service descriptions..."
                />
              </div>

              {hsnError && (
                <div className="p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl">
                  {hsnError}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={loadingHsn}
                  onClick={() => void handleAutoFetchHsn()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md cursor-pointer disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{loadingHsn ? 'Analyzing HSN/SAC via AI...' : 'Auto-Fetch HSN / SAC & Rates'}</span>
                </button>
              </div>

              {hsnResults.length > 0 && (
                <div className="space-y-3 pt-2">
                  <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    AI Suggested HSN/SAC Classifications
                  </h3>
                  <div className="space-y-2">
                    {hsnResults.map((item, idx) => (
                      <div
                        key={idx}
                        className="p-3 bg-slate-50 border border-slate-200/80 rounded-xl space-y-1 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900">{item.description}</span>
                          <span className="px-2 py-0.5 text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-md">
                            HSN: {item.suggestedHsn} {item.suggestedRate}% GST
                          </span>
                        </div>
                        <p className="text-slate-600 text-[11px] leading-relaxed">{item.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-600">
                  Scanning {invoices.length} loaded invoices and purchase bills for POS state mismatches and tax split errors.
                </span>
                <button
                  type="button"
                  disabled={loadingAudit}
                  onClick={() => void handleRunAudit()}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  {loadingAudit ? 'Auditing...' : 'Re-Run Audit'}
                </button>
              </div>

              {auditError && (
                <div className="p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl">
                  {auditError}
                </div>
              )}

              {auditFindings.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 border border-slate-200/80 rounded-xl space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" aria-hidden="true" />
                  <div className="text-sm font-bold text-slate-900">No Wrong POS or Bill Errors Found</div>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    All loaded invoices and purchase bills comply with POS state rules and tax split validations.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {auditFindings.map((finding, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 bg-amber-50/70 border border-amber-200/80 rounded-xl space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-bold text-amber-900">
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                          <span>
                            Invoice #{finding.inum} (GSTIN: {finding.supplierGstin})
                          </span>
                        </div>
                        <span className="px-2 py-0.5 text-[10px] font-mono font-bold bg-amber-200/80 text-amber-900 rounded">
                          {finding.issueType}
                        </span>
                      </div>
                      <p className="text-amber-800">{finding.description}</p>
                      <div className="text-[11px] text-amber-900 font-medium pt-1 border-t border-amber-200/60">
                        <strong>Recommended Action:</strong> {finding.recommendedAction}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-2 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
