import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';
import { fromPaise, toPaise } from '../tax_engine/paise.ts';
import type {
  InvoiceDirection,
  InvoiceDocType,
  ReverseChargeFlag,
} from '../tax_engine/validators.ts';

export interface ExtractedInvoiceLineDraft {
  description: string;
  hsn: string;
  uqc: string;
  qty: string;
  rate: string;
  txval: string;
  iamt: string;
  camt: string;
  samt: string;
  csamt: string;
}

export interface ExtractedInvoiceDraft {
  doc_type: InvoiceDocType;
  direction: InvoiceDirection;
  fy: string;
  supplier_gstin: string;
  recipient_gstin: string | null;
  inum: string;
  idt: string;
  pos: string;
  rchrg: ReverseChargeFlag;
  val: string;
  lines: ExtractedInvoiceLineDraft[];
}

export class GeminiConfigError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'GeminiConfigError';
  }
}

export class GeminiExtractionError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'GeminiExtractionError';
    this.statusCode = statusCode;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiConfigError(
      'GEMINI_API_KEY is not configured in server secrets. Set it in Settings > Secrets to enable AI extraction.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function deriveIndianFy(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    const startYear = month >= 4 ? year : year - 1;
    return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function formatFixedDecimal(raw: unknown, decimals: number): string {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '0').replace(/,/g, '').trim());
  if (!Number.isFinite(num)) {
    return (0).toFixed(decimals);
  }
  const factor = 10 ** decimals;
  const scaled = Math.round(num * factor);
  const sign = scaled < 0 ? '-' : '';
  const abs = Math.abs(scaled);
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(decimals, '0');
  return `${sign}${whole}.${frac}`;
}

function formatPaiseDecimal(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') {
    return '0.00';
  }
  const cleaned =
    typeof raw === 'string' ? raw.replace(/[₹,\s]/g, '').trim() : raw;
  try {
    return fromPaise(toPaise(cleaned as number | string));
  } catch {
    return '0.00';
  }
}

function normalizeDocType(raw: unknown): InvoiceDocType {
  const val = String(raw ?? '').trim().toUpperCase();
  if (
    val === 'TAX_INVOICE' ||
    val === 'BILL_OF_SUPPLY' ||
    val === 'CREDIT_NOTE' ||
    val === 'DEBIT_NOTE'
  ) {
    return val;
  }
  return 'TAX_INVOICE';
}

function normalizeDate(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }
  // Handle DD/MM/YYYY or DD-MM-YYYY fallback if model returned non-ISO
  const dmy = /^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/.exec(text);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return new Date().toISOString().slice(0, 10);
}

export function sanitizeExtractedDraft(
  raw: Record<string, unknown>,
  direction: InvoiceDirection,
): ExtractedInvoiceDraft {
  const supplierGstin = String(raw.supplier_gstin ?? '').trim().toUpperCase().slice(0, 15);
  const recipientRaw = String(raw.recipient_gstin ?? '').trim().toUpperCase().slice(0, 15);
  const idt = normalizeDate(raw.idt);
  const fyRaw = String(raw.fy ?? '').trim();
  const fy = /^\d{4}-\d{2}$/.test(fyRaw) ? fyRaw : deriveIndianFy(idt);

  const posDigits = String(raw.pos ?? '').replace(/\D/g, '').slice(0, 2);
  const pos =
    posDigits.length === 2
      ? posDigits
      : /^\d{2}/.test(supplierGstin)
        ? supplierGstin.slice(0, 2)
        : '07';

  const rchrg: ReverseChargeFlag =
    String(raw.rchrg ?? 'N').trim().toUpperCase() === 'Y' ? 'Y' : 'N';

  // Preserve printed inum verbatim (trimmed only for leading/trailing newline/space)
  const inum = String(raw.inum ?? '').trim() || 'UNREAD-INUM';

  const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
  const lines: ExtractedInvoiceLineDraft[] = rawLines.map((item) => {
    const lineObj = (item ?? {}) as Record<string, unknown>;
    return {
      description: String(lineObj.description ?? '').trim() || 'Line Item',
      hsn: String(lineObj.hsn ?? '').replace(/\s+/g, '').slice(0, 12),
      uqc: (String(lineObj.uqc ?? 'OTH').trim().toUpperCase() || 'OTH').slice(0, 12),
      qty: formatFixedDecimal(lineObj.qty ?? 1, 3),
      rate: formatFixedDecimal(lineObj.rate ?? 0, 2),
      txval: formatPaiseDecimal(lineObj.txval),
      iamt: formatPaiseDecimal(lineObj.iamt),
      camt: formatPaiseDecimal(lineObj.camt),
      samt: formatPaiseDecimal(lineObj.samt),
      csamt: formatPaiseDecimal(lineObj.csamt ?? 0),
    };
  });

  if (lines.length === 0) {
    lines.push({
      description: 'Extracted Invoice Total',
      hsn: '',
      uqc: 'OTH',
      qty: '1.000',
      rate: '0.00',
      txval: '0.00',
      iamt: '0.00',
      camt: '0.00',
      samt: '0.00',
      csamt: '0.00',
    });
  }

  return {
    doc_type: normalizeDocType(raw.doc_type),
    direction,
    fy,
    supplier_gstin: supplierGstin,
    recipient_gstin: recipientRaw.length > 0 ? recipientRaw : null,
    inum,
    idt,
    pos,
    rchrg,
    val: formatPaiseDecimal(raw.val),
    lines,
  };
}

