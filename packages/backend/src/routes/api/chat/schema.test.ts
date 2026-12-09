import { describe, expect, it } from 'vitest'

import { chatRequestSchema } from './schema'

const PIPE_ID = '123e4567-e89b-12d3-a456-426614174000'

function assistantRequest(parts: unknown[]) {
  return { messages: [{ role: 'assistant', parts }] }
}

describe('chatRequestSchema', () => {
  it('accepts data-pipeState steps with null appKey and key', () => {
    const result = chatRequestSchema.safeParse(
      assistantRequest([
        {
          type: 'data-pipeState',
          data: {
            pipeId: PIPE_ID,
            steps: [
              {
                id: PIPE_ID,
                appKey: null,
                key: null,
                type: 'trigger',
                position: 1,
                status: 'incomplete',
                parameters: {},
                connectionId: null,
              },
            ],
          },
        },
      ]),
    )
    expect(result.success).toBe(true)
  })

  it('accepts a dynamic picker part whose stepId is not a UUID', () => {
    const result = chatRequestSchema.safeParse(
      assistantRequest([
        {
          type: 'data-dynamicPicker',
          data: { question: 'Which channel?', stepId: 'step-1', key: 'list' },
        },
      ]),
    )
    expect(result.success).toBe(true)
  })

  it('accepts an assistant message with more than 50 parts', () => {
    const parts = Array.from({ length: 80 }, () => ({ type: 'step-start' }))
    expect(chatRequestSchema.safeParse(assistantRequest(parts)).success).toBe(
      true,
    )
  })
})
