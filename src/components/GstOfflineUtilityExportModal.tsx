import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileJson,
  Layers,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { GstinProfile } from '../types/gst.ts';

interface GstOfflineUtilityExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: GstinProfile;
  defaultFp?: string;
  defaultFy?: string;
}

export function GstOfflineUtilityExportModal({
  isOpen,
  onClose,
  profile,
  defaultFp = '042026',
  defaultFy = '2026-27',
}: GstOfflineUtilityExportModalProps) {
  const [returnType, setReturnType] = useState<'GSTR1' | 'IFF' | 'GSTR3B' | 'GSTR9'>('GSTR1');
  const [fp, setFp] = useState(defaultFp);
  const [fy, setFy] = useState(defaultFy);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  if (!isOpen) return null;

  const triggerJsonDownload = (filename: string, data: unknown) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    if (!profile.gstin) {
      setError('Please select an active company GSTIN first.');
      return;
    }
    setExporting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      if (returnType === 'GSTR1' || returnType === 'IFF') {
        const params = new URLSearchParams({
          gstin: profile.gstin,
          fp,
          return_type: returnType,
        });
        const res = await authFetch(`/api/period/candidates?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to build GSTR-1 / IFF offline export payload.');
        }
        const previewBuild = data.previewBuild;
        if (!previewBuild || !previewBuild.payload) {
          throw new Error('No outward invoices or line items found for this return period.');
        }
        const filename = `GST_Offline_${returnType}_${profile.gstin}_${fp}.json`;
        triggerJsonDownload(filename, previewBuild.payload);
        setSuccessMessage(`Successfully exported official ${returnType} JSON ready for GST offline utility upload.`);
      } else if (returnType === 'GSTR3B') {
        const params = new URLSearchParams({
          gstin: profile.gstin,
          fp,
        });
        const res = await authFetch(`/api/period/gstr3b-summary?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to generate GSTR-3B summary payload.');
        }
        const filename = `GST_Offline_GSTR3B_${profile.gstin}_${fp}.json`;
        triggerJsonDownload(filename, data.summary);
        setSuccessMessage('Successfully exported official GSTR-3B JSON ready for GST offline utility upload.');
      } else if (returnType === 'GSTR9') {
        const params = new URLSearchParams({
          gstin: profile.gstin,
          fy,
        });
        const res = await authFetch(`/api/period/gstr9-summary?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to generate GSTR-9 annual return payload.');
        }
        const filename = `GST_Offline_GSTR9_${profile.gstin}_${fy}.json`;
        triggerJsonDownload(filename, data.summary);
        setSuccessMessage('Successfully exported official GSTR-9 Annual Return JSON ready for GST offline utility upload.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md"
    >
      <div className="relative w-full max-w-lg bg-white/95 backdrop-blur-2xl border border-white/80 rounded-2xl shadow-2xl p-6 sm:p-7 space-y-5 text-slate-900 overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-indigo-600/10 text-indigo-700 rounded-lg">
                <FileJson className="w-4 h-4" aria-hidden="true" />
              </span>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                GST Offline Utility Portal JSON Export
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Export finalized return data into strict, validated JSON schemas formatted for direct offline upload to the official GST Return Offline Utility tool.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export dialog"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Company context pill */}
        <div className="p-3 bg-slate-50 border border-slate-200/80 rounded-xl text-xs flex items-center justify-between">
          <div>
            <span className="text-slate-500 font-medium">Active GSTIN: </span>
            <span className="font-mono font-bold text-slate-900">{profile.gstin || 'Not Configured'}</span>
          </div>
          <div>
            <span className="text-slate-500 font-medium">Legal Name: </span>
            <span className="font-semibold text-slate-900">{profile.legal_name || '—'}</span>
          </div>
        </div>

        {/* Return Type Selector */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-700">Select Return Type for Export</label>
          <div className="grid grid-cols-2 gap-2">
            {(['GSTR1', 'IFF', 'GSTR3B', 'GSTR9'] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setReturnType(type)}
                className={`p-2.5 text-xs font-semibold rounded-xl border text-left transition-all cursor-pointer ${
                  returnType === type
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span>{type === 'GSTR1' ? 'GSTR-1 Outward Supplies' : type === 'IFF' ? 'IFF (QRMP Month 1/2)' : type === 'GSTR3B' ? 'GSTR-3B Monthly Return' : 'GSTR-9 Annual Return'}</span>
                  {returnType === type && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Period Selector */}
        {returnType !== 'GSTR9' ? (
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">Filing Period (MMYYYY)</label>
            <input
              type="text"
              value={fp}
              onChange={(e) => setFp(e.target.value)}
              placeholder="e.g. 042026"
              maxLength={6}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <span className="text-[11px] text-slate-500">Format: 2-digit month + 4-digit year (e.g. 042026 for April 2026)</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">Financial Year (YYYY-YY)</label>
            <select
              value={fy}
              onChange={(e) => setFy(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
            >
              <option value="2026-27">FY 2026-27</option>
              <option value="2025-26">FY 2025-26</option>
              <option value="2024-25">FY 2024-25</option>
              <option value="2023-24">FY 2023-24</option>
            </select>
          </div>
        )}

        {error && (
          <div className="p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="p-3 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{successMessage}</span>
          </div>
        )}

        {/* Footer Actions */}
        <div className="pt-2 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            disabled={exporting || !profile.gstin}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl shadow-md cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-indigo-300" aria-hidden="true" />
            <span>{exporting ? 'Generating JSON...' : `Export ${returnType} Offline JSON`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
