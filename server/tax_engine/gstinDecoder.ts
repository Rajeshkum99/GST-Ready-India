/**
 * Pure TypeScript GSTIN structural & statutory metadata decoder.
 * Zero LLM or HTTP calls.
 */

import { isValidGstin } from './validators.ts';

export interface DecodedGstinInfo {
  valid: boolean;
  gstin: string;
  state_code: string;
  state_name: string | null;
  pan: string;
  pan_holder_code: string;
  entity_type: string;
  registration_number: string;
  check_digit: string;
}

export const GST_STATE_NAMES: Record<string, string> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '25': 'Daman & Diu (Legacy)',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh (Pre-2014)',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
  '99': 'Centre Jurisdiction',
};

const PAN_CONSTITUTION_MAP: Record<string, string> = {
  P: 'Proprietorship / Individual',
  C: 'Company (Pvt / Public Ltd)',
  F: 'Partnership Firm / LLP',
  H: 'Hindu Undivided Family (HUF)',
  T: 'Trust',
  A: 'Association of Persons (AOP)',
  B: 'Body of Individuals (BOI)',
  L: 'Local Authority',
  J: 'Artificial Juridical Person',
  G: 'Government Entity',
};

export function decodeGstin(rawGstin: string): DecodedGstinInfo {
  const gstin = (rawGstin ?? '').trim().toUpperCase();
  const valid = isValidGstin(gstin);
  const stateCode = gstin.slice(0, 2);
  const pan = gstin.slice(2, 12);
  const panHolderCode = gstin.slice(5, 6);
  const registrationNumber = gstin.slice(12, 13);
  const checkDigit = gstin.slice(14, 15);

  return {
    valid,
    gstin,
    state_code: stateCode,
    state_name: GST_STATE_NAMES[stateCode] ?? null,
    pan,
    pan_holder_code: panHolderCode,
    entity_type: PAN_CONSTITUTION_MAP[panHolderCode] ?? 'Other Entity',
    registration_number: registrationNumber,
    check_digit: checkDigit,
  };
}
