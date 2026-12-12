import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Type, type GenerateContentResponse } from '@google/genai';
import { createStandardAiClient, GeminiApiError, toGeminiHttpError } from './geminiClient.ts';

export type SupportedDocExt = '.pdf' | '.docx' | '.xlsx' | '.pptx';

export const DOC_MIME_BY_EXT: Record<SupportedDocExt, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const INLINE_LIMIT_BYTES = 15 * 1024 * 1024; // 15 MB inlineData threshold; >15 MB uses Files API

export interface DocumentStructuredAnalysis {
  fileName: string;
  mimeType: string;
  documentType: string;
  title: string;
  summary: string;
  keyPoints: string[];
  extractedFields: { label: string; value: string }[];
  complianceRisks: string[];
}

export function resolveSupportedDocumentType(
  fileName: string,
  _declaredMime?: string,
): { ext: SupportedDocExt; mimeType: string } {
  const ext = path.extname(fileName.trim()).toLowerCase() as SupportedDocExt;
  if (!(ext in DOC_MIME_BY_EXT)) {
    throw new GeminiApiError(
      'Unsupported file format. Please upload a .pdf, .docx, .xlsx, or .pptx file.',
      400,
    );
  }
  return {
    ext,
    mimeType: DOC_MIME_BY_EXT[ext],
  };
}

export function validateDocumentSignature(buffer: Buffer, ext: SupportedDocExt): void {
  if (buffer.length < 4) {
    throw new GeminiApiError('Uploaded file is empty or truncated.', 400);
  }
  if (ext === '.pdf') {
    const sig = buffer.subarray(0, 4).toString('ascii');
    if (sig !== '%PDF') {
      throw new GeminiApiError('File header does not match a valid PDF document.', 400);
    }
    return;
  }
  // DOCX, XLSX, PPTX are OOXML ZIP containers starting with PK\x03\x04
  const isZip =
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07);
  if (!isZip) {
    throw new GeminiApiError(`File header does not match a valid ${ext.toUpperCase()} document.`, 400);
  }
}

