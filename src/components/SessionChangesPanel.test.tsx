import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionChangesPanel } from './SessionChangesPanel'
import { changeScopeStore } from '../store/changeScopeStore'
import { layoutStore } from '../store/layoutStore'
import { FullscreenProvider } from '../contexts'

const { getCurrentProject, getSessionDiff, getVcsInfo, getVcsDiff, initVcs } = vi.hoisted(() => ({
  getCurrentProject: vi.fn(),
  getSessionDiff: vi.fn(),
  getVcsInfo: vi.fn(),
  getVcsDiff: vi.fn(),
  initVcs: vi.fn(),
}))

vi.mock('../api/client', () => ({
  getCurrentProject,
}))

vi.mock('../api/vcs', () => ({
  getVcsInfo,
  getVcsDiff,
  initVcs,
}))

vi.mock('../api/session', () => ({
  getSessionDiff,
}))

vi.mock('./DiffViewer', () => ({
  DiffViewer: () => <div data-testid="diff-viewer">diff viewer</div>,
  useDiffViewerData: () => ({
    beforeTokens: null,
    afterTokens: null,
    pairedLines: [],
    unifiedLines: [],
    lineNumberWidth: 1,
  }),
}))

function renderSessionChangesPanel() {
  return render(
    <FullscreenProvider>
      <SessionChangesPanel sessionId="session-1" directory="/repo" />
    </FullscreenProvider>,
  )
}

