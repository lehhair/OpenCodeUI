// ============================================
// McpPanel - MCP 服务器管理面板
// 显示所有 MCP 服务器状态，支持连接/断开/认证
// 支持添加新服务器
// ============================================

import { memo, useState, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PlugIcon,
  RetryIcon,
  KeyIcon,
  ExternalLinkIcon,
  AlertCircleIcon,
  CheckIcon,
  SpinnerIcon,
  PlusIcon,
  CloseIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  FileIcon,
} from './Icons'
import { getMcpStatus, getMcpResources, connectMcpServer, disconnectMcpServer, addMcpServer } from '../api/mcp'
import { buildClaudeMemMcpPreset, type ClaudeMemPresetMode } from '../api/claudeMem'
import { getIntegration, connectIntegrationOauth } from '../api/integration'
import { subscribeToEvents } from '../api/events'
import { openExternalUrl } from '../utils/externalUrl'
import type { MCPResourceEntry, MCPStatus, McpServerConfig } from '../types/api/mcp'
import { useDirectory } from '../hooks'
import { logger } from '../utils/logger'
import { apiErrorHandler } from '../utils'

// ============================================
// Types
// ============================================

interface ServerEntry {
  name: string
  status: MCPStatus
  /** needs_auth 服务器的 OAuth integration（官方 useMcpToggle 的授权入口） */
  integrationID?: string
  resources: MCPResourceEntry[]
}

// ============================================
// McpPanel Component
// ============================================

interface McpPanelProps {
  isResizing?: boolean
}

