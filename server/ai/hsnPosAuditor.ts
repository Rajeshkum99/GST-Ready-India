import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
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

export interface HsnAutoFetchItem {
  description: string;
  suggestedHsn: string;
  suggestedSac: string;
  suggestedRate: number;
  reason: string;
}

export interface BillAuditFinding {
  invoiceId?: string;
  inum: string;
  supplierGstin: string;
  issueType: 'WRONG_POS' | 'HSN_MISMATCH' | 'TAX_ARITHMETIC_ERROR' | 'GSTIN_FORMAT_ERROR' | 'RCM_MISMATCH';
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  description: string;
  recommendedAction: string;
}

export async function autoFetchHsnForDescriptions(descriptions: string[]): Promise<HsnAutoFetchItem[]> {
  if (!descriptions || descriptions.length === 0) return [];
  const ai = getGeminiClient();

  const prompt = `You are an expert Indian GST tax auditor. For each product or service description provided below, determine the correct HSN (goods) or SAC (services) code (4 to 8 digits) and applicable GST rate percentage (0, 5, 12, 18, or 28).

Descriptions:
${JSON.stringify(descriptions, null, 2)}

Return a JSON array where each element has:
- description (string)
- suggestedHsn (string, 4 to 8 digits HSN or SAC code)
- suggestedSac (string, if it's a service SAC code, otherwise empty)
- suggestedRate (number, e.g. 5, 12, 18, 28)
- reason (string, brief explanation of GST schedule classification)`;

  try {
    const response: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              description: { type: Type.STRING },
              suggestedHsn: { type: Type.STRING },
              suggestedSac: { type: Type.STRING },
              suggestedRate: { type: Type.NUMBER },
              reason: { type: Type.STRING },
            },
            required: ['description', 'suggestedHsn', 'suggestedRate', 'reason'],
          },
        },
      },
    });

    const text = response.text ?? '[]';
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    throw new Error(`AI HSN Auto-Fetch failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function auditPosAndPurchaseBills(invoices: Array<{
  id: string;
  inum: string;
  supplierGstin: string;
  recipientGstin?: string | null;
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
    rate?: number;
  }>;
}>): Promise<BillAuditFinding[]> {
  const findings: BillAuditFinding[] = [];

  for (const inv of invoices) {
    const supState = inv.supplierGstin.slice(0, 2);
    const pos = inv.pos;

    // 1. Check POS validity / mismatch against supplier GSTIN state
    if (pos.length !== 2 || !/^\d{2}$/.test(pos)) {
      findings.push({
        invoiceId: inv.id,
        inum: inv.inum,
        supplierGstin: inv.supplierGstin,
        issueType: 'WRONG_POS',
        severity: 'HIGH',
        description: `Invalid Place of Supply (POS) code "${pos}".`,
        recommendedAction: 'Correct POS to a valid 2-digit Indian State UT code (e.g. 07, 27).',
      });
    }

    // 2. Check Tax split consistency (IGST vs CGST+SGST)
    const isInterState = supState !== pos;
    for (const line of inv.lines) {
      const txval = Number(line.txval) || 0;
      const iamt = Number(line.iamt) || 0;
      const camt = Number(line.camt) || 0;
      const samt = Number(line.samt) || 0;

      if (isInterState && (camt > 0 || samt > 0)) {
        findings.push({
          invoiceId: inv.id,
          inum: inv.inum,
          supplierGstin: inv.supplierGstin,
          issueType: 'WRONG_POS',
          severity: 'HIGH',
          description: `Inter-state transaction (Supplier State ${supState} vs POS ${pos}) has CGST/SGST charged instead of IGST.`,
          recommendedAction: 'Move CGST and SGST amounts to IGST column.',
        });
      }

      if (!isInterState && iamt > 0) {
        findings.push({
          invoiceId: inv.id,
          inum: inv.inum,
          supplierGstin: inv.supplierGstin,
          issueType: 'WRONG_POS',
          severity: 'HIGH',
          description: `Intra-state transaction (Supplier State ${supState} vs POS ${pos}) has IGST charged instead of CGST + SGST.`,
          recommendedAction: 'Split IGST equally into CGST and SGST columns.',
        });
      }

      // 3. Check HSN code presence and length
      if (!line.hsn || line.hsn.length < 2) {
        findings.push({
          invoiceId: inv.id,
          inum: inv.inum,
          supplierGstin: inv.supplierGstin,
          issueType: 'HSN_MISMATCH',
          severity: 'MEDIUM',
          description: `Line item "${line.description}" is missing HSN/SAC code.`,
          recommendedAction: 'Auto-fetch or enter a valid 4 to 8 digit HSN/SAC code.',
        });
      }
    }
  }

  return findings;
}
