import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocationMissingPanel } from './LocationMissingPanel'
import { sessionInfoCache } from '../../store/sessionInfoCache'

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }))

vi.mock('../../api', () => ({ getSession: mocks.getSession }))

vi.mock('./SessionMoveDialog', () => ({
  SessionMoveDialog: (props: {
    isOpen: boolean
    projectID?: string
    serverId?: string
    directory?: string
    allowCustomPath?: boolean
    onMoved?: (destination: string) => void
  }) =>
    props.isOpen ? (
      <div
        data-testid="move-dialog"
        data-project={props.projectID ?? ''}
        data-server={props.serverId ?? ''}
        data-directory={props.directory ?? ''}
        data-custom={String(props.allowCustomPath)}
      >
        <button type="button" onClick={() => props.onMoved?.('/new-place')}>
          confirm-move
        </button>
      </div>
    ) : null,
}))

describe('LocationMissingPanel', () => {
  beforeEach(() => {
    mocks.getSession.mockReset()
    sessionInfoCache.clear()
  })

  it('展示缺失目录与说明，并从会话信息带出项目供移动弹窗使用', async () => {
    mocks.getSession.mockResolvedValue({
      id: 'ses_1',
      projectID: 'proj-9',
      location: { directory: 'E:/missing-folder' },
      time: { created: 1, updated: 2 },
    })
    const onMoved = vi.fn()
    render(
      <LocationMissingPanel sessionId="remote::ses_1" serverId="remote" directory="E:/missing-folder" onMoved={onMoved} />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Session folder unavailable')
    expect(screen.getByText('E:/missing-folder')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Move to another directory…'))

    const dialog = await screen.findByTestId('move-dialog')
    expect(dialog).toHaveAttribute('data-project', 'proj-9')
    expect(dialog).toHaveAttribute('data-server', 'remote')
    expect(dialog).toHaveAttribute('data-directory', 'E:/missing-folder')
    expect(dialog).toHaveAttribute('data-custom', 'true')
    expect(mocks.getSession).toHaveBeenCalledWith('remote::ses_1', undefined, 'remote')

    fireEvent.click(screen.getByText('confirm-move'))
    expect(onMoved).toHaveBeenCalledWith('/new-place')
  })

  it('优先复用会话信息缓存，不重复请求 session.get', () => {
    sessionInfoCache.remember('remote', {
      id: 'ses_1',
      projectID: 'proj-cached',
      location: { directory: 'E:/missing-folder' },
      time: { created: 1, updated: 2 },
    } as never)
    render(<LocationMissingPanel sessionId="remote::ses_1" serverId="remote" directory="" onMoved={vi.fn()} />)

    expect(screen.getByRole('alert')).toHaveTextContent('E:/missing-folder')
    fireEvent.click(screen.getByText('Move to another directory…'))
    expect(screen.getByTestId('move-dialog')).toHaveAttribute('data-project', 'proj-cached')
    expect(mocks.getSession).not.toHaveBeenCalled()
  })
})
