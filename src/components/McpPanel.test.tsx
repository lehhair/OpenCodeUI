import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { McpPanel } from './McpPanel'

const {
  getMcpStatusMock,
  getMcpResourcesMock,
  addMcpServerMock,
  connectMcpServerMock,
  disconnectMcpServerMock,
  subscribeToEventsMock,
} = vi.hoisted(() => ({
  getMcpStatusMock: vi.fn(),
  getMcpResourcesMock: vi.fn(),
  addMcpServerMock: vi.fn(),
  connectMcpServerMock: vi.fn(),
  disconnectMcpServerMock: vi.fn(),
  subscribeToEventsMock: vi.fn(),
}))

vi.mock('../api/mcp', () => ({
  getMcpStatus: (...args: unknown[]) => getMcpStatusMock(...args),
  getMcpResources: (...args: unknown[]) => getMcpResourcesMock(...args),
  addMcpServer: (...args: unknown[]) => addMcpServerMock(...args),
  connectMcpServer: (...args: unknown[]) => connectMcpServerMock(...args),
  disconnectMcpServer: (...args: unknown[]) => disconnectMcpServerMock(...args),
}))

vi.mock('../api/integration', () => ({
  getIntegration: vi.fn(),
  connectIntegrationOauth: vi.fn(),
}))

vi.mock('../api/events', () => ({
  subscribeToEvents: (...args: unknown[]) => subscribeToEventsMock(...args),
}))

vi.mock('../hooks', () => ({
  useDirectory: () => ({
    currentDirectory: '/workspace/demo',
    addDirectory: vi.fn(),
    setCurrentDirectory: vi.fn(),
  }),
}))

describe('McpPanel Claude-Mem presets', () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    getMcpStatusMock.mockResolvedValue([])
    getMcpResourcesMock.mockResolvedValue({})
    addMcpServerMock.mockResolvedValue(undefined)
    subscribeToEventsMock.mockReturnValue(vi.fn())
  })

  it('fills pinned local and hosted Claude-Mem presets without making any :37777 browser calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    render(<McpPanel />)

    await waitFor(() => {
      expect(getMcpStatusMock).toHaveBeenCalled()
    })

    const addButtons = screen.getAllByRole('button', { name: 'Add Server' })
    fireEvent.click(addButtons[0])

    expect(screen.getByText('Quick Presets')).toBeInTheDocument()

    // Select local preset and verify pinned stdio command
    fireEvent.click(screen.getByRole('button', { name: 'Claude-Mem (Local)' }))
    expect(screen.getByPlaceholderText('Server name')).toHaveValue('claude-mem')
    expect(screen.getByPlaceholderText('Command (e.g., npx -y @modelcontextprotocol/server-github)')).toHaveValue(
      'npx -y claude-mem@17.18.1 mcp',
    )
    expect(screen.getByText(/npx -y claude-mem@17\.18\.1 mcp/)).toBeInTheDocument()

    // Switch to hosted preset and verify pinned URL
    fireEvent.click(screen.getByRole('button', { name: 'Claude-Mem (Hosted)' }))
    expect(screen.getByPlaceholderText('Server name')).toHaveValue('claude-mem-hosted')
    expect(screen.getByPlaceholderText('Server URL (e.g., https://mcp.example.com)')).toHaveValue(
      'https://cmem.ai/api/mcp',
    )
    expect(screen.getByText(/cmem\.ai\/oauth\/register/)).toBeInTheDocument()

    // Submit hosted preset through OpenCode addMcpServer API (zero direct :37777 fetch)
    const submitButton = screen.getAllByRole('button', { name: 'Add Server' }).at(-1)
    expect(submitButton).toBeDefined()
    fireEvent.click(submitButton as HTMLElement)

    await waitFor(() => {
      expect(addMcpServerMock).toHaveBeenCalledWith(
        'claude-mem-hosted',
        { type: 'remote', url: 'https://cmem.ai/api/mcp' },
        '/workspace/demo',
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('renders Chinese translations for Claude-Mem presets when locale is zh-CN', async () => {
    await i18n.changeLanguage('zh-CN')
    render(<McpPanel />)

    await waitFor(() => {
      expect(getMcpStatusMock).toHaveBeenCalled()
    })

    fireEvent.click(screen.getAllByRole('button', { name: '添加服务器' })[0])

    expect(screen.getByText('快速预设')).toBeInTheDocument()
    const localBtn = screen.getByRole('button', { name: 'Claude-Mem（本地）' })
    expect(localBtn).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Claude-Mem（云端）' })).toBeInTheDocument()

    fireEvent.click(localBtn)
    expect(screen.getByText(/本地 SQLite\/FTS5 读取无需 API Key/)).toBeInTheDocument()
  })
})
