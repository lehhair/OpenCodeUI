import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionMoveDialog } from './SessionMoveDialog'
import { notificationStore } from '../../store/notificationStore'

const mocks = vi.hoisted(() => ({
  getCurrentProject: vi.fn(),
  getPath: vi.fn(),
  getProjects: vi.fn(),
  moveSession: vi.fn(),
  listWorktreeEntries: vi.fn(),
  createWorktree: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  getCurrentProject: mocks.getCurrentProject,
  getPath: mocks.getPath,
  getProjects: mocks.getProjects,
  moveSession: mocks.moveSession,
}))

vi.mock('../../api/worktree', () => ({
  listWorktreeEntries: mocks.listWorktreeEntries,
  createWorktree: mocks.createWorktree,
}))

vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}))

const PROJECT = { id: 'proj-1', canonical: 'E:/repo' }

describe('SessionMoveDialog（目录缺失恢复复用）', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.getProjects.mockResolvedValue([PROJECT])
    mocks.getCurrentProject.mockResolvedValue(PROJECT)
    mocks.getPath.mockResolvedValue({ directory: 'E:/new-place' })
    mocks.listWorktreeEntries.mockResolvedValue([{ directory: 'E:/repo-wt' }])
    mocks.moveSession.mockResolvedValue(undefined)
  })

  it('已知 projectID 时不再用缺失目录解析项目，并能列出项目根与已有 worktree', async () => {
    render(
      <SessionMoveDialog
        isOpen
        onClose={vi.fn()}
        sessionId="remote::ses_1"
        serverId="remote"
        directory="E:/missing-folder"
        projectID="proj-1"
      />,
    )

    expect(await screen.findByText('Local (project root)')).toBeInTheDocument()
    expect(screen.getByText('repo-wt')).toBeInTheDocument()
    expect(mocks.getCurrentProject).not.toHaveBeenCalled()
    expect(mocks.getProjects).toHaveBeenCalledWith(undefined, 'remote')
    expect(mocks.listWorktreeEntries).toHaveBeenCalledWith('proj-1', 'remote')

    fireEvent.click(screen.getByText('Local (project root)'))
    await waitFor(() => {
      expect(mocks.moveSession).toHaveBeenCalledWith('remote::ses_1', 'E:/repo', 'remote')
    })
  })

  it('自定义目录先经服务器确认再移动，并回调新目录', async () => {
    const onMoved = vi.fn()
    const onClose = vi.fn()
    render(
      <SessionMoveDialog
        isOpen
        onClose={onClose}
        sessionId="remote::ses_1"
        serverId="remote"
        directory="E:/missing-folder"
        projectID="proj-1"
        allowCustomPath
        onMoved={onMoved}
      />,
    )

    fireEvent.change(await screen.findByPlaceholderText('Absolute path to another directory'), {
      target: { value: 'E:/new-place' },
    })
    fireEvent.click(screen.getByText('Move here'))

    await waitFor(() => {
      expect(mocks.moveSession).toHaveBeenCalledWith('remote::ses_1', 'E:/new-place', 'remote')
    })
    expect(mocks.getPath).toHaveBeenCalledWith('E:/new-place', 'remote')
    expect(onMoved).toHaveBeenCalledWith('E:/new-place')
    expect(onClose).toHaveBeenCalled()
  })

  it('目标目录不存在时不移动，并提示目录不可用', async () => {
    const showToast = vi.spyOn(notificationStore, 'showToast').mockImplementation(() => undefined)
    const locationError = Object.assign(new Error('Location not found'), {
      _tag: 'LocationNotFoundError',
      location: { directory: 'E:/nope' },
    })
    mocks.getPath.mockRejectedValue(locationError)

    render(
      <SessionMoveDialog
        isOpen
        onClose={vi.fn()}
        sessionId="remote::ses_1"
        serverId="remote"
        directory="E:/missing-folder"
        projectID="proj-1"
        allowCustomPath
      />,
    )

    fireEvent.change(await screen.findByPlaceholderText('Absolute path to another directory'), {
      target: { value: 'E:/nope' },
    })
    fireEvent.click(screen.getByText('Move here'))

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('error', 'That directory is unavailable', 'Location not found')
    })
    expect(mocks.moveSession).not.toHaveBeenCalled()
    showToast.mockRestore()
  })

  it('移动失败时提示错误，不触发成功回调', async () => {
    const showToast = vi.spyOn(notificationStore, 'showToast').mockImplementation(() => undefined)
    const onMoved = vi.fn()
    mocks.moveSession.mockRejectedValue(new Error('permission denied'))

    render(
      <SessionMoveDialog
        isOpen
        onClose={vi.fn()}
        sessionId="remote::ses_1"
        serverId="remote"
        directory="E:/missing-folder"
        projectID="proj-1"
        onMoved={onMoved}
      />,
    )

    fireEvent.click(await screen.findByText('Local (project root)'))

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('error', 'Could not move this session', 'permission denied')
    })
    expect(onMoved).not.toHaveBeenCalled()
    showToast.mockRestore()
  })
})
