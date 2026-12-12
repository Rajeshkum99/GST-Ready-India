import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import {
  computeGstinCheckDigit,
  isValidGstin,
  normalizeInum,
  validateInvoice,
  type InvoiceDirection,
  type InvoiceDocType,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type ReverseChargeFlag,
  type ValidationResult,
} from '../../server/tax_engine/validators.ts';
import { formatInr } from '../../server/tax_engine/paise.ts';
import { authFetch } from '../lib/firebase.ts';
import type { GstinProfile } from '../types/gst.ts';

interface TaxRuleTesterProps {
  profile: GstinProfile;
  isSignedIn: boolean;
}

function makeSampleCounterpartyGstin(stateCode: string): string {
  const prefix = `${stateCode}AAACN1234F1Z`;
  return `${prefix}${computeGstinCheckDigit(prefix)}`;
}

type PresetId =
  | 'valid_intra'
  | 'valid_inter'
  | 'bad_gstin'
  | 'pos_mismatch'
  | 'paise_drift'
  | 'short_hsn';

function buildPreset(
  presetId: PresetId,
  profile: GstinProfile,
): { header: InvoiceHeaderInput; lines: InvoiceLineInput[] } {
  const stateCode = profile.state_code || '07';
  const supplierGstin = profile.gstin || makeSampleCounterpartyGstin(stateCode);
  const intraBuyer = makeSampleCounterpartyGstin(stateCode);
  const interState = stateCode === '27' ? '07' : '27';
  const interBuyer = makeSampleCounterpartyGstin(interState);
  const validHsn = profile.aato_band === 'ABOVE_5CR' ? '901600' : '9016';

  const baseHeader: InvoiceHeaderInput = {
    doc_type: 'TAX_INVOICE',
    direction: 'OUTWARD',
    fy: '2026-27',
    supplier_gstin: supplierGstin,
    recipient_gstin: intraBuyer,
    inum: 'INV/26-27/0042',
    idt: '2026-04-18',
    pos: stateCode,
    rchrg: 'N',
    val: '11800.00',
  };

  const baseIntraLine: InvoiceLineInput = {
    description: 'Analytical Balance Calibration Kit',
    hsn: validHsn,
    uqc: 'NOS',
    qty: '1.000',
    rate: '18.00',
    txval: '10000.00',
    iamt: '0.00',
    camt: '900.00',
    samt: '900.00',
    csamt: '0.00',
  };

  switch (presetId) {
    case 'valid_intra':
      return { header: baseHeader, lines: [baseIntraLine] };
    case 'valid_inter':
      return {
        header: {
          ...baseHeader,
          recipient_gstin: interBuyer,
          pos: interState,
          inum: 'INV/26-27/0043',
        },
        lines: [
          {
            ...baseIntraLine,
            iamt: '1800.00',
            camt: '0.00',
            samt: '0.00',
          },
        ],
      };
    case 'bad_gstin': {
      const lastChar = intraBuyer[14];
      const badChar = lastChar === '9' ? '8' : '9';
      return {
        header: {
          ...baseHeader,
          recipient_gstin: `${intraBuyer.slice(0, 14)}${badChar}`,
        },
        lines: [baseIntraLine],
      };
    }
    case 'pos_mismatch':
      return {
        header: {
          ...baseHeader,
          recipient_gstin: interBuyer,
          pos: interState,
        },
        lines: [baseIntraLine],
      };
    case 'paise_drift':
      return {
        header: {
          ...baseHeader,
          val: '11800.02',
        },
        lines: [baseIntraLine],
      };
    case 'short_hsn':
      return {
        header: baseHeader,
        lines: [
          {
            ...baseIntraLine,
            hsn: profile.aato_band === 'ABOVE_5CR' ? '9016' : '901',
          },
        ],
      };
  }
}

