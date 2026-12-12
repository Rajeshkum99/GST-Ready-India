import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeGstin } from './gstinDecoder.ts';
import { computeGstinCheckDigit } from './validators.ts';

test('decodeGstin extracts state name, PAN, entity type, and registration index for Delhi Proprietorship GSTIN', () => {
  const prefix = '07AAAPN1234F1Z';
  const expectedCheck = computeGstinCheckDigit(prefix);
  const decoded = decodeGstin(`${prefix}${expectedCheck}`);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.state_code, '07');
  assert.equal(decoded.state_name, 'Delhi');
  assert.equal(decoded.pan, 'AAAPN1234F');
  assert.equal(decoded.pan_holder_code, 'P');
  assert.equal(decoded.entity_type, 'Proprietorship / Individual');
  assert.equal(decoded.registration_number, '1');
  assert.equal(decoded.check_digit, expectedCheck);
});

test('decodeGstin identifies Company PAN code C and Maharashtra state 27', () => {
  const prefix = '27AAACN1234F1Z';
  const gstin = `${prefix}${computeGstinCheckDigit(prefix)}`;
  const decoded = decodeGstin(gstin);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.state_code, '27');
  assert.equal(decoded.state_name, 'Maharashtra');
  assert.equal(decoded.pan, 'AAACN1234F');
  assert.equal(decoded.entity_type, 'Company (Pvt / Public Ltd)');
});
