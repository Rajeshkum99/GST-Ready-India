import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  KeyRound,
  ShieldCheck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import {
  computeSection50InterestAndLateFee,
  defaultTurnoverSlabForAato,
  extractTaxHeadsFromTable6,
} from '../../server/tax_engine/section50Interest.ts';
import type {
  GstinProfile,
  Gstr3bSignatureEnvelope,
  Gstr3bSigningMethod,
  Gstr3bSummaryResult,
} from '../types/gst.ts';

interface Gstr3bFilingModalProps {
  profile: GstinProfile;
  fp: string;
  gstr3bSummary: Gstr3bSummaryResult;
  existingEnvelope?: Gstr3bSignatureEnvelope | null;
  onClose: () => void;
  onFiled: (envelope: Gstr3bSignatureEnvelope) => Promise<void>;
  onDownloadReceipt: (envelope: Gstr3bSignatureEnvelope) => void;
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export function Gstr3bFilingModal({
  profile,
  fp,
  gstr3bSummary,
  existingEnvelope,
  onClose,
  onFiled,
  onDownloadReceipt,
}: Gstr3bFilingModalProps) {
  const embeddedPan =
    profile.gstin.length === 15 ? profile.gstin.slice(2, 12).toUpperCase() : '';

  const [step, setStep] = useState<1 | 2 | 3>(existingEnvelope ? 3 : 1);
  const [nilConfirmed, setNilConfirmed] = useState(false);

  const [signingMethod, setSigningMethod] = useState<Gstr3bSigningMethod>('DSC');
  const [signatoryName, setSignatoryName] = useState('Authorized Signatory');
  const [signatoryPan, setSignatoryPan] = useState(embeddedPan);
  const [dscSerial, setDscSerial] = useState(`DSC-${profile.state_code}2026-SIM01`);
  const [generatedSandboxOtp, setGeneratedSandboxOtp] = useState<string | null>(null);
  const [evcOtp, setEvcOtp] = useState('');
  const [declarationChecked, setDeclarationChecked] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filedEnvelope, setFiledEnvelope] = useState<Gstr3bSignatureEnvelope | null>(
    existingEnvelope ?? null,
  );

  const isNilReturn =
    gstr3bSummary.totals.outwardTaxablePaise === 0 &&
    gstr3bSummary.totals.outwardTaxPaise === 0 &&
    gstr3bSummary.totals.rcmTaxPaise === 0 &&
    gstr3bSummary.totals.eligibleItcPaise === 0;

  const grossLiabilityPaise =
    gstr3bSummary.totals.outwardTaxPaise + gstr3bSummary.totals.rcmTaxPaise;

  const sec50Check = useMemo(() => {
    try {
      const heads = extractTaxHeadsFromTable6(gstr3bSummary.table6);
      return computeSection50InterestAndLateFee({
        fp,
        filingScheme: gstr3bSummary.filingScheme ?? profile.filing_scheme,
        stateCode: profile.state_code || '07',
        filingDate: new Date().toISOString().slice(0, 10),
        interestBasis: 'NET_CASH_SEC50_PROVISO',
        netCashHeadsPaise: heads.netCashHeadsPaise,
        grossLiabilityHeadsPaise: heads.grossLiabilityHeadsPaise,
        isNilReturn,
        turnoverSlab: defaultTurnoverSlabForAato(profile.aato_band),
      });
    } catch {
      return null;
    }
  }, [fp, gstr3bSummary, profile.filing_scheme, profile.state_code, profile.aato_band, isNilReturn]);

  const handleGenerateSandboxOtp = () => {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    setGeneratedSandboxOtp(code);
    setEvcOtp(code);
    setError(null);
  };