export function TaxRuleTester({ profile, isSignedIn }: TaxRuleTesterProps) {
  const [header, setHeader] = useState<InvoiceHeaderInput>(() => buildPreset('valid_intra', profile).header);
  const [lines, setLines] = useState<InvoiceLineInput[]>(() => buildPreset('valid_intra', profile).lines);
  const [activePreset, setActivePreset] = useState<PresetId>('valid_intra');

  const [gstinProbe, setGstinProbe] = useState(
    profile.gstin || makeSampleCounterpartyGstin(profile.state_code || '07'),
  );
  const [inumProbe, setInumProbe] = useState(' inv-26/27/00042 ');

  const effectiveProfile: GstinProfile = profile.gstin
    ? profile
    : { ...profile, gstin: makeSampleCounterpartyGstin(profile.state_code || '07') };

  const [result, setResult] = useState<ValidationResult>(() =>
    validateInvoice(header, lines, effectiveProfile),
  );
  const [verificationSource, setVerificationSource] = useState<'local' | 'server'>('local');
  const [isValidating, setIsValidating] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    const preset = buildPreset(activePreset, profile);
    setHeader(preset.header);
    setLines(preset.lines);
    setGstinProbe(profile.gstin || makeSampleCounterpartyGstin(profile.state_code || '07'));
  }, [profile.gstin, profile.state_code, profile.aato_band]);

  const runValidation = async (
    nextHeader: InvoiceHeaderInput,
    nextLines: InvoiceLineInput[],
  ) => {
    setServerError(null);
    if (!isSignedIn) {
      setResult(validateInvoice(nextHeader, nextLines, effectiveProfile));
      setVerificationSource('local');
      return;
    }

    setIsValidating(true);
    try {
      const response = await authFetch('/api/tax-engine/validate', {
        method: 'POST',
        body: JSON.stringify({
          invoice: nextHeader,
          lines: nextLines,
          profile: effectiveProfile,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Server validation failed');
      }
      setResult({
        valid: data.valid,
        issues: data.issues,
        summary: data.summary,
      });
      setVerificationSource('server');
    } catch (err: unknown) {
      setResult(validateInvoice(nextHeader, nextLines, effectiveProfile));
      setVerificationSource('local');
      setServerError(err instanceof Error ? err.message : 'Unable to reach server tax engine.');
    } finally {
      setIsValidating(false);
    }
  };

  useEffect(() => {
    void runValidation(header, lines);
  }, [header, lines, profile, isSignedIn]);

  const applyPreset = (presetId: PresetId) => {
    setActivePreset(presetId);
    const preset = buildPreset(presetId, profile);
    setHeader(preset.header);
    setLines(preset.lines);
  };

  const updateLine = (index: number, patch: Partial<InvoiceLineInput>) => {
    setLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  };

  const addLine = () => {
    setLines((prev) => [
      ...prev,
      {
        description: 'Additional Line Item',
        hsn: profile.aato_band === 'ABOVE_5CR' ? '901600' : '9016',
        uqc: 'NOS',
        qty: '1.000',
        rate: '18.00',
        txval: '0.00',
        iamt: '0.00',
        camt: '0.00',
        samt: '0.00',
        csamt: '0.00',
      },
    ]);
  };

  const removeLine = (index: number) => {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  };

  const gstinProbeClean = gstinProbe.trim().toUpperCase();
  const gstinProbeValid = isValidGstin(gstinProbeClean);
  const normalizedProbe = normalizeInum(inumProbe);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Interactive Tax Rule Tester
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Pure TypeScript GST rules · Integer paise arithmetic ·{' '}
            {profile.gstin ? `Active profile ${profile.gstin}` : 'No company configured (sample GSTIN active)'}
          </p>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          {isValidating
            ? 'Checking...'
            : verificationSource === 'server'
              ? 'Verified via Server Engine'
              : 'Local Pure Engine Preview'}
        </div>
      </div>

      {/* Quick GSTIN Checksum + Invoice Number Normalizer */}
      <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/40">
        <div className="px-6 py-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="gstin-probe" className="text-xs font-medium text-slate-700">
              GSTIN Format & Mod-36 Check Digit Probe
            </label>
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium ${
                gstinProbeValid ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {gstinProbeValid ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Valid GSTIN
                </>
              ) : (
                <>
                  <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  Invalid GSTIN
                </>
              )}
            </span>
          </div>
          <input
            id="gstin-probe"
            type="text"
            value={gstinProbe}
            onChange={(e) => setGstinProbe(e.target.value)}
            maxLength={15}
            className="w-full px-3 py-2 text-sm font-mono uppercase bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
            placeholder="27AAACB2894G1ZN"
          />
        </div>

        <div className="px-6 py-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="inum-probe" className="text-xs font-medium text-slate-700">
              Invoice Number Matching Key (Printed Value Preserved)
            </label>
            <span className="text-xs font-mono text-slate-600 tabular-nums">
              Match Key: <strong className="text-slate-900">{normalizedProbe || '—'}</strong>
            </span>
          </div>
          <input
            id="inum-probe"
            type="text"
            value={inumProbe}
            onChange={(e) => setInumProbe(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
            placeholder="INV-0042/26-27"
          />
        </div>
      </div>

      {/* Scenario Presets */}
      <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2 bg-white">
        <span className="text-xs font-medium text-slate-500 mr-1">Scenarios:</span>
        {(
          [
            ['valid_intra', 'Valid Intra-State'],
            ['valid_inter', 'Valid Inter-State'],
            ['bad_gstin', 'Bad Check Digit'],
            ['pos_mismatch', 'POS Split Mismatch'],
            ['paise_drift', '>1 Paisa Drift'],
            ['short_hsn', 'Short HSN'],
          ] as [PresetId, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => applyPreset(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activePreset === id
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Invoice Header Inputs */}
      <div className="px-6 py-5 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Direction</span>
          <select
            value={header.direction}
            onChange={(e) =>
              setHeader((h) => ({ ...h, direction: e.target.value as InvoiceDirection }))
            }
            className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          >
            <option value="OUTWARD">OUTWARD</option>
            <option value="INWARD">INWARD</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Doc Type</span>
          <select
            value={header.doc_type}
            onChange={(e) =>
              setHeader((h) => ({ ...h, doc_type: e.target.value as InvoiceDocType }))
            }
            className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          >
            <option value="TAX_INVOICE">TAX_INVOICE</option>
            <option value="BILL_OF_SUPPLY">BILL_OF_SUPPLY</option>
            <option value="CREDIT_NOTE">CREDIT_NOTE</option>
            <option value="DEBIT_NOTE">DEBIT_NOTE</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Supplier GSTIN</span>
          <input
            type="text"
            value={header.supplier_gstin}
            maxLength={15}
            onChange={(e) =>
              setHeader((h) => ({ ...h, supplier_gstin: e.target.value.toUpperCase() }))
            }
            className="w-full px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Recipient GSTIN</span>
          <input
            type="text"
            value={header.recipient_gstin ?? ''}
            maxLength={15}
            onChange={(e) =>
              setHeader((h) => ({ ...h, recipient_gstin: e.target.value.toUpperCase() }))
            }
            placeholder="Optional for B2C"
            className="w-full px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Printed Invoice No.</span>
          <input
            type="text"
            value={header.inum}
            onChange={(e) => setHeader((h) => ({ ...h, inum: e.target.value }))}
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Invoice Date</span>
          <input
            type="date"
            value={header.idt}
            onChange={(e) => setHeader((h) => ({ ...h, idt: e.target.value }))}
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Place of Supply (POS)</span>
          <input
            type="text"
            value={header.pos}
            maxLength={2}
            onChange={(e) => setHeader((h) => ({ ...h, pos: e.target.value }))}
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Reverse Charge</span>
          <select
            value={header.rchrg}
            onChange={(e) =>
              setHeader((h) => ({ ...h, rchrg: e.target.value as ReverseChargeFlag }))
            }
            className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          >
            <option value="N">N (Regular)</option>
            <option value="Y">Y (Reverse Charge)</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Financial Year</span>
          <input
            type="text"
            value={header.fy}
            maxLength={7}
            onChange={(e) => setHeader((h) => ({ ...h, fy: e.target.value }))}
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs font-medium text-slate-600">Declared Invoice Val (₹)</span>
          <input
            type="text"
            value={header.val}
            onChange={(e) => setHeader((h) => ({ ...h, val: e.target.value }))}
            className="w-full px-3 py-2 text-xs font-mono tabular-nums text-right bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-slate-400"
          />
        </label>
      </div>

      {/* Line Items Table */}
      <div className="overflow-x-auto border-b border-slate-200">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
              <th className="px-4 py-2.5">Description</th>
              <th className="px-3 py-2.5 w-28">HSN (min {result.summary.requiredHsnDigits})</th>
              <th className="px-3 py-2.5 text-right w-32">Taxable (₹)</th>
              <th className="px-3 py-2.5 text-right w-28">IGST (₹)</th>
              <th className="px-3 py-2.5 text-right w-28">CGST (₹)</th>
              <th className="px-3 py-2.5 text-right w-28">SGST (₹)</th>
              <th className="px-3 py-2.5 text-right w-24">Cess (₹)</th>
              <th className="px-3 py-2.5 text-right w-14">Row</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-xs">
            {lines.map((line, idx) => (
              <tr key={idx} className="hover:bg-slate-50/50">
                <td className="px-4 py-2">
                  <input
                    type="text"
                    value={line.description ?? ''}
                    onChange={(e) => updateLine(idx, { description: e.target.value })}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.hsn}
                    onChange={(e) => updateLine(idx, { hsn: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.txval}
                    onChange={(e) => updateLine(idx, { txval: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.iamt}
                    onChange={(e) => updateLine(idx, { iamt: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.camt}
                    onChange={(e) => updateLine(idx, { camt: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.samt}
                    onChange={(e) => updateLine(idx, { samt: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={line.csamt ?? '0.00'}
                    onChange={(e) => updateLine(idx, { csamt: e.target.value })}
                    className="w-full px-2.5 py-1.5 font-mono tabular-nums text-right bg-white border border-slate-200 rounded text-slate-900 focus:outline-none focus:border-slate-400"
                  />
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => removeLine(idx)}
                    disabled={lines.length <= 1}
                    aria-label={`Remove line ${idx + 1}`}
                    className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="px-6 py-3 border-b border-slate-200 bg-slate-50/40 flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={addLine}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Add Line Item
        </button>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-600">
          <span>Taxable {formatInr(result.summary.taxablePaise)}</span>
          <span>IGST {formatInr(result.summary.igstPaise)}</span>
          <span>CGST {formatInr(result.summary.cgstPaise)}</span>
          <span>SGST {formatInr(result.summary.sgstPaise)}</span>
          <span>Cess {formatInr(result.summary.cessPaise)}</span>
          <span className="text-slate-900 font-semibold">
            Computed {formatInr(result.summary.computedValPaise)}
          </span>
          <span>Delta {result.summary.diffPaise} paise</span>
        </div>
      </div>

      {/* Deterministic Validation Result */}
      <div className="px-6 py-4 space-y-3">
        {serverError && (
          <div className="px-4 py-2.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md">
            Server validation note: {serverError}
          </div>
        )}

        <div
          className={`flex items-start justify-between gap-4 px-4 py-3 border rounded-md ${
            result.valid
              ? 'bg-emerald-50/60 border-emerald-200 text-emerald-900'
              : 'bg-red-50/60 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {result.valid ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" aria-hidden="true" />
            )}
            <div className="space-y-1">
              <div className="text-sm font-semibold">
                {result.valid
                  ? 'Approved — All GST Validation Gates Passed'
                  : `Blocked — ${result.issues.length} Validation ${result.issues.length === 1 ? 'Issue' : 'Issues'} Found`}
              </div>
              <div className="text-xs font-mono tabular-nums opacity-90">
                Match Key: {result.summary.normalizedInum} · Min HSN Digits: {result.summary.requiredHsnDigits} · Declared {formatInr(result.summary.declaredValPaise)} vs Computed {formatInr(result.summary.computedValPaise)}
              </div>
            </div>
          </div>
        </div>

        {!result.valid && (
          <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md overflow-hidden">
            {result.issues.map((issue, idx) => (
              <li key={`${issue.code}-${idx}`} className="px-4 py-2.5 bg-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs">
                <span className="text-slate-900 font-medium">{issue.message}</span>
                <span className="font-mono text-red-700 shrink-0">
                  {issue.code} · {issue.field}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
