import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { decodeGstin, type DecodedGstinInfo } from '../tax_engine/gstinDecoder.ts';
import type { GstinProfileRecord } from '../../src/db/profiles.ts';

export interface PublicGstinInfo {
  found: boolean;
  legal_name: string | null;
  trade_name: string | null;
  gstin_status: string | null;
  taxpayer_type: string | null;
  principal_place: string | null;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface GstinLookupResult {
  source: 'DATABASE' | 'PUBLIC_SEARCH' | 'INBUILT_DECODER';
  decoded: DecodedGstinInfo;
  existingProfile: GstinProfileRecord | null;
  publicInfo: PublicGstinInfo | null;
  sources: GroundingSource[];
  note: string;
}

function getGeminiClientOrNull(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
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

function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export async function lookupGstinWithPublicSearch(
  rawGstin: string,
  existingProfiles: GstinProfileRecord[],
): Promise<GstinLookupResult> {
  const decoded = decodeGstin(rawGstin);
  if (!decoded.valid) {
    throw new Error('GSTIN failed 15-character format or mod-36 check-digit validation.');
  }

  const existing = existingProfiles.find((p) => p.gstin === decoded.gstin) ?? null;
  if (existing) {
    return {
      source: 'DATABASE',
      decoded,
      existingProfile: existing,
      publicInfo: {
        found: true,
        legal_name: existing.legal_name,
        trade_name: existing.legal_name,
        gstin_status: 'Configured in Workspace',
        taxpayer_type: existing.filing_scheme,
        principal_place: decoded.state_name,
      },
      sources: [],
      note: 'Loaded existing company profile from Cloud SQL.',
    };
  }

  const ai = getGeminiClientOrNull();
  if (!ai) {
    return {
      source: 'INBUILT_DECODER',
      decoded,
      existingProfile: null,
      publicInfo: null,
      sources: [],
      note: 'Decoded state, PAN, and constitution from GSTIN. Public web lookup requires GEMINI_API_KEY; enter Legal Name manually to create company.',
    };
  }

  try {
    const prompt = [
      `Look up the Indian GST taxpayer registration details for GSTIN "${decoded.gstin}" using Google Search.`,
      'Return ONLY a single JSON object with keys:',
      '{"found": boolean, "legal_name": string|null, "trade_name": string|null, "gstin_status": string|null, "taxpayer_type": string|null, "principal_place": string|null}.',
      'STRICT RULE: Only set found=true and populate legal_name/trade_name if the exact GSTIN appears in verified search results. Never guess or fabricate a company name.',
    ].join('\n');

    const response: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const rawChunks =
      response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const sources: GroundingSource[] = [];
    for (const chunk of rawChunks) {
      if (chunk.web?.uri) {
        sources.push({
          title: chunk.web.title || chunk.web.uri,
          uri: chunk.web.uri,
        });
      }
    }

    const parsed = extractJsonObject(response.text ?? '');
    if (parsed && parsed.found === true && typeof parsed.legal_name === 'string' && parsed.legal_name.trim()) {
      return {
        source: 'PUBLIC_SEARCH',
        decoded,
        existingProfile: null,
        publicInfo: {
          found: true,
          legal_name: parsed.legal_name.trim(),
          trade_name: typeof parsed.trade_name === 'string' && parsed.trade_name.trim() ? parsed.trade_name.trim() : null,
          gstin_status: typeof parsed.gstin_status === 'string' && parsed.gstin_status.trim() ? parsed.gstin_status.trim() : null,
          taxpayer_type: typeof parsed.taxpayer_type === 'string' && parsed.taxpayer_type.trim() ? parsed.taxpayer_type.trim() : null,
          principal_place: typeof parsed.principal_place === 'string' && parsed.principal_place.trim() ? parsed.principal_place.trim() : null,
        },
        sources,
        note: 'Public GSTIN registration details fetched via grounded web search.',
      };
    }

    return {
      source: 'INBUILT_DECODER',
      decoded,
      existingProfile: null,
      publicInfo: null,
      sources,
      note: 'Decoded state, PAN, and constitution from GSTIN. No verified public directory listing was found—enter Legal Name manually to create company.',
    };
  } catch (error) {
    console.error('Public GSTIN search lookup failed:', error);
    return {
      source: 'INBUILT_DECODER',
      decoded,
      existingProfile: null,
      publicInfo: null,
      sources: [],
      note: 'Decoded state, PAN, and constitution from GSTIN. Public lookup unavailable right now—enter Legal Name manually to create company.',
    };
  }
}
