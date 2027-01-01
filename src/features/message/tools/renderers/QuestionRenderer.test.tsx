import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { QuestionRenderer } from './QuestionRenderer'
import type { ToolViewPart } from '../types'

function questionErrorPart(): ToolViewPart {
  return {
    type: 'tool',
    id: 'question-1',
    name: 'question',
    messageID: 'message-1',
    state: {
      status: 'error',
      input: { questions: [{ question: 'Pick one?', options: [{ label: 'A', description: '' }] }] },
      error: { type: 'QuestionError', message: 'User cancelled' },
      metadata: {},
    },
    time: { created: 1, completed: 2 },
  }
}

describe('QuestionRenderer', () => {
  it('shows the error text when the question tool fails', () => {
    render(<QuestionRenderer part={questionErrorPart()} data={{ error: 'User cancelled', failed: true }} />)

    expect(screen.getByText('User cancelled')).toBeInTheDocument()
  })
})