async function withDocumentPart<T>(
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  ext: SupportedDocExt,
  fn: (part: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  validateDocumentSignature(buffer, ext);

  if (buffer.length <= INLINE_LIMIT_BYTES) {
    return fn({
      inlineData: {
        mimeType,
        data: buffer.toString('base64'),
      },
    });
  }

  const ai = createStandardAiClient();
  const safeBase = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const tmpFile = path.join(os.tmpdir(), `gst_doc_${Date.now()}_${safeBase}`);
  let uploadedName: string | undefined;

  try {
    await fs.writeFile(tmpFile, buffer);
    const uploaded = await ai.files.upload({
      file: tmpFile,
      config: { mimeType },
    });
    uploadedName = uploaded.name;
    if (!uploaded.uri) {
      throw new GeminiApiError('Files API did not return a URI for the uploaded file.', 502);
    }
    return await fn({
      fileData: {
        fileUri: uploaded.uri,
        mimeType: uploaded.mimeType || mimeType,
      },
    });
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
    if (uploadedName) {
      await ai.files.delete({ name: uploadedName }).catch(() => {});
    }
  }
}

export async function analyzeUploadedDocument(params: {
  buffer: Buffer;
  fileName: string;
  declaredMime?: string;
  gstinContext?: string;
  focusPrompt?: string;
}): Promise<DocumentStructuredAnalysis> {
  const { ext, mimeType } = resolveSupportedDocumentType(params.fileName, params.declaredMime);

  try {
    const ai = createStandardAiClient();
    const promptLines = [
      `Analyze the attached ${ext.toUpperCase().slice(1)} document (${params.fileName}).`,
      params.gstinContext ? `Active GSTIN context: ${params.gstinContext}.` : '',
      params.focusPrompt ? `Specific focus requested by user: ${params.focusPrompt}` : '',
      'Extract a concise executive summary, key points, concrete structured fields (such as GSTINs, invoice numbers, dates, taxable amounts, tax rates, HSN/SAC codes, notice/order numbers, deadlines, or slide/sheet metrics), and any compliance or financial action risks grounded strictly in the document.',
    ].filter(Boolean);

    const response: GenerateContentResponse = await withDocumentPart(
      params.buffer,
      params.fileName,
      mimeType,
      ext,
      (docPart) =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [docPart, { text: promptLines.join('\n') }],
          },
          config: {
            systemInstruction:
              'You are a meticulous Indian GST & financial document analyst. Only report facts directly grounded in the uploaded file; never invent numbers, dates, or GSTINs.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                documentType: {
                  type: Type.STRING,
                  description: 'Category of document, e.g. Tax Invoice, GST Notice, Purchase Register, Audit Deck, Vendor Contract.',
                },
                title: {
                  type: Type.STRING,
                  description: 'Descriptive title grounded in the document.',
                },
                summary: {
                  type: Type.STRING,
                  description: 'Concise 2-4 sentence summary of key findings.',
                },
                keyPoints: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Up to 10 key takeaways from the document.',
                },
                extractedFields: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      value: { type: Type.STRING },
                    },
                    required: ['label', 'value'],
                  },
                  description: 'Structured key-value fields found in the file.',
                },
                complianceRisks: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Compliance deadlines, discrepancies, or action items observed.',
                },
              },
              required: ['documentType', 'title', 'summary', 'keyPoints', 'extractedFields', 'complianceRisks'],
            },
          },
        }),
    );

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new GeminiApiError('Document analysis returned an empty response.', 502);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new GeminiApiError('Document analysis returned invalid JSON.', 502);
    }

    const toStringArray = (val: unknown, max: number): string[] =>
      Array.isArray(val)
        ? val
            .map((v) => String(v ?? '').trim())
            .filter(Boolean)
            .slice(0, max)
        : [];

    const extractedFields = Array.isArray(parsed.extractedFields)
      ? parsed.extractedFields
          .map((item) => {
            const obj = (item ?? {}) as Record<string, unknown>;
            return {
              label: String(obj.label ?? '').trim(),
              value: String(obj.value ?? '').trim(),
            };
          })
          .filter((item) => item.label && item.value)
          .slice(0, 30)
      : [];

    return {
      fileName: params.fileName,
      mimeType,
      documentType: String(parsed.documentType ?? 'Uploaded Document').trim() || 'Uploaded Document',
      title: String(parsed.title ?? params.fileName).trim() || params.fileName,
      summary: String(parsed.summary ?? '').trim() || 'Document processed.',
      keyPoints: toStringArray(parsed.keyPoints, 15),
      extractedFields,
      complianceRisks: toStringArray(parsed.complianceRisks, 10),
    };
  } catch (error) {
    throw toGeminiHttpError(error, 'Document analysis failed');
  }
}

export async function askDocumentQuestion(params: {
  buffer: Buffer;
  fileName: string;
  declaredMime?: string;
  question: string;
}): Promise<{ answer: string }> {
  const { ext, mimeType } = resolveSupportedDocumentType(params.fileName, params.declaredMime);
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion) {
    throw new GeminiApiError('Please enter a question about the uploaded document.', 400);
  }

  try {
    const ai = createStandardAiClient();
    const response: GenerateContentResponse = await withDocumentPart(
      params.buffer,
      params.fileName,
      mimeType,
      ext,
      (docPart) =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              docPart,
              {
                text: `Answer the user's question grounded strictly in the attached file (${params.fileName}). If the file does not contain the requested detail, say so clearly.\n\nQuestion: ${cleanQuestion}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'Answer concisely and cite specific sheet names, sections, clauses, or figures from the attached document when present.',
          },
        }),
    );

    const answer = (response.text ?? '').trim();
    if (!answer) {
      throw new GeminiApiError('Gemini returned an empty answer for this document question.', 502);
    }
    return { answer };
  } catch (error) {
    throw toGeminiHttpError(error, 'Document Q&A failed');
  }
}
