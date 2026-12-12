import type { GenerateContentResponse } from '@google/genai';
import { createStandardAiClient, GeminiApiError, toGeminiHttpError } from './geminiClient.ts';

export interface CircularSearchSource {
  title: string;
  uri: string;
}

export interface CircularSearchResponse {
  query: string;
  answer: string;
  sources: CircularSearchSource[];
}

export async function searchGstCircularsWithGrounding(params: {
  query: string;
  gstinContext?: string;
}): Promise<CircularSearchResponse> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) {
    throw new GeminiApiError('Enter a GST circular, rate, or compliance question to search.', 400);
  }

  try {
    const ai = createStandardAiClient();
    const prompt = [
      `Answer this Indian GST compliance question using live Google Search grounding: ${cleanQuery}`,
      params.gstinContext ? `Taxpayer context GSTIN: ${params.gstinContext}` : '',
      'Include exact CBIC notification/circular numbers, effective dates, applicable CGST/IGST sections or rules, and practical filing impact when available.',
    ]
      .filter(Boolean)
      .join('\n');

    const response: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const answer = (response.text ?? '').trim();
    if (!answer) {
      throw new GeminiApiError('Grounded GST search returned an empty response.', 502);
    }

    const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const seen = new Set<string>();
    const sources: CircularSearchSource[] = [];
    for (const chunk of rawChunks) {
      const uri = chunk.web?.uri?.trim();
      if (!uri || seen.has(uri)) continue;
      seen.add(uri);
      sources.push({
        title: chunk.web?.title?.trim() || uri,
        uri,
      });
    }

    return {
      query: cleanQuery,
      answer,
      sources,
    };
  } catch (error) {
    throw toGeminiHttpError(error, 'GST circular search failed');
  }
}
