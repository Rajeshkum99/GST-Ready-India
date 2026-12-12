import crypto from 'node:crypto';
import { fromPaise } from './paise.ts';
import { toGstr3bJsonPayload, type Gstr3bSummaryResult } from './gstr3bSummary.ts';
import { isValidGstin } from './validators.ts';
import { isValidFp } from './periodCalendar.ts';

export type Gstr3bSigningMethod = 'DSC' | 'EVC';

export interface Gstr3bFilingSimulationInput {
  summary: Gstr3bSummaryResult;
  signingMethod: Gstr3bSigningMethod;
  signatoryName: string;
  signatoryPan: string;
  dscSerial?: string;
  evcOtp?: string;
  nilReturnConfirmed?: boolean;
  actor: string;
  filedAtIso?: string;
}

export interface Gstr3bSignatureEnvelope {
  simulation: true;
  filingMode: 'SIMULATED_PORTAL_FILING';
  arn: string;
  gstin: string;
  fp: string;
  filedAt: string;
  filedBy: string;
  isNilReturn: boolean;
  signing: {
    method: Gstr3bSigningMethod;
    algorithm: 'SHA256withRSA-SIM' | 'HMAC-SHA256-EVC-SIM';
    signatoryName: string;
    signatoryPan: string;
    credentialRef: string;
    payloadSha256: string;
    signatureHex: string;
  };
  liabilitySnapshot: {
    outwardTaxablePaise: number;
    outwardTaxPaise: number;
    rcmTaxPaise: number;
    eligibleItcPaise: number;
    itcUtilizedPaise: number;
    netCashPayablePaise: number;
    closingItcPaise: number;
    outwardTaxRupees: string;
    rcmTaxRupees: string;
    itcUtilizedRupees: string;
    netCashPayableRupees: string;
  };
  gstr3bPayload: Record<string, unknown>;
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const EVC_OTP_REGEX = /^[0-9]{6}$/;

export function isValidIndianPan(pan: string): boolean {
  return PAN_REGEX.test(pan.trim().toUpperCase());
}

/**
 * Generates a 15-character GSTN-style simulated Acknowledgement Reference Number (ARN).
 */
export function generateSimulatedArn(gstin: string, fp: string, digestHex: string): string {
  const stateCode = gstin.slice(0, 2);
  const mm = fp.slice(0, 2);
  const yy = fp.slice(4, 6);
  const suffix = digestHex.slice(0, 9).toUpperCase();
  return `AA${stateCode}${mm}${yy}${suffix}`;
}

export function buildSignedGstr3bSimulation(
  input: Gstr3bFilingSimulationInput,
): Gstr3bSignatureEnvelope {
  const { summary } = input;
  if (!isValidGstin(summary.gstin)) {
    throw new Error('Valid 15-character GSTIN is required for GSTR-3B filing.');
  }
  if (!isValidFp(summary.fp)) {
    throw new Error('Valid 6-digit MMYYYY filing period is required.');
  }

  const signatoryName = input.signatoryName.trim();
  if (signatoryName.length < 2 || signatoryName.length > 120) {
    throw new Error('Authorized signatory name must be between 2 and 120 characters.');
  }

  const signatoryPan = input.signatoryPan.trim().toUpperCase();
  if (!isValidIndianPan(signatoryPan)) {
    throw new Error('Authorized signatory PAN must be a valid 10-character PAN (e.g. ABCDE1234F).');
  }

  const isNilReturn =
    summary.totals.outwardTaxablePaise === 0 &&
    summary.totals.outwardTaxPaise === 0 &&
    summary.totals.rcmTaxPaise === 0 &&
    summary.totals.eligibleItcPaise === 0;

  if (isNilReturn && !input.nilReturnConfirmed) {
    throw new Error(
      'No outward supplies, RCM liability, or eligible ITC exist for this period. Confirm Nil GSTR-3B filing to proceed.',
    );
  }

  let credentialRef = '';
  if (input.signingMethod === 'DSC') {
    const serial = (input.dscSerial ?? '').trim().toUpperCase();
    if (serial.length < 6 || serial.length > 64) {
      throw new Error('DSC certificate serial / USB token ID must be 6 to 64 characters.');
    }
    credentialRef = `DSC:${serial}`;
  } else if (input.signingMethod === 'EVC') {
    const otp = (input.evcOtp ?? '').trim();
    if (!EVC_OTP_REGEX.test(otp)) {
      throw new Error('EVC verification requires a 6-digit numeric OTP.');
    }
    credentialRef = `EVC:PAN-${signatoryPan.slice(0, 2)}******${signatoryPan.slice(8)}`;
  } else {
    throw new Error('Signing method must be DSC or EVC.');
  }

  const filedAt = input.filedAtIso ?? new Date().toISOString();
  const gstr3bPayload = toGstr3bJsonPayload(summary);
  const canonicalPayload = JSON.stringify(gstr3bPayload);
  const payloadSha256 = crypto.createHash('sha256').update(canonicalPayload).digest('hex');

  const signatureMaterial = `${payloadSha256}|${summary.gstin}|${summary.fp}|${input.signingMethod}|${signatoryPan}|${credentialRef}|${filedAt}`;
  const signatureHex = crypto
    .createHash('sha256')
    .update(signatureMaterial)
    .digest('hex');

  const arn = generateSimulatedArn(summary.gstin, summary.fp, signatureHex);

  return {
    simulation: true,
    filingMode: 'SIMULATED_PORTAL_FILING',
    arn,
    gstin: summary.gstin,
    fp: summary.fp,
    filedAt,
    filedBy: input.actor,
    isNilReturn,
    signing: {
      method: input.signingMethod,
      algorithm: input.signingMethod === 'DSC' ? 'SHA256withRSA-SIM' : 'HMAC-SHA256-EVC-SIM',
      signatoryName,
      signatoryPan,
      credentialRef,
      payloadSha256,
      signatureHex,
    },
    liabilitySnapshot: {
      outwardTaxablePaise: summary.totals.outwardTaxablePaise,
      outwardTaxPaise: summary.totals.outwardTaxPaise,
      rcmTaxPaise: summary.totals.rcmTaxPaise,
      eligibleItcPaise: summary.totals.eligibleItcPaise,
      itcUtilizedPaise: summary.totals.itcUtilizedPaise,
      netCashPayablePaise: summary.totals.cashPayablePaise,
      closingItcPaise: summary.totals.closingItcPaise,
      outwardTaxRupees: fromPaise(summary.totals.outwardTaxPaise),
      rcmTaxRupees: fromPaise(summary.totals.rcmTaxPaise),
      itcUtilizedRupees: fromPaise(summary.totals.itcUtilizedPaise),
      netCashPayableRupees: fromPaise(summary.totals.cashPayablePaise),
    },
    gstr3bPayload,
  };
}