export const McpPanel = memo(function McpPanel({ isResizing: _isResizing }: McpPanelProps) {
  const { t } = useTranslation(['components', 'common'])
  const { currentDirectory } = useDirectory()
  const [servers, setServers] = useState<ServerEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [resourceError, setResourceError] = useState<string | null>(null)

  // 加载 MCP 状态
  const loadStatus = useCallback(async () => {
    try {
      setError(null)
      const statusResponse = await getMcpStatus(currentDirectory)
      logger.log('[McpPanel] Status:', statusResponse)

      let resourcesByClient = new Map<string, MCPResourceEntry[]>()
      try {
        const resourceResponse = await getMcpResources(currentDirectory)
        // v2 的 catalog 按 server 归组，展开成资源数组后统一分组
        resourcesByClient = groupResourcesByClient(Object.values(resourceResponse).flatMap(group => group.resources))
        setResourceError(null)
      } catch (err) {
        apiErrorHandler('load MCP resources', err)
        setResourceError(t('mcpPanel.failedToLoadResources'))
      }

      // 构建 server entries
      const entries: ServerEntry[] = statusResponse.map(server => ({
        name: server.name,
        status: server.status,
        integrationID: server.integrationID,
        resources: resourcesByClient.get(server.name) ?? [],
      }))

      // 按名称排序
      entries.sort((a, b) => a.name.localeCompare(b.name))
      setServers(entries)
    } catch (err) {
      apiErrorHandler('load MCP status', err)
      setError(t('mcpPanel.failedToLoad'))
    } finally {
      setLoading(false)
    }
  }, [currentDirectory, t])

  // 初始加载
  useEffect(() => {
    loadStatus()
  }, [loadStatus])

  // 断线重连后重拉：断线窗口错过的事件不补发，不重拉就会停在断线前的状态，
  // 只能刷新整页 —— 与 PluginsPanel / WorktreePanel 同一条补偿链
  useEffect(() => {
    return subscribeToEvents({
      onReconnected: () => {
        void loadStatus()
      },
    })
  }, [loadStatus])

  // 刷新
  const handleRefresh = useCallback(() => {
    setLoading(true)
    loadStatus()
  }, [loadStatus])

  // 连接服务器
  const handleConnect = useCallback(
    async (name: string) => {
      setActionLoading(name)
      try {
        await connectMcpServer(name, currentDirectory)
        // 等一下让后端处理完
        await new Promise(r => setTimeout(r, 500))
        await loadStatus()
      } catch (err) {
        apiErrorHandler('connect MCP server', err)
      } finally {
        setActionLoading(null)
      }
    },
    [currentDirectory, loadStatus],
  )

  // 断开服务器
  const handleDisconnect = useCallback(
    async (name: string) => {
      setActionLoading(name)
      try {
        await disconnectMcpServer(name, currentDirectory)
        await new Promise(r => setTimeout(r, 500))
        await loadStatus()
      } catch (err) {
        apiErrorHandler('disconnect MCP server', err)
      } finally {
        setActionLoading(null)
      }
    },
    [currentDirectory, loadStatus],
  )

  /**
   * 处理需要认证的服务器（官方 providers/connect/mcp.ts:42-52 同款）。
   *
   * needs_auth 的远程 MCP 走它自己 integration 的 OAuth：
   * integration.get → 找一个**无表单字段**的 oauth 方法 → oauth.connect
   * 拿授权 URL → 拉起浏览器。没有 integrationID 的服务器退回 connect。
   */
  const handleAuth = useCallback(
    async (name: string) => {
      setActionLoading(name)
      try {
        const server = servers.find(entry => entry.name === name)
        const integrationID = server?.integrationID
        if (!integrationID) {
          await connectMcpServer(name, currentDirectory)
        } else {
          const integration = await getIntegration(integrationID, currentDirectory)
          const method = integration?.methods.find(item => item.type === 'oauth' && !item.form?.length)
          if (!method || method.type !== 'oauth') {
            throw new Error(t('mcpPanel.authInteractiveForm', { name }))
          }
          const attempt = await connectIntegrationOauth(integrationID, method.id, undefined, currentDirectory)
          await openExternalUrl(attempt.url)
        }
        await new Promise(r => setTimeout(r, 500))
        await loadStatus()
      } catch (err) {
        apiErrorHandler('MCP auth', err)
      } finally {
        setActionLoading(null)
      }
    },
    [servers, currentDirectory, loadStatus, t],
  )

  // 添加新服务器
  const handleAddServer = useCallback(
    async (name: string, config: McpServerConfig) => {
      setActionLoading('__adding__')
      try {
        await addMcpServer(name, config, currentDirectory)
        setShowAddForm(false)
        await new Promise(r => setTimeout(r, 500))
        await loadStatus()
      } catch (err) {
        apiErrorHandler('add MCP server', err)
        throw err
      } finally {
        setActionLoading(null)
      }
    },
    [currentDirectory, loadStatus],
  )

  // ============================================
  // Render
  // ============================================

  return (
    <div className="flex flex-col h-full bg-bg-100">
      {/* Header */}
      <div className="relative flex h-10 items-center justify-between px-3">
        <div className="flex h-6 min-w-0 items-center gap-1.5 text-text-100 text-[length:var(--fs-xs)] font-medium">
          <span>{t('mcpPanel.title')}</span>
          {!loading && (
            <span className="inline-flex h-4 items-center text-[length:var(--fs-xs)] leading-none text-text-400">
              ({servers.length})
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowAddForm(true)}
            disabled={showAddForm}
            aria-label={t('mcpPanel.addServer')}
            className="inline-flex h-6 w-6 items-center justify-center text-text-400 hover:bg-bg-200/50 rounded-md hover:text-text-100 transition-colors disabled:opacity-50"
            title={t('mcpPanel.addServer')}
          >
            <PlusIcon size={12} />
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            aria-label={t('common:refresh')}
            className="inline-flex h-6 w-6 items-center justify-center text-text-400 hover:bg-bg-200/50 rounded-md hover:text-text-100 transition-colors disabled:opacity-50"
            title={t('common:refresh')}
          >
            <RetryIcon size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="pointer-events-none absolute inset-x-3 bottom-0 h-px bg-border-200/30" />
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {/* Add Server Form */}
        {showAddForm && (
          <AddServerForm
            onSubmit={handleAddServer}
            onCancel={() => setShowAddForm(false)}
            isLoading={actionLoading === '__adding__'}
          />
        )}

        {loading && servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-text-400 text-[length:var(--fs-base)] gap-2">
            <SpinnerIcon size={20} className="animate-spin opacity-50" />
            <span>{t('mcpPanel.loadingServers')}</span>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center h-full text-text-400 text-[length:var(--fs-base)] gap-2">
            <AlertCircleIcon size={20} className="text-danger-100" />
            <span>{error}</span>
            <button
              type="button"
              onClick={handleRefresh}
              className="px-3 py-1.5 text-[length:var(--fs-sm)] bg-bg-200/50 hover:bg-bg-200 text-text-200 rounded-md transition-colors"
            >
              {t('common:retry')}
            </button>
          </div>
        ) : servers.length === 0 && !showAddForm ? (
          <div className="flex flex-col items-center justify-center h-full text-text-400 text-[length:var(--fs-base)] gap-2 px-4 text-center">
            <PlugIcon size={24} className="opacity-30" />
            <span>{t('mcpPanel.noServers')}</span>
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="px-3 py-1.5 text-[length:var(--fs-sm)] bg-bg-200/50 hover:bg-bg-200 text-text-200 rounded-md transition-colors"
            >
              {t('mcpPanel.addServer')}
            </button>
          </div>
        ) : (
          <div className="p-1">
            {resourceError && (
              <div className="mx-1 mb-1 flex items-center gap-1.5 rounded-md bg-warning-bg/50 px-2 py-1.5 text-[length:var(--fs-sm)] text-warning-100">
                <AlertCircleIcon size={13} />
                <span>{resourceError}</span>
              </div>
            )}
            {servers.map(server => (
              <ServerItem
                key={server.name}
                server={server}
                isLoading={actionLoading === server.name}
                onConnect={handleConnect}
                onDisconnect={handleDisconnect}
                onAuth={handleAuth}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
})

/**
 * 按 MCP 服务器归组资源。
 *
 * v2 的每条资源自带 `server` 字段（`{ server, name, uri, ... }`），
 * 因此直接按该字段分组，无需像 v1 那样依赖 client 标识。
 */
function groupResourcesByClient(resources: MCPResourceEntry[]): Map<string, MCPResourceEntry[]> {
  const groups = new Map<string, MCPResourceEntry[]>()

  for (const resource of resources) {
    const items = groups.get(resource.server) ?? []
    items.push(resource)
    groups.set(resource.server, items)
  }

  for (const items of groups.values()) {
    items.sort((a, b) => a.name.localeCompare(b.name))
  }

  return groups
}

// ============================================
// AddServerForm Component
// ============================================

interface AddServerFormProps {
  onSubmit: (name: string, config: McpServerConfig) => Promise<void>
  onCancel: () => void
  isLoading: boolean
}

const AddServerForm = memo(function AddServerForm({ onSubmit, onCancel, isLoading }: AddServerFormProps) {
  const { t } = useTranslation(['components', 'common'])
  const [serverType, setServerType] = useState<'local' | 'remote'>('local')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [url, setUrl] = useState('')
  const [selectedPreset, setSelectedPreset] = useState<ClaudeMemPresetMode | null>(null)
  const [error, setError] = useState<string | null>(null)

  const applyClaudeMemPreset = (mode: ClaudeMemPresetMode) => {
    const preset = buildClaudeMemMcpPreset(mode)
    setError(null)
    setSelectedPreset(mode)
    setName(preset.name)
    if (preset.mode === 'local') {
      setServerType('local')
      setCommand(preset.commandLine ?? '')
      setUrl('')
    } else {
      setServerType('remote')
      setUrl(preset.url ?? '')
      setCommand('')
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!name.trim()) {
      setError(t('mcpPanel.nameRequired'))
      return
    }

    try {
      if (serverType === 'local') {
        if (!command.trim()) {
          setError(t('mcpPanel.commandRequired'))
          return
        }
        // 解析命令为数组
        const cmdParts = command.trim().split(/\s+/)
        await onSubmit(name.trim(), {
          type: 'local',
          command: cmdParts,
        })
      } else {
        if (!url.trim()) {
          setError(t('mcpPanel.urlRequired'))
          return
        }
        await onSubmit(name.trim(), {
          type: 'remote',
          url: url.trim(),
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('mcpPanel.failedToAdd'))
    }
  }

  return (
    <form onSubmit={handleSubmit} className="m-3 rounded-lg border border-border-200/60 bg-bg-100/50 p-3">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[length:var(--fs-base)] font-medium text-text-100">{t('mcpPanel.addMcpServer')}</span>
        <button
          type="button"
          onClick={onCancel}
          className="p-1 hover:bg-bg-200/50 rounded-md text-text-400 hover:text-text-100 transition-colors"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      {/* Quick Presets */}
      <div className="mb-3">
        <div className="mb-1 text-[length:var(--fs-xs)] text-text-400">{t('mcpPanel.quickPresets')}</div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => applyClaudeMemPreset('local')}
            className={`px-2 py-1 text-[length:var(--fs-xs)] rounded-md transition-colors border ${
              selectedPreset === 'local'
                ? 'bg-accent-main-100/20 text-accent-main-100 border-accent-main-100/50'
                : 'bg-bg-200/50 text-text-300 border-transparent hover:bg-bg-200'
            }`}
          >
            {t('mcpPanel.claudeMemLocalPreset')}
          </button>
          <button
            type="button"
            onClick={() => applyClaudeMemPreset('hosted')}
            className={`px-2 py-1 text-[length:var(--fs-xs)] rounded-md transition-colors border ${
              selectedPreset === 'hosted'
                ? 'bg-accent-main-100/20 text-accent-main-100 border-accent-main-100/50'
                : 'bg-bg-200/50 text-text-300 border-transparent hover:bg-bg-200'
            }`}
          >
            {t('mcpPanel.claudeMemHostedPreset')}
          </button>
        </div>
        {selectedPreset === 'local' && (
          <p className="mt-1.5 text-[length:var(--fs-xs)] text-text-400">{t('mcpPanel.claudeMemLocalHint')}</p>
        )}
        {selectedPreset === 'hosted' && (
          <p className="mt-1.5 text-[length:var(--fs-xs)] text-text-400">{t('mcpPanel.claudeMemHostedHint')}</p>
        )}
      </div>

      {/* Server Type Toggle */}
      <div className="flex gap-2 mb-3">
        <button
          type="button"
          onClick={() => {
            setSelectedPreset(null)
            setServerType('local')
          }}
          className={`flex-1 px-3 py-1.5 text-[length:var(--fs-sm)] rounded-md transition-colors ${
            serverType === 'local'
              ? 'bg-accent-main-100/20 text-accent-main-100 border border-accent-main-100/50'
              : 'bg-bg-200/50 text-text-300 border border-transparent hover:bg-bg-200'
          }`}
        >
          {t('mcpPanel.local')}
        </button>
        <button
          type="button"
          onClick={() => {
            setSelectedPreset(null)
            setServerType('remote')
          }}
          className={`flex-1 px-3 py-1.5 text-[length:var(--fs-sm)] rounded-md transition-colors ${
            serverType === 'remote'
              ? 'bg-accent-main-100/20 text-accent-main-100 border border-accent-main-100/50'
              : 'bg-bg-200/50 text-text-300 border border-transparent hover:bg-bg-200'
          }`}
        >
          {t('mcpPanel.remote')}
        </button>
      </div>

      {/* Name Input */}
      <div className="mb-2">
        <input
          type="text"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder={t('mcpPanel.serverName')}
          className="w-full px-2 py-1.5 text-[length:var(--fs-sm)] bg-bg-000 border border-border-200 rounded-md text-text-100 placeholder-text-500 focus:border-accent-main-100 focus-visible:ring-1 focus-visible:ring-accent-main-100/40 focus-visible:ring-inset"
        />
      </div>

      {/* Local: Command Input */}
      {serverType === 'local' && (
        <div className="mb-2">
          <input
            type="text"
            value={command}
            onChange={e => setCommand(e.target.value)}
            placeholder={t('mcpPanel.commandPlaceholder')}
            className="w-full px-2 py-1.5 text-[length:var(--fs-sm)] bg-bg-000 border border-border-200 rounded-md text-text-100 placeholder-text-500 focus:border-accent-main-100 focus-visible:ring-1 focus-visible:ring-accent-main-100/40 focus-visible:ring-inset"
          />
        </div>
      )}

      {/* Remote: URL Input */}
      {serverType === 'remote' && (
        <div className="mb-2">
          <input
            type="text"
            value={url}
            onChange={e => setUrl(e.target.value)}
            placeholder={t('mcpPanel.urlPlaceholder')}
            className="w-full px-2 py-1.5 text-[length:var(--fs-sm)] bg-bg-000 border border-border-200 rounded-md text-text-100 placeholder-text-500 focus:border-accent-main-100 focus-visible:ring-1 focus-visible:ring-accent-main-100/40 focus-visible:ring-inset"
          />
        </div>
      )}

      {/* Error */}
      {error && <div className="mb-2 text-[length:var(--fs-sm)] text-danger-100">{error}</div>}

      {/* Submit */}
      <button
        type="submit"
        disabled={isLoading}
        className="w-full px-3 py-1.5 text-[length:var(--fs-sm)] bg-accent-main-100 hover:bg-accent-main-200 text-oncolor-100 rounded-md transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
      >
        {isLoading ? (
          <>
            <SpinnerIcon size={12} className="animate-spin" />
            {t('common:adding')}
          </>
        ) : (
          <>
            <PlusIcon size={12} />
            {t('mcpPanel.addServer')}
          </>
        )}
      </button>
    </form>
  )
})

// ============================================
// ServerItem Component
// ============================================

interface ServerItemProps {
  server: ServerEntry
  isLoading: boolean
  onConnect: (name: string) => void
  onDisconnect: (name: string) => void
  onAuth: (name: string) => void
}

const ServerItem = memo(function ServerItem({ server, isLoading, onConnect, onDisconnect, onAuth }: ServerItemProps) {
  const { t } = useTranslation(['components', 'common'])
  const { name, status } = server
  const [expanded, setExpanded] = useState(false)

  // 获取错误信息（如果有）
  const getErrorMessage = (): string | null => {
    if (status.status === 'failed') {
      return status.error
    }
    return null
  }

  const errorMessage = getErrorMessage()
  const canExpand = Boolean(errorMessage) || server.resources.length > 0

  // 状态颜色和标签
  const getStatusInfo = () => {
    switch (status.status) {
      case 'connected':
        return { color: 'text-success-100', label: t('mcpPanel.connected'), icon: CheckIcon }
      case 'disabled':
        return { color: 'text-text-400', label: t('mcpPanel.disabled'), icon: null }
      case 'failed':
        return { color: 'text-danger-100', label: t('common:failed'), icon: AlertCircleIcon }
      case 'needs_auth':
        return { color: 'text-warning-100', label: t('mcpPanel.needsAuth'), icon: KeyIcon }
      default:
        return { color: 'text-text-400', label: t('common:unknown'), icon: null }
    }
  }

  const statusInfo = getStatusInfo()
  const StatusIcon = statusInfo.icon

  // 渲染操作按钮
  const renderActions = () => {
    if (isLoading) {
      return <SpinnerIcon size={14} className="animate-spin text-text-400" />
    }

    switch (status.status) {
      case 'connected':
        return (
          <button
            onClick={e => {
              e.stopPropagation()
              onDisconnect(name)
            }}
            className="px-2 py-0.5 text-[length:var(--fs-sm)] bg-bg-300/50 hover:bg-danger-bg hover:text-danger-100 text-text-300 rounded-md transition-colors"
          >
            {t('mcpPanel.disconnect')}
          </button>
        )
      case 'disabled':
      case 'failed':
        return (
          <button
            onClick={e => {
              e.stopPropagation()
              onConnect(name)
            }}
            className="px-2 py-0.5 text-[length:var(--fs-sm)] bg-bg-300/50 hover:bg-success-bg hover:text-success-100 text-text-300 rounded-md transition-colors"
          >
            {t('mcpPanel.connect')}
          </button>
        )
      case 'needs_auth':
        return (
          <button
            onClick={e => {
              e.stopPropagation()
              onAuth(name)
            }}
            className="px-2 py-0.5 text-[length:var(--fs-sm)] bg-warning-bg hover:bg-warning-bg/80 text-warning-100 rounded-md transition-colors flex items-center gap-1"
          >
            <ExternalLinkIcon size={10} />
            {t('mcpPanel.authenticate')}
          </button>
        )
      default:
        return null
    }
  }

  // 状态指示器颜色
  const getStatusDotColor = () => {
    switch (status.status) {
      case 'connected':
        return 'bg-success-100'
      case 'disabled':
        return 'bg-text-500'
      case 'failed':
        return 'bg-danger-100'
      case 'needs_auth':
        return 'bg-warning-100'
      default:
        return 'bg-text-500'
    }
  }

  return (
    <div className="group">
      {/* Main row */}
      <div
        className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-bg-200/50 transition-colors"
        onClick={() => canExpand && setExpanded(!expanded)}
      >
        {/* Expand icon only if there are details to show */}
        {canExpand ? (
          <span className="text-text-400 shrink-0 cursor-pointer">
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </span>
        ) : (
          <span className="w-3 shrink-0" />
        )}

        {/* Status indicator */}
        <div className={`w-2 h-2 rounded-full shrink-0 ${getStatusDotColor()}`} />

        {/* Server name */}
        <div className="flex-1 min-w-0">
          <div className="text-[length:var(--fs-base)] text-text-100 truncate">{name}</div>
          <div className={`text-[length:var(--fs-sm)] ${statusInfo.color} flex items-center gap-1`}>
            {StatusIcon && <StatusIcon size={10} />}
            <span>{statusInfo.label}</span>
            {server.resources.length > 0 && (
              <span className="text-text-500 ml-1">
                - {t('mcpPanel.resourceCount', { count: server.resources.length })}
              </span>
            )}
            {errorMessage && !expanded && (
              <span className="text-text-500 ml-1 truncate max-w-[200px]" title={errorMessage}>
                - {errorMessage}
              </span>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0">{renderActions()}</div>
      </div>

      {/* Expanded Error Details */}
      {expanded && errorMessage && (
        <div className="mx-2 mb-1 ml-7 rounded-md bg-danger-bg px-2 py-2 text-[length:var(--fs-sm)] text-text-200 break-words font-mono">
          {errorMessage}
        </div>
      )}

      {expanded && server.resources.length > 0 && (
        <div className="mx-2 mb-1 ml-7 overflow-hidden rounded-md border border-border-100/40 bg-bg-200/25">
          <div className="flex items-center gap-1.5 border-b border-border-100/30 px-2 py-1 text-[length:var(--fs-xs)] font-medium text-text-300">
            <FileIcon size={12} />
            <span>{t('mcpPanel.resources')}</span>
          </div>
          <div className="divide-y divide-border-100/25">
            {server.resources.map(resource => (
              <div key={resource.uri} className="px-2 py-1.5">
                <div className="flex items-center gap-1.5 text-[length:var(--fs-sm)] text-text-100">
                  <span className="truncate">{resource.name}</span>
                  {resource.mimeType && (
                    <span className="shrink-0 rounded bg-bg-300/60 px-1.5 py-0.5 text-[length:var(--fs-xxs)] text-text-400">
                      {resource.mimeType}
                    </span>
                  )}
                </div>
                {resource.description && (
                  <div className="mt-0.5 line-clamp-2 text-[length:var(--fs-xs)] text-text-400">
                    {resource.description}
                  </div>
                )}
                <div className="mt-0.5 truncate font-mono text-[length:var(--fs-xxs)] text-text-500">
                  {resource.uri}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
})
