import { GoogleGenAI } from '@google/genai';

export class GeminiApiError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'GeminiApiError';
    this.statusCode = statusCode;
  }
}

export function getConfiguredApiKey(): string {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiApiError(
      'GEMINI_API_KEY is not configured. Check your API key in Settings > Secrets.',
      503,
    );
  }
  return apiKey;
}

export function createStandardAiClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getConfiguredApiKey(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function createDecisionsAiClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getConfiguredApiKey(),
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Dedicated module-scope v1beta client for Live API (BidiGenerateContent)
export const liveAi = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY']?.trim() || '',
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export function toGeminiHttpError(error: unknown, context: string): GeminiApiError {
  if (error instanceof GeminiApiError) {
    return error;
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || msg.includes('403')) {
    return new GeminiApiError(
      `${context}: API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.`,
      403,
    );
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return new GeminiApiError(
      `${context}: Gemini API quota or rate limit exceeded. Please retry shortly or check Settings > Secrets.`,
      429,
    );
  }
  if (msg.includes('400') || msg.includes('INVALID_ARGUMENT') || msg.includes('safety') || msg.includes('prohibited_content')) {
    return new GeminiApiError(`${context}: ${msg}`, 400);
  }
  if (msg.includes('NOT_FOUND') || msg.includes('404')) {
    return new GeminiApiError(`${context}: Requested model or endpoint was not found (${msg}).`, 404);
  }
  return new GeminiApiError(`${context}: ${msg}`, 502);
}