describe('SessionChangesPanel', () => {
  beforeEach(() => {
    changeScopeStore.clearAll()
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb =>
      window.setTimeout(() => cb(performance.now()), 16),
    )
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      clearTimeout(id)
    })
    getCurrentProject.mockResolvedValue({
      id: 'project-1',
      // v2 的 Project 用 canonical 表示项目根（v1 是 worktree）
      canonical: '/repo',
      vcs: 'git',
      time: { created: 0, updated: 0 },
      sandboxes: [],
    })
    getVcsInfo.mockResolvedValue({
      // v2 的 branch 是 { current?, default? }
      branch: { current: 'feature/test', default: 'main' },
    })
    getVcsDiff.mockImplementation(async mode => {
      if (mode === 'branch') {
        return [
          {
            file: 'src/branch.ts',
            before: 'const branch = 1',
            after: 'const branch = 2',
            additions: 1,
            deletions: 1,
          },
        ]
      }

      return [
        {
          file: 'src/git.ts',
          before: 'const git = 1',
          after: 'const git = 2',
          additions: 1,
          deletions: 1,
        },
      ]
    })
    getSessionDiff.mockResolvedValue([
      {
        file: 'src/turn.ts',
        before: 'const turn = 1',
        after: 'const turn = 2',
        additions: 1,
        deletions: 1,
      },
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('loads working-tree (git) diffs by default and shows the first file preview', async () => {
    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    // 官方默认模式是 git → vcs.diff(mode: 'working')
    expect(getVcsDiff).toHaveBeenCalledWith('working', '/repo', undefined)
    expect(screen.getByText('1f')).toBeInTheDocument()
    expect(screen.getAllByText('+1').length).toBeGreaterThan(0)
    expect(screen.getAllByText('-1').length).toBeGreaterThan(0)
    expect(screen.getByTestId('diff-viewer')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Change mode: Git changes/ })).toBeInTheDocument()
    expect(screen.getAllByText('git.ts').length).toBeGreaterThan(0)
  })

  it('switches to last-turn changes on demand via session.diff', async () => {
    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: /Change mode:/ }))

    await act(async () => {
      vi.advanceTimersByTime(48)
      await Promise.resolve()
    })

    fireEvent.click(screen.getByText('Last turn changes'))

    await act(async () => {
      vi.advanceTimersByTime(240)
      await Promise.resolve()
      await Promise.resolve()
    })

    // turn → session.diff(sessionId)，服务端按 session 自身 location 解析，不传 directory
    expect(getSessionDiff).toHaveBeenCalledWith('session-1', undefined)
    expect(changeScopeStore.getMode('session-1')).toBe('turn')
    expect(screen.getByText('1f')).toBeInTheDocument()
    expect(screen.getAllByText('turn.ts').length).toBeGreaterThan(0)
  })

  it('switches to branch changes when available', async () => {
    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: /Change mode:/ }))

    await act(async () => {
      vi.advanceTimersByTime(48)
      await Promise.resolve()
    })

    fireEvent.click(screen.getByText('Branch changes'))

    await act(async () => {
      vi.advanceTimersByTime(240)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getVcsDiff).toHaveBeenCalledWith('branch', '/repo', undefined)
    expect(changeScopeStore.getMode('session-1')).toBe('branch')
    expect(screen.getAllByText('branch.ts').length).toBeGreaterThan(0)
  })

  it('supports keyboard navigation in the change mode menu and exposes toggle state', async () => {
    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: /Change mode:/ }))

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    const menu = screen.getByRole('menu', { name: 'Change mode' })
    // 官方顺序：git → branch → turn；默认选中 git
    const gitChangesOption = screen.getByRole('menuitemradio', { name: 'Git changes' })
    const branchChangesOption = screen.getByRole('menuitemradio', { name: 'Branch changes' })

    expect(gitChangesOption).toHaveFocus()
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(branchChangesOption).toHaveFocus()

    const treeButton = screen.getByRole('button', { name: 'Tree' })
    const listButton = screen.getByRole('button', { name: 'List' })
    const unifiedButton = screen.getByRole('button', { name: 'Unified' })
    const splitButton = screen.getByRole('button', { name: 'Split' })

    expect(treeButton).toHaveAttribute('aria-pressed', 'true')
    expect(unifiedButton).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(listButton)
    fireEvent.click(splitButton)

    expect(listButton).toHaveAttribute('aria-pressed', 'true')
    expect(treeButton).toHaveAttribute('aria-pressed', 'false')
    expect(splitButton).toHaveAttribute('aria-pressed', 'true')
    expect(unifiedButton).toHaveAttribute('aria-pressed', 'false')
  })

  it('opens the change mode menu from ArrowUp with focus on the last option', async () => {
    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    fireEvent.keyDown(screen.getByRole('button', { name: /Change mode:/ }), { key: 'ArrowUp' })

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    // 官方顺序 git → branch → turn，最后一项是 turn
    expect(screen.getByRole('menuitemradio', { name: 'Last turn changes' })).toHaveFocus()
  })

  it('initializes Git from the no-repository state and reloads the changes', async () => {
    getCurrentProject.mockResolvedValueOnce({
      id: 'global',
      canonical: '/repo',
      time: { created: 0, updated: 0 },
      sandboxes: [],
    })
    initVcs.mockResolvedValue(undefined)

    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Initialize Git repository' }))

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // 官方 review 面板调用 vcs.init({ location, provider: 'git' })
    expect(initVcs).toHaveBeenCalledWith('/repo', undefined)
    expect(getCurrentProject.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByRole('button', { name: 'Initialize Git repository' })).toBeNull()
    expect(getVcsDiff).toHaveBeenCalledWith('working', '/repo', undefined)
    expect(screen.getAllByText('git.ts').length).toBeGreaterThan(0)
  })

  it('shows the initialization failure and leaves the action available for retry', async () => {
    getCurrentProject.mockResolvedValueOnce({
      id: 'global',
      canonical: '/repo',
      time: { created: 0, updated: 0 },
      sandboxes: [],
    })
    initVcs.mockRejectedValueOnce(new Error('git is not available'))

    renderSessionChangesPanel()

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Initialize Git repository' }))

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(initVcs).toHaveBeenCalledWith('/repo', undefined)
    expect(screen.getByText('git is not available')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Initialize Git repository' })).not.toBeDisabled()
  })

  it('opens the selected change file in the files panel from the context menu', async () => {
    const openFilePreview = vi.spyOn(layoutStore, 'openFilePreview')

    render(
      <FullscreenProvider>
        <SessionChangesPanel sessionId="session-1" directory="/repo" position="bottom" />
      </FullscreenProvider>,
    )

    await act(async () => {
      vi.runAllTimers()
      await Promise.resolve()
      await Promise.resolve()
    })

    // 默认 git 模式，文件是 git.ts
    const fileButtons = screen.getAllByRole('button', { name: /git\.ts/ })
    fireEvent.contextMenu(fileButtons[0])
    fireEvent.click(screen.getByRole('button', { name: 'Open in Files' }))

    // 预览条目带工作区目录标签（按工作区作用域隔离预览）
    expect(openFilePreview).toHaveBeenCalledWith({ path: 'src/git.ts', name: 'git.ts', directory: '/repo' }, 'bottom')
  })
})
