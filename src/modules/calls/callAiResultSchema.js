import { z } from 'zod';

export function isCallAiConfigured(env = process.env) {
  return Boolean(env.OPENAI_API_KEY && env.CALL_AI_ANALYSIS_ENABLED === 'true');
}

const FragmentRefSchema = z.string().min(1).max(64).nullable();

export const CallAiStructuredOutputSchema = z.object({
  summary: z.string().min(1).max(4000),
  needs: z.array(z.object({
    text: z.string().min(1).max(1000),
    fragment_ref: FragmentRefSchema
  })).max(50),
  agreements: z.array(z.object({
    text: z.string().min(1).max(1000),
    confirmed: z.boolean(),
    fragment_ref: FragmentRefSchema
  })).max(50),
  objections: z.array(z.object({
    text: z.string().min(1).max(1000),
    fragment_ref: FragmentRefSchema
  })).max(50),
  suggested_next_step: z.object({
    title: z.string().min(1).max(300),
    type: z.enum(['CALL', 'MEETING', 'SHOWING', 'FOLLOW_UP', 'OTHER']),
    due_hint: z.string().max(120).nullable(),
    rationale: z.string().min(1).max(1000),
    fragment_ref: FragmentRefSchema
  }).nullable(),
  checklist: z.array(z.object({
    item: z.string().min(1).max(300),
    status: z.enum(['DONE', 'MISSED', 'UNCLEAR']),
    fragment_ref: FragmentRefSchema
  })).max(30),
  fragments: z.array(z.object({
    ref_id: z.string().min(1).max(64),
    start_sec: z.number().min(0).nullable(),
    end_sec: z.number().min(0).nullable(),
    quote: z.string().min(1).max(1000),
    confidence_note: z.string().max(300).nullable()
  })).max(100),
  uncertainties: z.array(z.object({
    area: z.string().min(1).max(200),
    reason: z.string().min(1).max(500),
    fragment_ref: FragmentRefSchema
  })).max(50),
  limitations: z.object({
    speaker_diarization_available: z.boolean(),
    language_notes: z.string().min(1).max(500)
  })
});

export const CALL_AI_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'summary',
    'needs',
    'agreements',
    'objections',
    'suggested_next_step',
    'checklist',
    'fragments',
    'uncertainties',
    'limitations'
  ],
  properties: {
    summary: { type: 'string' },
    needs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'fragment_ref'],
        properties: {
          text: { type: 'string' },
          fragment_ref: { type: ['string', 'null'] }
        }
      }
    },
    agreements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'confirmed', 'fragment_ref'],
        properties: {
          text: { type: 'string' },
          confirmed: { type: 'boolean' },
          fragment_ref: { type: ['string', 'null'] }
        }
      }
    },
    objections: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'fragment_ref'],
        properties: {
          text: { type: 'string' },
          fragment_ref: { type: ['string', 'null'] }
        }
      }
    },
    suggested_next_step: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'type', 'due_hint', 'rationale', 'fragment_ref'],
          properties: {
            title: { type: 'string' },
            type: { type: 'string', enum: ['CALL', 'MEETING', 'SHOWING', 'FOLLOW_UP', 'OTHER'] },
            due_hint: { type: ['string', 'null'] },
            rationale: { type: 'string' },
            fragment_ref: { type: ['string', 'null'] }
          }
        }
      ]
    },
    checklist: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['item', 'status', 'fragment_ref'],
        properties: {
          item: { type: 'string' },
          status: { type: 'string', enum: ['DONE', 'MISSED', 'UNCLEAR'] },
          fragment_ref: { type: ['string', 'null'] }
        }
      }
    },
    fragments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref_id', 'start_sec', 'end_sec', 'quote', 'confidence_note'],
        properties: {
          ref_id: { type: 'string' },
          start_sec: { type: ['number', 'null'] },
          end_sec: { type: ['number', 'null'] },
          quote: { type: 'string' },
          confidence_note: { type: ['string', 'null'] }
        }
      }
    },
    uncertainties: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['area', 'reason', 'fragment_ref'],
        properties: {
          area: { type: 'string' },
          reason: { type: 'string' },
          fragment_ref: { type: ['string', 'null'] }
        }
      }
    },
    limitations: {
      type: 'object',
      additionalProperties: false,
      required: ['speaker_diarization_available', 'language_notes'],
      properties: {
        speaker_diarization_available: { type: 'boolean' },
        language_notes: { type: 'string' }
      }
    }
  }
};

export function validateCallAiResult(raw) {
  const parsed = CallAiStructuredOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const err = new Error(`Невалидная структура ответа ИИ: ${issue?.path?.join('.') || 'root'} (${issue?.message || 'schema mismatch'})`);
    err.code = 'INVALID_AI_OUTPUT';
    err.kind = 'PERMANENT';
    throw err;
  }
  return parsed.data;
}