export async function extractInvoiceDraftWithGemini(params: {
  fileBuffer: Buffer;
  sourceType: 'PDF' | 'JPG';
  direction: InvoiceDirection;
  activeGstin?: string | null;
}): Promise<ExtractedInvoiceDraft> {
  const ai = getGeminiClient();
  const mimeType = params.sourceType === 'PDF' ? 'application/pdf' : 'image/jpeg';

  const systemInstruction = [
    'You are an Indian GST invoice transcription assistant.',
    'Extract ONLY the literal printed draft fields from the uploaded PDF or JPEG invoice into the structured JSON schema.',
    'CRITICAL RULES:',
    '1. NEVER compute, recalculate, or adjust tax amounts (txval, iamt, camt, samt, csamt, val). Transcribe the exact numbers printed on the invoice; use 0 if a tax column is absent or blank.',
    '2. NEVER pick GSTR tables or generate GSTN portal JSON.',
    '3. Keep the printed invoice number (inum) verbatim—do NOT strip hyphens, slashes, or leading zeros.',
    '4. Format invoice date (idt) as YYYY-MM-DD and derive Indian financial year (fy) as YYYY-YY (April to March, e.g. 2026-04-15 -> 2026-27).',
    '5. Place of supply (pos) must be the 2-digit Indian state/UT code (e.g. "07", "27").',
  ].join('\n');

  const promptText = `Extract the invoice header and line items from this ${params.direction} (${params.sourceType}) invoice.${
    params.activeGstin ? ` Expected company GSTIN context: ${params.activeGstin}.` : ''
  }`;

  try {
    const response: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: params.fileBuffer.toString('base64'),
            },
          },
          { text: promptText },
        ],
      },
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            doc_type: {
              type: Type.STRING,
              description: 'One of TAX_INVOICE, BILL_OF_SUPPLY, CREDIT_NOTE, DEBIT_NOTE',
            },
            fy: {
              type: Type.STRING,
              description: 'Indian financial year in YYYY-YY format, e.g. 2026-27',
            },
            supplier_gstin: {
              type: Type.STRING,
              description: '15-character GSTIN of the supplier',
            },
            recipient_gstin: {
              type: Type.STRING,
              description: '15-character GSTIN of the recipient, or empty string if B2C/unregistered',
            },
            inum: {
              type: Type.STRING,
              description: 'Exact printed invoice number verbatim',
            },
            idt: {
              type: Type.STRING,
              description: 'Invoice date in YYYY-MM-DD format',
            },
            pos: {
              type: Type.STRING,
              description: '2-digit GST Place of Supply state code',
            },
            rchrg: {
              type: Type.STRING,
              description: 'Reverse charge flag: Y or N',
            },
            val: {
              type: Type.NUMBER,
              description: 'Printed total invoice value in INR',
            },
            lines: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  description: { type: Type.STRING },
                  hsn: { type: Type.STRING, description: 'HSN or SAC numeric code printed on line' },
                  uqc: { type: Type.STRING, description: 'Unit Quantity Code, e.g. NOS, KGS, PCS, OTH' },
                  qty: { type: Type.NUMBER },
                  rate: { type: Type.NUMBER, description: 'GST tax rate percentage printed on line' },
                  txval: { type: Type.NUMBER, description: 'Printed taxable value in INR' },
                  iamt: { type: Type.NUMBER, description: 'Printed IGST amount in INR (0 if none)' },
                  camt: { type: Type.NUMBER, description: 'Printed CGST amount in INR (0 if none)' },
                  samt: { type: Type.NUMBER, description: 'Printed SGST/UTGST amount in INR (0 if none)' },
                  csamt: { type: Type.NUMBER, description: 'Printed Cess amount in INR (0 if none)' },
                },
                required: ['description', 'hsn', 'txval', 'iamt', 'camt', 'samt'],
              },
            },
          },
          required: [
            'doc_type',
            'supplier_gstin',
            'inum',
            'idt',
            'pos',
            'rchrg',
            'val',
            'lines',
          ],
        },
      },
    });

    const jsonText = (response.text ?? '').trim();
    if (!jsonText) {
      throw new GeminiExtractionError('Gemini returned an empty response while extracting invoice fields.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new GeminiExtractionError('Gemini returned non-JSON output during invoice extraction.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new GeminiExtractionError('Gemini extraction payload must be a JSON object.');
    }

    return sanitizeExtractedDraft(parsed as Record<string, unknown>, params.direction);
  } catch (error: unknown) {
    if (error instanceof GeminiConfigError || error instanceof GeminiExtractionError) {
      throw error;
    }
    const errMsg = error instanceof Error ? error.message : String(error);
    if (errMsg.includes('PERMISSION_DENIED') || errMsg.includes('API_KEY_INVALID') || errMsg.includes('403')) {
      throw new GeminiExtractionError(
        'Gemini API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.',
        403,
      );
    }
    if (errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('429')) {
      throw new GeminiExtractionError(
        'Gemini API rate limit or quota exceeded. Please retry shortly or check Settings > Secrets.',
        429,
      );
    }
    throw new GeminiExtractionError(`Gemini extraction failed: ${errMsg}`, 502);
  }
}
