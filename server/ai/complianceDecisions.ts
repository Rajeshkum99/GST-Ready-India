import { createDecisionsAiClient, GeminiApiError, toGeminiHttpError } from './geminiClient.ts';

export const AUDIT_RISK_RUBRIC = [
  'Low Risk: Standard B2B business input with clear HSN/SAC and valid tax invoice.',
  'Moderate Risk: Minor documentation gap or partial business/personal nexus requiring invoice verification.',
  'High Risk: Likely Section 17(5) restriction, RCM trigger, or GSTR-2B mismatch exposure.',
  'Critical Audit Risk: Clear ineligible credit, blocked item, or statutory non-compliance.',
];

export interface DecisionEvaluationInput {
  description: string;
  vendorName?: string;
  hsnOrSac?: string;
  amountInr?: string;
  gstinContext?: string;
  attachmentBuffer?: Buffer;
  attachmentMimeType?: string;
}

export interface DecisionEvaluationResult {
  isBusinessInput: { probability: number; confidence: number; passed: boolean };
  sec175Blocked: { probability: number; confidence: number; flagged: boolean };
  rcmApplicable: { probability: number; confidence: number; flagged: boolean };
  recommendedBucket: {
    choice: string;
    confidence: number;
    probabilities: Record<string, number>;
  };
  auditRisk: {
    score: number;
    normalized: number;
    topLabel: string;
    confidence: number;
    probabilities: Record<string, number>;
  };
}

export async function evaluateItcComplianceDecision(
  params: DecisionEvaluationInput,
): Promise<DecisionEvaluationResult> {
  const cleanDescription = params.description.trim();
  if (!cleanDescription && !params.attachmentBuffer) {
    throw new GeminiApiError('Provide an expense description or supporting file for compliance evaluation.', 400);
  }

  try {
    const decisionsAi = createDecisionsAiClient();

    const structuredPayload = {
      expense_description: cleanDescription || 'See attached supporting document',
      vendor_name: params.vendorName?.trim() || 'Unspecified',
      hsn_or_sac: params.hsnOrSac?.trim() || 'Unspecified',
      amount_inr: params.amountInr?.trim() || 'Unspecified',
      gstin_context: params.gstinContext?.trim() || 'Indian Regular Taxpayer',
    };

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: string; resolution: 'low' | 'medium' }
      | { type: 'document'; data: string; mime_type: string }
    > = [
      {
        type: 'text',
        text: `Indian GST Input Tax Credit (ITC) & Reverse Charge (RCM) compliance item:\n${JSON.stringify(structuredPayload)}\n`,
      },
    ];

    if (params.attachmentBuffer && params.attachmentMimeType) {
      const b64 = params.attachmentBuffer.toString('base64');
      if (params.attachmentMimeType === 'application/pdf') {
        inputBlocks.push({
          type: 'document',
          data: b64,
          mime_type: 'application/pdf',
        });
      } else if (params.attachmentMimeType.startsWith('image/')) {
        inputBlocks.push({
          type: 'image',
          data: b64,
          mime_type: params.attachmentMimeType,
          resolution: 'medium',
        });
      }
    }

    const result = await decisionsAi.decisions.create({
      model: 'gemini-decision-1',
      input: inputBlocks,
      questions: {
        is_business_input: {
          type: 'noul',
          instructions:
            'Under Section 16(1) of the CGST Act, is this supply used or intended to be used in the course or furtherance of business?',
          criteria: {
            true_description: 'Legitimate business expense, inventory, software, capital good, or professional service.',
            false_description: 'Purely personal consumption, non-business expense, or unrelated item.',
          },
        },
        sec_17_5_blocked: {
          type: 'noul',
          instructions:
            'Does this expense trigger Section 17(5) blocked credit under the CGST Act?',
          criteria: {
            true_description:
              'Motor vehicles (<=13 seats unless exempt use), food/beverages/catering, health/club membership, travel benefits, works contract for immovable property, or gifts/lost goods.',
            false_description: 'Not covered by Section 17(5) blocked credit exclusions.',
          },
        },
        rcm_applicable: {
          type: 'noul',
          instructions:
            'Does this supply attract Reverse Charge Mechanism (RCM) under Section 9(3) CGST or Section 5(3) IGST?',
          criteria: {
            true_description:
              'GTA freight, legal advocate fees, import of services from outside India, sponsorship, security services from non-body corporate, or director sitting fees.',
            false_description: 'Standard forward-charge taxable or exempt supply.',
          },
        },
        itc_bucket: {
          type: 'choice',
          instructions: 'Which GST ITC ledger bucket should this transaction be routed to?',
          criteria: {
            claim: 'Eligible business input credit with no Section 17(5) block and forward-charge GST.',
            rcm: 'Recipient must pay GST under Reverse Charge Mechanism before claiming eligible ITC.',
            blocked_17_5: 'Ineligible/blocked credit under Section 17(5) or non-business consumption.',
            hold: 'Ambiguous classification or missing statutory details; hold for tax team review.',
            other: 'Exempt/non-GST item or outside standard ITC buckets.',
          },
        },
        audit_risk: {
          type: 'score',
          instructions: 'Rate the GST audit disallowance risk of claiming credit on this item.',
          criteria: AUDIT_RISK_RUBRIC,
        },
      },
    });

    if (!result.answers) {
      const reason = result.prompt_feedback
        ? `Evaluation blocked: ${JSON.stringify(result.prompt_feedback)}`
        : 'Decision model did not return answers.';
      throw new GeminiApiError(reason, 400);
    }

    const { is_business_input, sec_17_5_blocked, rcm_applicable, itc_bucket, audit_risk } =
      result.answers;

    if (
      is_business_input?.type !== 'noul' ||
      sec_17_5_blocked?.type !== 'noul' ||
      rcm_applicable?.type !== 'noul' ||
      itc_bucket?.type !== 'choice' ||
      audit_risk?.type !== 'score'
    ) {
      throw new GeminiApiError('Incomplete structured response returned by Gemini Decision 1.', 502);
    }

    const topRiskKey = Object.entries(audit_risk.probabilities).sort(
      ([, a], [, b]) => b - a,
    )[0]?.[0];

    return {
      isBusinessInput: {
        probability: is_business_input.noul,
        confidence: is_business_input.confidence,
        passed: is_business_input.noul >= 0.5,
      },
      sec175Blocked: {
        probability: sec_17_5_blocked.noul,
        confidence: sec_17_5_blocked.confidence,
        flagged: sec_17_5_blocked.noul >= 0.5,
      },
      rcmApplicable: {
        probability: rcm_applicable.noul,
        confidence: rcm_applicable.confidence,
        flagged: rcm_applicable.noul >= 0.5,
      },
      recommendedBucket: {
        choice: itc_bucket.choice,
        confidence: itc_bucket.confidence,
        probabilities: itc_bucket.probabilities,
      },
      auditRisk: {
        score: audit_risk.score,
        normalized: audit_risk.score / (AUDIT_RISK_RUBRIC.length - 1),
        topLabel: (topRiskKey ? audit_risk.legend[topRiskKey] : undefined) || AUDIT_RISK_RUBRIC[0],
        confidence: audit_risk.confidence,
        probabilities: audit_risk.probabilities,
      },
    };
  } catch (error) {
    throw toGeminiHttpError(error, 'Compliance decision evaluation failed');
  }
}
