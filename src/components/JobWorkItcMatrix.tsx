import { useState, useEffect } from 'react';
import {
  Briefcase,
  CheckCircle2,
  Clock,
  Download,
  Plus,
  RefreshCw,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import { formatInr } from '../../server/tax_engine/paise.ts';
import type { GstinProfile } from '../types/gst.ts';

interface JobWorkRecord {
  id: string;
  challanNo: string;
  challanDate: string;
  jobWorkerGstin: string;
  jobWorkerName: string;
  description: string;
  hsn: string;
  qtySent: number;
  qtyReceived: number;
  taxableValuePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  status: 'PENDING_RETURN' | 'RECEIVED_BACK' | 'EXPIRED_LIMIT';
  itc04Quarter: string;
}

interface Itc02TransferRecord {
  id: string;
  transfereeGstin: string;
  transfereeName: string;
  transferDate: string;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  status: 'FILED_ITC02' | 'DRAFT';
}

interface JobWorkItcMatrixProps {
  profile: GstinProfile;
  isSignedIn: boolean;
}

export function JobWorkItcMatrix({ profile, isSignedIn }: JobWorkItcMatrixProps) {
  const [activeTab, setActiveTab] = useState<'itc04' | 'itc02'>('itc04');
  const [challans, setChallans] = useState<JobWorkRecord[]>([
    {
      id: 'jw-1',
      challanNo: 'CH-2026-001',
      challanDate: '2026-04-12',
      jobWorkerGstin: '27AABCT1234F1Z5',
      jobWorkerName: 'Precision Engineering Jobworks Mumbai',
      description: 'Machining raw steel castings',
      hsn: '998881',
      qtySent: 1000,
      qtyReceived: 950,
      taxableValuePaise: 50000000, // ₹5,00,000
      igstPaise: 0,
      cgstPaise: 4500000, // ₹45,000
      sgstPaise: 4500000, // ₹45,000
      status: 'PENDING_RETURN',
      itc04Quarter: 'Q1-2026-27',
    },
    {
      id: 'jw-2',
      challanNo: 'CH-2026-002',
      challanDate: '2026-04-20',
      jobWorkerGstin: '07AAACS5678G1Z2',
      jobWorkerName: 'Delhi Electroplating Works',
      description: 'Zinc electroplating on copper busbars',
      hsn: '998898',
      qtySent: 500,
      qtyReceived: 500,
      taxableValuePaise: 25000000, // ₹2,50,000
      igstPaise: 4500000, // ₹45,000
      cgstPaise: 0,
      sgstPaise: 0,
      status: 'RECEIVED_BACK',
      itc04Quarter: 'Q1-2026-27',
    },
  ]);

  const [transfers, setTransfers] = useState<Itc02TransferRecord[]>([
    {
      id: 'tr-1',
      transfereeGstin: '29AABCS9999K1ZO',
      transfereeName: 'Acme Technologies Bengaluru Div-2',
      transferDate: '2026-05-10',
      igstPaise: 12500000, // ₹1,25,000
      cgstPaise: 5000000, // ₹50,000
      sgstPaise: 5000000, // ₹50,000
      cessPaise: 0,
      status: 'FILED_ITC02',
    },
  ]);

  const [showAddChallanModal, setShowAddChallanModal] = useState(false);
  const [showAddTransferModal, setShowAddTransferModal] = useState(false);

  // New challan form state
  const [newChallanNo, setNewChallanNo] = useState('CH-2026-003');
  const [newChallanDate, setNewChallanDate] = useState('2026-05-15');
  const [newGstin, setNewGstin] = useState('33AABCT9999H1Z1');
  const [newName, setNewName] = useState('Chennai Precision Tooling');
  const [newDesc, setNewDesc] = useState('Stamping and press work');
  const [newHsn, setNewHsn] = useState('9988');
  const [newQty, setNewQty] = useState('300');
  const [newValRupees, setNewValRupees] = useState('150000');

  const handleAddChallan = (e: React.FormEvent) => {
    e.preventDefault();
    const valPaise = Math.round(Number(newValRupees || 0) * 100);
    const taxPaise = Math.round(valPaise * 0.18);
    const newItem: JobWorkRecord = {
      id: `jw-${Date.now()}`,
      challanNo: newChallanNo.trim(),
      challanDate: newChallanDate,
      jobWorkerGstin: newGstin.trim().toUpperCase(),
      jobWorkerName: newName.trim(),
      description: newDesc.trim(),
      hsn: newHsn.trim(),
      qtySent: Number(newQty) || 100,
      qtyReceived: 0,
      taxableValuePaise: valPaise,
      igstPaise: taxPaise,
      cgstPaise: 0,
      sgstPaise: 0,
      status: 'PENDING_RETURN',
      itc04Quarter: 'Q1-2026-27',
    };
    setChallans([newItem, ...challans]);
    setShowAddChallanModal(false);
  };

  const handleExportJson = () => {
    const payload = {
      gstin: profile.gstin,
      legalName: profile.legal_name,
      itc04JobWorkChallans: challans,
      itc02CreditTransfers: transfers,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ITC02_ITC04_Matrix_${profile.gstin}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Tabs */}
      <div className="bg-white/9ontal backdrop-blur-xl border border-slate-200/80 rounded-xl p-6 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-1.5 bg-indigo-600/10 text-indigo-700 rounded-lg">
              <Truck className="w-5 h-5" aria-hidden="true" />
            </span>
            <h2 className="text-lg font-bold text-slate-900 tracking-tight">
              ITC-02 / ITC-04 Job Work & Credit Transfer Tracking Matrix
            </h2>
          </div>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            Monitor quarterly ITC-04 job work challan lifecycle (inputs/capital goods sent & received back within 1/3 years) and ITC-02 merger/amalgamation credit transfers.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shadow-2xs"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export Matrix JSON</span>
          </button>
          {activeTab === 'itc04' ? (
            <button
              type="button"
              onClick={() => setShowAddChallanModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-sm cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Record Challan (ITC-04)</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAddTransferModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shadow-sm cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Record Transfer (ITC-02)</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center p-1 bg-slate-100 rounded-xl border border-slate-200/80 w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('itc04')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
            activeTab === 'itc04'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Truck className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
          <span>ITC-04 Job Work Tracking ({challans.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('itc02')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
            activeTab === 'itc02'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Briefcase className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
          <span>ITC-02 Credit Transfer ({transfers.length})</span>
        </button>
      </div>

      {/* Content tables */}
      {activeTab === 'itc04' ? (
        <div className="bg-white/90 backdrop-blur-xl border border-slate-200/80 rounded-xl overflow-hidden shadow-sm">
          <div className="p-4 bg-slate-50/80 border-b border-slate-200/80 flex items-center justify-between text-xs font-semibold text-slate-700">
            <span>Job Work Challans (Sec 143 Compliance Tracking)</span>
            <span className="font-mono text-[11px] text-slate-500">Statutory Return: Form ITC-04 (Quarterly)</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100/70 text-slate-700 uppercase font-semibold border-b border-slate-200">
                <tr>
                  <th className="p-3.5">Challan Details</th>
                  <th className="p-3.5">Job Worker Details</th>
                  <th className="p-3.5">Item & HSN</th>
                  <th className="p-3.5 text-center">Qty Sent / Recv</th>
                  <th className="p-3.5 text-right">Taxable Value (₹)</th>
                  <th className="p-3.5 text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-800">
                {challans.map((ch) => {
                  const isPending = ch.status === 'PENDING_RETURN';
                  return (
                    <tr key={ch.id} className="hover:bg-slate-50/50">
                      <td className="p-3.5 font-mono">
                        <div className="font-bold text-slate-900">{ch.challanNo}</div>
                        <div className="text-[11px] text-slate-500">{ch.challanDate} · {ch.itc04Quarter}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-slate-900">{ch.jobWorkerName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{ch.jobWorkerGstin}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-medium text-slate-900">{ch.description}</div>
                        <div className="font-mono text-[11px] text-slate-500">HSN: {ch.hsn}</div>
                      </td>
                      <td className="p-3.5 text-center font-mono">
                        <span className="font-semibold text-slate-900">{ch.qtySent}</span>
                        <span className="text-slate-400 mx-1">/</span>
                        <span className="text-emerald-700 font-semibold">{ch.qtyReceived}</span>
                      </td>
                      <td className="p-3.5 text-right font-mono tabular-nums font-semibold">
                        {formatInr(ch.taxableValuePaise)}
                      </td>
                      <td className="p-3.5 text-center">
                        <span
                          className={`inline-block px-2.5 py-1 text-[11px] font-semibold rounded-md border ${
                            isPending
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          }`}
                        >
                          {ch.status === 'PENDING_RETURN' ? 'PENDING RETURN' : 'RECEIVED BACK'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white/90 backdrop-blur-xl border border-slate-200/80 rounded-xl overflow-hidden shadow-sm">
          <div className="p-4 bg-slate-50/80 border-b border-slate-200/80 flex items-center justify-between text-xs font-semibold text-slate-700">
            <span>ITC Transfer on Sale, Merger, Amalgamation or Lease</span>
            <span className="font-mono text-[11px] text-slate-500">Statutory Return: Form ITC-02</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100/70 text-slate-700 uppercase font-semibold border-b border-slate-200">
                <tr>
                  <th className="p-3.5">Transferee Entity</th>
                  <th className="p-3.5">Transfer Date</th>
                  <th className="p-3.5 text-right">IGST Transferred (₹)</th>
                  <th className="p-3.5 text-right">CGST Transferred (₹)</th>
                  <th className="p-3.5 text-right">SGST Transferred (₹)</th>
                  <th className="p-3.5 text-center">Filing Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-800">
                {transfers.map((tr) => (
                  <tr key={tr.id} className="hover:bg-slate-50/50">
                    <td className="p-3.5">
                      <div className="font-semibold text-slate-900">{tr.transfereeName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{tr.transfereeGstin}</div>
                    </td>
                    <td className="p-3.5 font-mono text-slate-700">{tr.transferDate}</td>
                    <td className="p-3.5 text-right font-mono tabular-nums font-semibold">
                      {formatInr(tr.igstPaise)}
                    </td>
                    <td className="p-3.5 text-right font-mono tabular-nums font-semibold">
                      {formatInr(tr.cgstPaise)}
                    </td>
                    <td className="p-3.5 text-right font-mono tabular-nums font-semibold">
                      {formatInr(tr.sgstPaise)}
                    </td>
                    <td className="p-3.5 text-center">
                      <span className="inline-block px-2.5 py-1 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md">
                        {tr.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Challan Modal */}
      {showAddChallanModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md"
        >
          <div className="relative w-full max-w-md bg-white/95 backdrop-blur-2xl border border-white/80 rounded-2xl shadow-2xl p-6 space-y-4 text-slate-900">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Record Job Work Challan (ITC-04)</h3>
              <button
                type="button"
                onClick={() => setShowAddChallanModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddChallan} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Challan Number</label>
                  <input
                    type="text"
                    required
                    value={newChallanNo}
                    onChange={(e) => setNewChallanNo(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Challan Date</label>
                  <input
                    type="date"
                    required
                    value={newChallanDate}
                    onChange={(e) => setNewChallanDate(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Job Worker GSTIN</label>
                <input
                  type="text"
                  required
                  maxLength={15}
                  value={newGstin}
                  onChange={(e) => setNewGstin(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl uppercase"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Job Worker Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description of Goods / Operation</label>
                <input
                  type="text"
                  required
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">HSN Code</label>
                  <input
                    type="text"
                    required
                    value={newHsn}
                    onChange={(e) => setNewHsn(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Qty Sent</label>
                  <input
                    type="number"
                    required
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Taxable Val (₹)</label>
                  <input
                    type="number"
                    required
                    value={newValRupees}
                    onChange={(e) => setNewValRupees(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddChallanModal(false)}
                  className="px-3.5 py-2 font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 shadow-sm cursor-pointer"
                >
                  Save Challan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