  const handleSubmitFiling = async () => {
    setError(null);
    if (signatoryName.trim().length < 2) {
      setError('Enter authorized signatory name (at least 2 characters).');
      return;
    }
    if (!PAN_REGEX.test(signatoryPan.trim().toUpperCase())) {
      setError('Enter a valid 10-character PAN (e.g. ABCDE1234F).');
      return;
    }
    if (signingMethod === 'DSC' && dscSerial.trim().length < 6) {
      setError('DSC token serial must be at least 6 characters.');
      return;
    }
    if (signingMethod === 'EVC' && !/^[0-9]{6}$/.test(evcOtp.trim())) {
      setError('Enter or generate a 6-digit sandbox EVC OTP.');
      return;
    }
    if (!declarationChecked) {
      setError('Confirm the statutory verification declaration before signing.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await authFetch('/api/period/file-gstr3b', {
        method: 'POST',
        body: JSON.stringify({
          gstin: profile.gstin,
          fp,
          signing_method: signingMethod,
          signatory_name: signatoryName.trim(),
          signatory_pan: signatoryPan.trim().toUpperCase(),
          dsc_serial: signingMethod === 'DSC' ? dscSerial.trim().toUpperCase() : undefined,
          evc_otp: signingMethod === 'EVC' ? evcOtp.trim() : undefined,
          nil_return_confirmed: isNilReturn ? nilConfirmed : true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Simulated GSTR-3B filing failed.');
      }
      const env = data.envelope as Gstr3bSignatureEnvelope;
      setFiledEnvelope(env);
      setStep(3);
      await onFiled(env);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to complete GSTR-3B filing simulation.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Electronic GSTR-3B Filing and Digital Signature Simulation"
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full shadow-xl overflow-hidden my-auto">
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-mono uppercase tracking-wider text-amber-800 font-semibold">
              Electronic Filing Sandbox · Local Digital Signature Simulation
            </div>
            <h2 className="text-base font-bold text-slate-900 mt-0.5">
              GSTR-3B Electronic Filing &amp; Signing ({profile.gstin} · {fp})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filing dialog"
            className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="grid grid-cols-3 border-b border-slate-200 text-xs font-medium bg-white">
          {[
            { num: 1, label: '1. Liability & Cash Offset' },
            { num: 2, label: '2. Sign via DSC / EVC' },
            { num: 3, label: '3. ARN Receipt' },
          ].map((item) => (
            <div
              key={item.num}
              className={`px-4 py-2.5 border-r last:border-r-0 border-slate-200 ${
                step === item.num
                  ? 'bg-slate-900 text-white'
                  : step > item.num
                    ? 'bg-emerald-50 text-emerald-900'
                    : 'text-slate-500'
              }`}
            >
              {item.label}
            </div>
          ))}
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {error && (
            <div className="px-4 py-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Verify computed Table 3.1 liability, Table 4 eligible ITC, and Table 6.1 Rule 88A cash offset before proceeding to cryptographic signature simulation. Records are persisted in Cloud SQL (<span className="font-mono">filed_returns</span> &amp; <span className="font-mono">audit_events</span>) without transmitting to the live GSTN portal.
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 border border-slate-200 rounded-md p-4 bg-slate-50/70 text-xs">
                <div>
                  <div className="text-slate-500">Outward Tax (3.1a)</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                    {formatInr(gstr3bSummary.totals.outwardTaxPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">RCM Tax (3.1d)</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                    {formatInr(gstr3bSummary.totals.rcmTaxPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Gross Liability</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                    {formatInr(grossLiabilityPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Eligible ITC (4C)</div>
                  <div className="font-mono tabular-nums font-semibold text-emerald-800 mt-0.5">
                    {formatInr(gstr3bSummary.totals.eligibleItcPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">ITC Utilized (Rule 88A)</div>
                  <div className="font-mono tabular-nums font-semibold text-emerald-800 mt-0.5">
                    {formatInr(gstr3bSummary.totals.itcUtilizedPaise)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Net Cash Payable (PMT-06)</div>
                  <div className="font-mono tabular-nums font-bold text-slate-900 mt-0.5">
                    {formatInr(gstr3bSummary.totals.cashPayablePaise)}
                  </div>
                </div>
              </div>

              {sec50Check && (
                <div
                  className={`px-4 py-3 text-xs rounded-md border ${
                    sec50Check.isDelayed
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  }`}
                >
                  {sec50Check.isDelayed ? (
                    <div className="space-y-1">
                      <div className="font-semibold">
                        Delayed Filing Check ({sec50Check.delayDays} day{sec50Check.delayDays === 1 ? '' : 's'} past statutory due date {sec50Check.effectiveDueDate}):
                      </div>
                      <div className="font-mono tabular-nums">
                        Sec 50 Interest (18% Net Cash): {formatInr(sec50Check.totalInterestPaise)} · Sec 47 Late Fee: {formatInr(sec50Check.lateFee.totalLateFeePaise)} ({formatInr(sec50Check.lateFee.cgstLateFeePaise)} CGST + {formatInr(sec50Check.lateFee.sgstLateFeePaise)} SGST)
                      </div>
                    </div>
                  ) : (
                    <div>
                      On-Time Check: Filing before statutory GSTR-3B due date ({sec50Check.effectiveDueDate}). Section 50 Interest: ₹0.00 · Section 47 Late Fee: ₹0.00.
                    </div>
                  )}
                </div>
              )}

              {gstr3bSummary.table4.heldItc.totalTaxPaise > 0 && (
                <div className="px-4 py-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md">
                  Advisory: {formatInr(gstr3bSummary.table4.heldItc.totalTaxPaise)} of inward ITC is currently in <span className="font-mono">HOLD</span> status pending GSTR-2B reconciliation and is excluded from Table 4(C).
                </div>
              )}

              {isNilReturn && (
                <label className="flex items-start gap-2.5 p-3 border border-slate-200 rounded-md bg-slate-50 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nilConfirmed}
                    onChange={(e) => setNilConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    No approved outward supplies, RCM liability, or eligible ITC were recorded for{' '}
                    <span className="font-mono">{fp}</span>. I confirm filing this as a{' '}
                    <strong>Nil GSTR-3B Return</strong>.
                  </span>
                </label>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isNilReturn && !nilConfirmed}
                  onClick={() => {
                    setError(null);
                    setStep(2);
                  }}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  Proceed to Digital Signature
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-slate-700">
                    Authorized Signatory Name
                  </span>
                  <input
                    type="text"
                    value={signatoryName}
                    onChange={(e) => setSignatoryName(e.target.value)}
                    placeholder="Full legal name"
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-xs font-medium text-slate-700">
                    Signatory PAN (10-char)
                  </span>
                  <input
                    type="text"
                    maxLength={10}
                    value={signatoryPan}
                    onChange={(e) => setSignatoryPan(e.target.value.toUpperCase())}
                    placeholder="ABCDE1234F"
                    className="w-full px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </label>
              </div>

              {/* Signing Method Selector */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-slate-700">
                  Digital Signature Verification Mode (Simulation)
                </span>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setSigningMethod('DSC')}
                    className={`p-3 text-left border rounded-md transition-colors cursor-pointer ${
                      signingMethod === 'DSC'
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      DSC (Class-3 Token Sim)
                    </div>
                    <div
                      className={`text-[11px] mt-1 ${
                        signingMethod === 'DSC' ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      SHA-256 PKCS#7 digest simulation with USB token serial.
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSigningMethod('EVC')}
                    className={`p-3 text-left border rounded-md transition-colors cursor-pointer ${
                      signingMethod === 'EVC'
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5" />
                      EVC (OTP Simulation)
                    </div>
                    <div
                      className={`text-[11px] mt-1 ${
                        signingMethod === 'EVC' ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      Electronic Verification Code with 6-digit sandbox OTP.
                    </div>
                  </button>
                </div>
              </div>

              {signingMethod === 'DSC' ? (
                <div className="p-4 border border-slate-200 rounded-md bg-slate-50 space-y-2">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      USB Token / Certificate Serial Number
                    </span>
                    <input
                      type="text"
                      value={dscSerial}
                      onChange={(e) => setDscSerial(e.target.value.toUpperCase())}
                      className="w-full px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
                    />
                  </label>
                  <p className="text-[11px] text-slate-500">
                    Simulates emSigner / PKCS#7 SHA-256 signing over the canonical GSTR-3B JSON payload.
                  </p>
                </div>
              ) : (
                <div className="p-4 border border-slate-200 rounded-md bg-slate-50 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700">
                      6-Digit Sandbox EVC OTP
                    </span>
                    <button
                      type="button"
                      onClick={handleGenerateSandboxOtp}
                      className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded hover:bg-slate-100 cursor-pointer"
                    >
                      Generate Sandbox EVC OTP
                    </button>
                  </div>
                  {generatedSandboxOtp && (
                    <div className="text-xs font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
                      Sandbox OTP generated: <strong>{generatedSandboxOtp}</strong> (no external SMS sent)
                    </div>
                  )}
                  <input
                    type="text"
                    maxLength={6}
                    value={evcOtp}
                    onChange={(e) => setEvcOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter 6-digit EVC OTP"
                    className="w-full px-3 py-2 text-xs font-mono tracking-widest bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </div>
              )}

              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={declarationChecked}
                  onChange={(e) => setDeclarationChecked(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I verify that the particulars in this GSTR-3B return for{' '}
                  <span className="font-mono font-medium">{profile.gstin}</span> ({fp}) are true and authorize recording the simulated digital signature and ARN in Cloud SQL.
                </span>
              </label>

              <div className="flex items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitFiling()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {submitting
                    ? 'Signing & Recording...'
                    : `Sign with ${signingMethod} & File GSTR-3B`}
                </button>
              </div>
            </div>
          )}

          {step === 3 && filedEnvelope && (
            <div className="space-y-4">
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-md flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <div className="font-semibold text-emerald-950">
                    Simulated GSTR-3B Return Filed &amp; Digitally Signed
                  </div>
                  <div className="font-mono text-emerald-900">
                    ARN: <strong>{filedEnvelope.arn}</strong>
                  </div>
                  <div className="text-emerald-800">
                    Persisted in Cloud SQL <span className="font-mono">filed_returns</span> and logged to the append-only <span className="font-mono">audit_events</span> table.
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-md divide-y divide-slate-200 text-xs">
                <div className="px-4 py-2.5 flex justify-between gap-4">
                  <span className="text-slate-500">Filing Mode</span>
                  <span className="font-mono font-medium text-slate-900">
                    {filedEnvelope.filingMode} ({filedEnvelope.isNilReturn ? 'NIL' : 'REGULAR'})
                  </span>
                </div>
                <div className="px-4 py-2.5 flex justify-between gap-4">
                  <span className="text-slate-500">Filed At</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {new Date(filedEnvelope.filedAt).toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="px-4 py-2.5 flex justify-between gap-4">
                  <span className="text-slate-500">Signatory &amp; PAN</span>
                  <span className="font-mono text-slate-900">
                    {filedEnvelope.signing.signatoryName} ({filedEnvelope.signing.signatoryPan})
                  </span>
                </div>
                <div className="px-4 py-2.5 flex justify-between gap-4">
                  <span className="text-slate-500">Signature Method</span>
                  <span className="font-mono text-slate-900">
                    {filedEnvelope.signing.method} · {filedEnvelope.signing.algorithm} (
                    {filedEnvelope.signing.credentialRef})
                  </span>
                </div>
                <div className="px-4 py-2.5 flex justify-between gap-4">
                  <span className="text-slate-500">Net Cash Paid (Sim)</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {formatInr(filedEnvelope.liabilitySnapshot.netCashPayablePaise)}
                  </span>
                </div>
                <div className="px-4 py-2.5 space-y-1">
                  <div className="text-slate-500">Payload SHA-256 Digest</div>
                  <div className="font-mono text-[11px] text-slate-800 break-all">
                    {filedEnvelope.signing.payloadSha256}
                  </div>
                </div>
                <div className="px-4 py-2.5 space-y-1">
                  <div className="text-slate-500">Simulated Cryptographic Signature</div>
                  <div className="font-mono text-[11px] text-slate-800 break-all">
                    {filedEnvelope.signing.signatureHex}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => onDownloadReceipt(filedEnvelope)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Signed ARN Receipt JSON
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
