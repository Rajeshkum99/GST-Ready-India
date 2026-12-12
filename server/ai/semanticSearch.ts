import { createStandardAiClient, GeminiApiError, toGeminiHttpError } from './geminiClient.ts';

export interface SearchableCorpusItem {
  id: string;
  kind: 'INVOICE' | 'HSN_GUIDE' | 'COMPLIANCE_RULE';
  title: string;
  subtitle: string;
  text: string;
  metadata?: Record<string, string>;
}

export interface SemanticSearchMatch extends SearchableCorpusItem {
  score: number;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0 || !Number.isFinite(denom)) return 0;
  return dot / denom;
}

export const STATIC_GST_KNOWLEDGE_CORPUS: SearchableCorpusItem[] = [
  {
    id: 'rule-sec16-2aa',
    kind: 'COMPLIANCE_RULE',
    title: 'Section 16(2)(aa) — GSTR-2B Matching Mandate',
    subtitle: 'CGST Act, 2017 · Input Tax Credit Eligibility',
    text: 'Input tax credit on an invoice or debit note may be availed only when the supplier furnishes GSTR-1/IFF and the details appear in the recipient GSTR-2B statement.',
  },
  {
    id: 'rule-sec17-5',
    kind: 'COMPLIANCE_RULE',
    title: 'Section 17(5) — Blocked Credits (Motor Vehicles, Food, Works Contract)',
    subtitle: 'CGST Act, 2017 · Apportionment & Blocked ITC',
    text: 'Blocked credit applies to motor vehicles up to 13 seats unless used for further supply/transport/training, food and beverages, outdoor catering, health club memberships, and works contract for immovable property construction.',
  },
  {
    id: 'rule-sec50-interest',
    kind: 'COMPLIANCE_RULE',
    title: 'Section 50(1) Proviso & Section 47 — Interest & Late Fee on Delayed GSTR-3B',
    subtitle: '18% p.a. Net Cash Interest · ₹50/day (₹20/day Nil) Capped Late Fee',
    text: 'Interest at 18 percent per annum applies on the net tax liability paid through the Electronic Cash Ledger after the GSTR-3B due date (20th Monthly or 22nd/24th QRMP), plus Section 47 late fee.',
  },
  {
    id: 'rule-88a-offset',
    kind: 'COMPLIANCE_RULE',
    title: 'Rule 88A & Section 49(5) — Credit Ledger Utilization Order',
    subtitle: 'IGST First · No CGST-SGST Cross-Offset',
    text: 'IGST credit must be exhausted completely before utilizing CGST or SGST credits. Remaining IGST can offset CGST and SGST in any order, while CGST credit cannot pay SGST and SGST credit cannot pay CGST.',
  },
  {
    id: 'rule-96a-lut',
    kind: 'COMPLIANCE_RULE',
    title: 'Rule 96A & FORM GST RFD-11 — LUT Export Realization Windows',
    subtitle: 'Zero-Rated Supplies without IGST Payment',
    text: 'Exports under Letter of Undertaking require physical goods export within 3 months of invoice date and foreign exchange realization for exported services within 1 year of invoice date.',
  },
  {
    id: 'hsn-8471-it',
    kind: 'HSN_GUIDE',
    title: 'HSN 8471 / 8517 — Laptops, Servers & Telecom Hardware (18% GST)',
    subtitle: 'Capital Goods · 60-Month Rule 43/44 Useful Life',
    text: 'Automatic data processing machines, laptops, desktops, servers, networking routers, and enterprise computer hardware generally attract 18% GST and qualify as capital goods with 5-year useful life under Rule 44.',
  },
  {
    id: 'hsn-9983-services',
    kind: 'HSN_GUIDE',
    title: 'SAC 998313 / 998314 — IT Consulting, SaaS & Software Development (18% GST)',
    subtitle: 'Professional & Technical Services · Reverse Charge Import Check',
    text: 'Information technology design, software development, cloud hosting, and technical consultancy services fall under SAC 9983 at 18% GST; imports from foreign vendors trigger Reverse Charge under IGST Act.',
  },
  {
    id: 'hsn-9965-gta',
    kind: 'HSN_GUIDE',
    title: 'SAC 9965 / 9967 — Goods Transport Agency (GTA) Freight (5% RCM / 12% FCM)',
    subtitle: 'Section 9(3) Reverse Charge Mechanism Trigger',
    text: 'Road freight and logistics services supplied by a Goods Transport Agency attract 5% GST under Reverse Charge Mechanism when the GTA has not opted for forward charge.',
  },
];

export async function runMultimodalSemanticSearch(params: {
  queryText?: string;
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  corpus: SearchableCorpusItem[];
  topK?: number;
}): Promise<{ matches: SemanticSearchMatch[]; dimensions: number }> {
  const cleanQuery = params.queryText?.trim() ?? '';
  if (!cleanQuery && !params.mediaBuffer) {
    throw new GeminiApiError('Provide a search query text, image, or audio clip.', 400);
  }
  if (params.corpus.length === 0) {
    return { matches: [], dimensions: 0 };
  }

  try {
    const ai = createStandardAiClient();

    const queryParts: Array<string | { inlineData: { data: string; mimeType: string } }> = [];
    if (cleanQuery) {
      queryParts.push(cleanQuery);
    }
    if (params.mediaBuffer && params.mediaMimeType) {
      queryParts.push({
        inlineData: {
          data: params.mediaBuffer.toString('base64'),
          mimeType: params.mediaMimeType,
        },
      });
    }

    const queryResult = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: queryParts.length === 1 && typeof queryParts[0] === 'string'
        ? queryParts[0]
        : queryParts,
    });

    const queryVector = queryResult.embeddings?.[0]?.values;
    if (!queryVector || queryVector.length === 0) {
      throw new GeminiApiError('Embedding service did not return a query vector.', 502);
    }

    const corpusTexts = params.corpus.map((item) => `${item.title}\n${item.subtitle}\n${item.text}`);
    const corpusResult = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: corpusTexts,
    });

    const embeddings = corpusResult.embeddings ?? [];
    const scored: SemanticSearchMatch[] = params.corpus.map((item, idx) => {
      const vec = embeddings[idx]?.values ?? [];
      const score = vec.length > 0 ? cosineSimilarity(queryVector, vec) : 0;
      return {
        ...item,
        score: Number(score.toFixed(4)),
      };
    });

    scored.sort((a, b) => b.score - a.score);
    const limitCount = Math.max(1, Math.min(20, params.topK ?? 8));
    return {
      matches: scored.slice(0, limitCount),
      dimensions: queryVector.length,
    };
  } catch (error) {
    throw toGeminiHttpError(error, 'Semantic search failed');
  }
}
