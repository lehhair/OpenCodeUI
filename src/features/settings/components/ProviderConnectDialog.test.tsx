import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const selectMock = vi.hoisted(() => vi.fn())
const useControllerMock = vi.hoisted(() => vi.fn())

vi.mock('../../../hooks/useProviderConnectionController', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../hooks/useProviderConnectionController')>()
  return { ...actual, useProviderConnectionController: useControllerMock }
})

import { ProviderConnectDialog } from './ProviderConnectDialog'

function externalMethod(field: Record<string, unknown>) {
  return {
    type: 'external',
    id: 'adc',
    label: 'Google Cloud credentials',
    form: [{ key: 'project', type: 'string', title: 'Google Cloud project', required: true, ...field }],
  }
}

function renderDialog(method: ReturnType<typeof externalMethod>) {
  useControllerMock.mockReturnValue({
    loading: false,
    integration: { name: 'Google Vertex' },
    methods: [method],
    methodIndex: 0,
    currentMethod: method,
    authorization: undefined,
    state: 'form',
    error: undefined,
    busy: false,
    select: selectMock,
    reset: vi.fn(),
    retry: vi.fn(),
    open: vi.fn(),
    connectKey: vi.fn(),
    completeCode: vi.fn(),
  })
  return render(<ProviderConnectDialog isOpen onClose={vi.fn()} initialProvider="google-vertex" />)
}

describe('ProviderConnectDialog external method form', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('allows entering a value when options are empty and the field is custom', () => {
    renderDialog(externalMethod({ options: [], custom: true, placeholder: 'Project ID' }))

    const input = screen.getByPlaceholderText('Project ID')
    fireEvent.change(input, { target: { value: 'my-project' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(selectMock).toHaveBeenCalledWith(0, { project: 'my-project' })
  })

  it('offers listed values first and reveals a custom input on demand', () => {
    renderDialog(
      externalMethod({
        options: [{ value: 'demo-project', label: 'demo-project' }],
        custom: true,
        placeholder: 'Project ID',
      }),
    )

    expect(screen.queryByPlaceholderText('Project ID')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Enter a custom value' }))

    const input = screen.getByPlaceholderText('Project ID')
    fireEvent.change(input, { target: { value: 'other-project' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(selectMock).toHaveBeenCalledWith(0, { project: 'other-project' })
  })

  it('submits a listed value without extra input', () => {
    renderDialog(
      externalMethod({
        options: [{ value: 'demo-project', label: 'demo-project' }],
        custom: true,
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'demo-project' }))

    expect(selectMock).toHaveBeenCalledWith(0, { project: 'demo-project' })
  })
})
