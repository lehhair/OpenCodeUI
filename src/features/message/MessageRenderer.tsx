import { memo, useState, useRef, useEffect, useEffectEvent, useLayoutEffect, useMemo, useCallback, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { animate } from 'motion/mini'
import { ChevronDownIcon, ChevronRightIcon } from '../../components/Icons'
import { CopyButton, SmoothHeight } from '../../components/ui'
import { useCompositorExpand, useDisclosureScrollLock } from '../../hooks'
import { useNow } from '../../hooks/useNow'
import { useTheme } from '../../hooks/useTheme'
import { useDirectory } from '../../hooks'
import { followShellOutput } from './shellOutput'
import {
  useInlineToolRequests,
  findPermissionRequestForTool,
  findQuestionRequestForTool,
  type TaskChildSessionRef,
} from '../chat/InlineToolRequestContext'
import {
  TextPartView,
  ReasoningPartView,
  ToolPartView,
  FilePartView,
  AgentPartView,
  SkillPartView,
  PathReferencePartView,
  StepFinishPartView,
  RetryPartView,
  CompactionPartView,
  TimelineNoticeView,
  TurnDiffPartView,
  MessageErrorView,
  type StepFinishInfo,
  type NoticeMessage,
} from './parts'
import type { TurnDiffInfo } from '../chat/chatPageModel'
import { CollapsibleUserText, USER_HTML_ARTIFACT_PATTERN } from './CollapsibleUserText'
import { extractToolData, type ToolViewPart } from './tools'
import { ForkActionButton, UndoActionButton } from './MessageActionBar'
import { useMessageActionBarClass } from './useMessageActionBarClass'
import { MSG_SPACING } from './messageSpacing'
import { MessageExpandPanel } from './messageExpand'
import { useMessageExpandRender } from './messageExpandCore'
import type { AssistantContent, AssistantMessage, SessionMessageInfo, UserMessage } from '../../types/api/message'
import { readPromptAttachments } from '../../api/message'
import type { JsonValue } from '@opencode/client/promise'
import { contentEntries, hasVisibleText, idleMessageError, userMessageText } from '../../types/api/message'
import { currentToolFailed } from '../../types/api/toolState'
import { buildDescriptiveToolStepsSummary, isToolPartActive, type ToolEntry } from './toolSummary'
import { useCardEnter } from './streamCardEnter'
import {
  getProcessSplit,
  groupContentForRender,
  type RenderItem,
} from './contentGrouping'

import { resolveTaskChildSessionRef } from '../../utils/taskChildBinding'
import { diffLineStats } from '../../utils/diffUtils'
import { isInterruptedError } from '../../utils/errorMessage'
import {
  ENTRY_GROW_DURATION_MS,
  isEntryGrowComplete,
  markEntryGrowComplete,
  shouldPlayEntryGrow,
} from '../../utils/entryGrow'
import {
  formatDuration,
  formatProcessDuration,
  formatCompletedAt,
  formatDetailedDateTime,
} from '../../utils/formatUtils'
import { lockScrollAroundAnchor } from '../../utils/scrollUtils'
import { useUiDisclosureState } from '../../utils/uiDisclosureState'
import { prefersReducedMotion } from '../../utils/motion'

/**
 * 过程折叠 header：进行中自己走表，只有这一行因计时更新；children 不跟时钟走。
 */
const ProcessCollapseHeader = memo(function ProcessCollapseHeader({
  isActive,
  startedAt,
  durationMs,
  expanded,
  onToggle,
  headerRef,
}: {
  isActive: boolean
  startedAt?: number
  durationMs?: number
  expanded: boolean
  onToggle: () => void
  headerRef: React.RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation('message')
  const now = useNow(1000, isActive && startedAt != null)
  const liveMs = isActive && startedAt != null ? Math.max(0, now - startedAt) : null
  const lastLiveMsRef = useRef(0)
  // 上一次活动时长只用于结束瞬间的回退显示，不驱动调度；改成 state 会让表头每秒多一次 render。
  // eslint-disable-next-line react-hooks/refs -- render-time memo of the last live duration
  if (liveMs != null) lastLiveMsRef.current = liveMs
  // eslint-disable-next-line react-hooks/refs -- see above
  const displayMs = liveMs != null ? liveMs : durationMs != null && durationMs > 0 ? durationMs : lastLiveMsRef.current
  // Working/Worked：整秒无小数；超过 1 分钟带 m（如 3m 12s）
  const durationLabel = formatProcessDuration(displayMs)
  const label = isActive
    ? t('processingWithDuration', { duration: durationLabel })
    : t('processedFor', { duration: durationLabel })

  return (
    <button
      ref={headerRef}
      type="button"
      onClick={onToggle}
      className={`flex w-full items-center gap-1.5 rounded-md ${MSG_SPACING.header} text-left text-[length:var(--fs-sm)] leading-5 text-text-400 hover:bg-bg-200/30 hover:text-text-200 transition-colors`}
    >
      <span className={isActive ? 'reasoning-shimmer-text' : 'text-text-400'}>{label}</span>
      <span className="inline-flex items-center justify-center text-text-500">
        {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
      </span>
    </button>
  )
})

/** 过程折叠块：动画与 tool steps 一致（grid-rows + delayed body） */
export function ProcessCollapseBlock({
  children,
  durationMs,
  startedAt,
  isActive,
  stateKey,
}: {
  children: ReactNode
  durationMs?: number
  startedAt?: number
  isActive: boolean
  stateKey: string
}) {
  const [expanded, setExpanded] = useUiDisclosureState(stateKey, isActive)
  const shouldRenderBody = useMessageExpandRender(expanded)
  const rootRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLButtonElement>(null)
  const unlockScrollRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    setExpanded(isActive, { touched: false, respectUser: true })
  }, [isActive, setExpanded])

  useEffect(() => {
    return () => {
      unlockScrollRef.current?.()
      unlockScrollRef.current = null
    }
  }, [])

  const toggleExpanded = useCallback(() => {
    unlockScrollRef.current?.()
    unlockScrollRef.current = lockScrollAroundAnchor(headerRef.current, {
      observe: rootRef.current,
    })
    setExpanded(!expanded)
  }, [expanded, setExpanded])

  // 进行中默认展开：不要跑 grid 展开动画（否则每条新消息都带动画高度重排）
  // 用户手动折叠/展开、或结束后自动收起时再开动画
  // 挂载本身不另做入场生长——像普通消息一样直接出现
  const animateGrid = !isActive || expanded !== isActive

  return (
    <div ref={rootRef} className="flex flex-col">
      <ProcessCollapseHeader
        isActive={isActive}
        startedAt={startedAt}
        durationMs={durationMs}
        expanded={expanded}
        onToggle={toggleExpanded}
        headerRef={headerRef}
      />
      <MessageExpandPanel open={expanded} animate={animateGrid} clip>
        {shouldRenderBody && <div className={MSG_SPACING.processBody}>{children}</div>}
      </MessageExpandPanel>
    </div>
  )
}

/**
 * 消息内容范围：
 * - all: 正常渲染
 * - process: 只渲染过程部分（进外层折叠块）
 * - final: 只渲染尾部最终 text
 * - inline: 完整渲染（已在外层过程块内）
 */
export type ProcessContentScope = 'all' | 'process' | 'final' | 'inline'

interface MessageRendererProps {
  message: SessionMessageInfo
  allowStreamingLayoutAnimation?: boolean
  /** 回合总时长（毫秒），仅在回合最后一条 assistant 消息上有值 */
  turnDuration?: number
  /**
   * 是否为该用户回合的最后一条可见 assistant。
   * latestOnly 开启时，中间 assistant 不显示 step 完成信息。
   * 未传入时按 true 处理（单条消息场景）。
   */
  isTurnLatestAssistant?: boolean
  /** 过程折叠时的内容范围 */
  processContentScope?: ProcessContentScope
  /**
   * 本条消息的 step 完成信息是否由本实例渲染。
   * 过程折叠时，末尾助手的「过程」截在壳内渲染、正文在壳外单独渲染一份，
   * 这时壳内那份传 false，避免同一条消息出现两行用量。
   */
  stepFinishVisible?: boolean
  /**
   * 本条消息是否负责渲染消息级问题（错误 / 重试）。
   * 同一条 assistant 的过程与 final 正文会分两份渲染，只有一份负责，避免重复。
   */
  messageIssueVisible?: boolean
  onUndo?: (userMessageId: string) => void
  onFork?: (message: SessionMessageInfo, forkMessageId?: string) => Promise<void> | void
  forkMessageId?: string
  canUndo?: boolean
  /** 回合文件变更摘要：渲染在正文末尾、step 信息之前 */
  turnDiff?: TurnDiffInfo
  /** 带服务器前缀的 session key，供 diff 拉取 */
  sessionId?: string | null
  /** 用户消息入场生长完成（供过程壳等待挂载） */
  onEntryGrowComplete?: (messageId: string) => void
}

export const MessageRenderer = memo(function MessageRenderer({
  message,
  allowStreamingLayoutAnimation = false,
  turnDuration,
  isTurnLatestAssistant = true,
  processContentScope = 'all',
  stepFinishVisible = true,
  messageIssueVisible = true,
  onUndo,
  onFork,
  forkMessageId,
  canUndo,
  turnDiff,
  sessionId,
  onEntryGrowComplete,
}: MessageRendererProps) {
  if (message.type === 'user') {
    return (
      <UserMessageView
        message={message}
        onUndo={onUndo}
        onFork={onFork}
        forkMessageId={forkMessageId}
        canUndo={canUndo}
        onEntryGrowComplete={onEntryGrowComplete}
      />
    )
  }

  // 压缩在 v2 里是**独立消息**（不是挂在用户消息上的 part）
  if (message.type === 'compaction') {
    return (
      <div className="flex flex-col w-full">
        <CompactionPartView
          message={message}
          onUndo={onUndo}
          onFork={onFork}
          forkMessageId={forkMessageId}
          canUndo={canUndo}
        />
      </div>
    )
  }

  // `!` shell 命令消息（官方 SessionShellMessage：投影成 shell 工具调用）
  if (message.type === 'shell') {
    return <ShellMessageView message={message} />
  }

  // 失败的 idle 标记：会话级错误（pre-promotion failure 等）渲染成错误卡片
  // （官方 session-ui projection.ts 的 isFailedIdle → Error 卡片）。
  // 这类失败没有任何 assistant 消息，不渲染的话错误永远不可见。
  if (message.type === 'idle') {
    const idleError = idleMessageError(message)
    if (message.outcome === 'failed' && idleError) {
      return (
        <div className="flex flex-col w-full">
          <MessageErrorView
            error={idleError}
            stateKey={`message:${message.id}:error`}
            time={{ created: message.time.created }}
          />
        </div>
      )
    }
    return null
  }

  // 提示行：模型 / agent / 工作目录切换、skill、系统指令、synthetic 上下文
  // （官方 timeline 的 Notice 行；可见性由 chatAreaVisibility.isNoticeMessage 判定）
  if (
    message.type === 'system' ||
    message.type === 'synthetic' ||
    message.type === 'skill' ||
    message.type === 'agent-switched' ||
    message.type === 'model-switched' ||
    message.type === 'location-switched'
  ) {
    return <TimelineNoticeView message={message as NoticeMessage} />
  }

  if (message.type !== 'assistant') return null

  return (
    <AssistantMessageView
      message={message}
      allowStreamingLayoutAnimation={allowStreamingLayoutAnimation}
      turnDuration={turnDuration}
      isTurnLatestAssistant={isTurnLatestAssistant}
      processContentScope={processContentScope}
      stepFinishVisible={stepFinishVisible}
      messageIssueVisible={messageIssueVisible}
      onFork={onFork}
      forkMessageId={forkMessageId}
      turnDiff={turnDiff}
      sessionId={sessionId}
    />
  )
})

// ============================================
// ShellMessageView — `!` shell 命令消息
//
// 官方 SessionShellMessage 直接复用 shell 工具渲染器
//（session-ui/tool-renderer.tsx:1837-1875）：把消息投影成一次 shell
// 工具调用（input=command、output=输出文本、metadata 带 exit）。
// 这里做同样的投影，交给我们既有的 bash/shell 工具管线。
// ============================================

const ShellMessageView = memo(function ShellMessageView({ message }: { message: SessionMessageInfo & { type: 'shell' } }) {
  const { t } = useTranslation('chat')
  const { serverId } = useInlineToolRequests()
  const { currentDirectory } = useDirectory()
  // 运行中 shell 的实时输出跟随（官方 session-ui shell 渲染器同款）：
  // 事件流只在 shell 结束时给最终 output，存活期间靠 shell.output 游标轮询
  const isRunning = message.status === 'running'
  const [streamedOutput, setStreamedOutput] = useState('')
  useEffect(() => {
    if (!isRunning || !message.shellID) return
    return followShellOutput({
      id: message.shellID,
      directory: currentDirectory,
      serverId: serverId || undefined,
      running: true,
      onOutput: setStreamedOutput,
    })
  }, [isRunning, message.shellID, currentDirectory, serverId])
  const outputText = (isRunning && streamedOutput) || message.output?.output || ''
  const exit = typeof message.exit === 'number' ? message.exit : undefined
  const part = useMemo<ToolViewPart>(() => {
    const input = { command: message.command }
    const metadata: Record<string, JsonValue> = { shellID: message.shellID }
    let state: ToolViewPart['state']
    if (message.status === 'running') {
      state = {
        status: 'running',
        input,
        metadata: outputText ? { ...metadata, output: outputText } : metadata,
      }
    } else if (message.status === 'timeout' || message.status === 'killed') {
      state = {
        status: 'error',
        input,
        error: {
          type: 'ShellError',
          message: t(message.status === 'timeout' ? 'shellMessage.timeout' : 'shellMessage.killed'),
        },
        ...(outputText ? { content: [{ type: 'text' as const, text: outputText }] } : {}),
        metadata,
      }
    } else {
      if (exit !== undefined) metadata.exit = exit
      state = {
        status: 'completed',
        input,
        content: [{ type: 'text' as const, text: outputText }],
        metadata,
      }
    }
    return {
      type: 'tool',
      id: message.shellID,
      name: 'shell',
      messageID: message.id,
      state,
      time: { created: message.time.created, completed: message.time.completed },
    }
  }, [message.id, message.shellID, message.command, message.status, exit, outputText, message.time.created, message.time.completed, t])

  return (
    <div className="flex flex-col w-full">
      <ToolPartView
        part={part}
        context={{ messageID: message.id, created: message.time.created, completed: message.time.completed }}
        isFirst
        isLast
      />
    </div>
  )
})

// ============================================
// 入场生长动画 hook — 新消息作为对话流的延续，从 height 0 平滑展开
// 完成后 markEntryGrowComplete，供过程壳「等用户登场完再挂」使用
// ============================================

function useEntryGrowAnimation(
  created: number,
  enabled = true,
  completeId?: string,
  onComplete?: (id: string) => void,
) {
  const ref = useRef<HTMLDivElement>(null)
  const notifyComplete = useEffectEvent((id: string) => onComplete?.(id))

  useLayoutEffect(() => {
    const el = ref.current
    const finish = () => {
      if (!completeId) return
      if (!isEntryGrowComplete(completeId)) markEntryGrowComplete(completeId)
      notifyComplete(completeId)
    }

    // 过程壳内消息禁止入场生长：会连着虚拟行反复 measure，造成整列高度抽搐
    if (!enabled || !el || prefersReducedMotion()) {
      finish()
      return
    }
    // 已完成过（虚拟行复用 remount）或消息太旧：不播，直接放行
    if ((completeId && isEntryGrowComplete(completeId)) || !shouldPlayEntryGrow(created)) {
      finish()
      return
    }

    // 始终把 DOM 还原干净：StrictMode 开发期会双调用 effect（mount→cleanup→mount），
    // 第一次的 WAAPI 动画若不被真正 cancel，会在后台跑完并把固定 height 写回 DOM，
    // 而 cancel 时 finished promise 会 reject，所以无论正常结束还是被取消都要清空。
    const clear = () => {
      el.style.height = ''
      el.style.clipPath = ''
    }

    const targetHeight = el.scrollHeight
    el.style.height = '0px'
    el.style.clipPath = 'inset(0 -100% 0 -100%)'
    const controls = animate(
      el,
      { height: `${targetHeight}px` },
      { duration: ENTRY_GROW_DURATION_MS / 1000, ease: 'easeOut' },
    )
    controls.then(clear)

    return () => {
      // 真停掉动画，避免后台残留写入；再兜底清一次 DOM
      controls.stop()
      clear()
      finish()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return ref
}

// ============================================
// Collapsible User Text
// ============================================

// ============================================
// User Message View
// ============================================

interface UserMessageViewProps {
  message: UserMessage
  onUndo?: (userMessageId: string) => void
  onFork?: (message: SessionMessageInfo, forkMessageId?: string) => Promise<void> | void
  forkMessageId?: string
  canUndo?: boolean
  onEntryGrowComplete?: (messageId: string) => void
}

const UserMessageView = memo(function UserMessageView({
  message,
  onUndo,
  onFork,
  forkMessageId,
  canUndo,
  onEntryGrowComplete,
}: UserMessageViewProps) {
  const { collapseUserMessages, renderUserMarkdown } = useTheme()
  const actionBarClass = useMessageActionBarClass()

  const wrapperRef = useEntryGrowAnimation(message.time.created, true, message.id, onEntryGrowComplete)

  // v2 用户消息自带 text / files / agents，不再有 parts 数组
  const messageText = userMessageText(message)
  const files = message.files ?? []
  const agents = message.agents ?? []
  const skills = message.skills ?? []
  // 路径引用（二进制 / 超 20MB / 拖入的本机文件）不在 files[] 里，只存在
  // metadata.attachments。不渲染的话就是「输入框有胶囊、发出去没了」。
  const pathReferences = useMemo(() => readPromptAttachments(message.metadata), [message.metadata])
  const hasUserHtmlArtifact = renderUserMarkdown && USER_HTML_ARTIFACT_PATTERN.test(messageText)

  return (
    <div
      ref={wrapperRef}
      data-user-html-artifact={hasUserHtmlArtifact ? '' : undefined}
      className={`flex flex-col items-end group ${hasUserHtmlArtifact ? 'w-full' : ''}`}
    >
      <div className="flex flex-col gap-1 items-end w-full">
        {/* 消息文本 */}
        {messageText && (
          <CollapsibleUserText
            text={messageText}
            collapseEnabled={collapseUserMessages}
            renderMarkdown={renderUserMarkdown}
            messageId={message.id}
          />
        )}

        {/* 用户附件 */}
        {(files.length > 0 || agents.length > 0 || skills.length > 0 || pathReferences.length > 0) && (
          <div className="mt-1 flex max-w-full min-w-0 flex-wrap gap-2 justify-end">
            {files.map((file, index) => (
              <FilePartView key={`file:${index}`} file={file} index={index} />
            ))}
            {pathReferences.map((reference, index) => (
              <PathReferencePartView key={`path:${index}`} reference={reference} index={index} />
            ))}
            {agents.map((agent, index) => (
              <AgentPartView key={`agent:${index}`} agent={agent} index={index} />
            ))}
            {skills.map((skill, index) => (
              <SkillPartView key={`skill:${skill.id || index}`} skill={skill} index={index} />
            ))}
          </div>
        )}

        {/* Action buttons — PC 悬浮消息显示；触控设备始终显示 */}
        <div className={actionBarClass}>
          <UndoActionButton messageId={message.id} onUndo={onUndo} canUndo={canUndo} />
          <ForkActionButton message={message} onFork={onFork} forkMessageId={forkMessageId} />
          {/* Copy button */}
          {messageText && <CopyButton text={messageText} position="static" />}
        </div>
      </div>
    </div>
  )
})

// ============================================
// Assistant Message View
// ============================================

/**
 * 助手消息级问题：中断是正常的回合边界（分隔线），不是需要展开的错误卡。
 * 官方 session-ui 同样把 interrupted assistant 渲染成 TurnDivider。
 */
const MessageIssueView = memo(function MessageIssueView({
  error,
  stateKey,
  time,
}: {
  error: NonNullable<AssistantMessage['error']>
  stateKey: string
  time: AssistantMessage['time']
}) {
  const { t } = useTranslation('message')
  if (isInterruptedError(error)) {
    return (
      <div
        role="separator"
        aria-label={t('interrupted')}
        className="flex items-center gap-2 py-1 text-[length:var(--fs-xxs)] text-text-400"
      >
        <span aria-hidden="true" className="h-px flex-1 bg-border-200/50" />
        <span>{t('interrupted')}</span>
        <span aria-hidden="true" className="h-px flex-1 bg-border-200/50" />
      </div>
    )
  }
  return <MessageErrorView error={error} stateKey={stateKey} time={time} />
})

const AssistantMessageView = memo(function AssistantMessageView({
  message,
  allowStreamingLayoutAnimation = false,
  turnDuration,
  isTurnLatestAssistant = true,
  processContentScope = 'all',
  stepFinishVisible = true,
  messageIssueVisible = true,
  onFork,
  forkMessageId,
  turnDiff,
  sessionId,
}: {
  message: AssistantMessage
  allowStreamingLayoutAnimation?: boolean
  turnDuration?: number
  isTurnLatestAssistant?: boolean
  processContentScope?: ProcessContentScope
  stepFinishVisible?: boolean
  messageIssueVisible?: boolean
  onFork?: (message: SessionMessageInfo, forkMessageId?: string) => Promise<void> | void
  forkMessageId?: string
  turnDiff?: TurnDiffInfo
  sessionId?: string | null
}) {
  const { t } = useTranslation('message')
  const { stepFinishDisplay, completedAtFormat, actionsOnLatestAssistantOnly } = useTheme()
  const isStreaming = message.time.completed == null
  // 整轮最新 assistant 才允许显示 step 完成信息（latestOnly 时中间 assistant 全隐藏）
  const allowStepFinishOnMessage = !stepFinishDisplay.latestOnly || isTurnLatestAssistant
  // 分叉/复制：默认只在回合末尾助手消息显示，避免连续多条打断阅读
  // final 位始终显示操作；process/inline 不显示（避免壳内外重复）
  const showMessageActions =
    processContentScope !== 'process' &&
    processContentScope !== 'inline' &&
    (!actionsOnLatestAssistantOnly || isTurnLatestAssistant || processContentScope === 'final')
  const actionBarClass = useMessageActionBarClass()

  // 壳内（process/inline）和壳外 final 都别做 height 0→N：final 也是拆分后新挂载，动画会顶布局
  const allowEntryGrow = processContentScope === 'all'
  const wrapperRef = useEntryGrowAnimation(message.time.created, allowEntryGrow)

  // 收集连续的 tool content 合并渲染；过程折叠时按 scope 拆分
  const renderItems = useMemo(() => {
    const items = groupContentForRender(message)
    if (processContentScope === 'all' || processContentScope === 'inline') return items
    // 流式未完成：整袋当 process，不拆 final
    if (message.time.completed == null) {
      return processContentScope === 'process' ? items : []
    }
    const split = getProcessSplit(message)
    if (processContentScope === 'process') return split.processItems
    if (processContentScope === 'final') return split.finalItems
    return items
  }, [message, processContentScope])

  // 哪些文本 / 推理块已经结束：后面出现了别的 content。
  // 平滑只属于仍处于「打开」状态的最后一块；块一旦结束就直接显示完整内容，
  // 避免后面的工具卡先出现、前面的文字还在追。
  const endedBlockIds = useMemo(() => {
    const ended = new Set<string>()
    const entries = contentEntries(message)
    for (let i = 0; i < entries.length - 1; i += 1) {
      const type = entries[i].content.type
      if (type === 'text' || type === 'reasoning') ended.add(entries[i].id)
    }
    return ended
  }, [message])

  // 复制内容按需拼接：流式每帧把整段正文 join 一遍是纯浪费
  const getCopyText = useMemo(
    () => () =>
      message.content
        .filter(entry => entry.type === 'text')
        .map(entry => entry.text)
        .join(''),
    [message],
  )
  const hasCopyableText = useMemo(
    () => message.content.some(entry => entry.type === 'text' && hasVisibleText(entry)),
    [message],
  )

  // 检查消息级别错误（v2 是结构化对象）
  const messageError = message.error
  const interruptedMessageError = messageError != null && isInterruptedError(messageError)
  /**
   * 错误 / 重试只归属回合最后一步（官方 projection 只在 lastAssistant 上挂 Error / Retry）。
   * 中断是流程里的真实分隔点，不跟随 lastAssistant 规则，但同样由唯一一份渲染负责。
   */
  const showMessageFailure = messageIssueVisible && isTurnLatestAssistant
  const showMessageIssue = messageIssueVisible && (isTurnLatestAssistant || interruptedMessageError)

  // 消息总耗时
  const { created } = message.time
  const completed = message.time.completed ?? message.time.streamed
  const duration = message.time.completed != null ? message.time.completed - created : undefined

  // 工具组上下文对象保持稳定，ToolPartView / ToolGroup 的 memo 才能命中，
  // 流式时不会把整组已完成工具重渲染一遍
  const toolMessageContext = useMemo(
    () => ({ messageID: message.id, created, completed }),
    [message.id, created, completed],
  )

  // agent / model（仅 assistant 消息）
  const agent = message.agent || undefined
  const modelLabel = message.model?.id || undefined

  // step 完成信息（v2 一个 assistant 消息 = 一个 step，tokens / cost / finish 全在消息上）
  const stepFinish = useMemo(() => toStepFinishInfo(message), [message])
  const showStepFinish = allowStepFinishOnMessage && stepFinishVisible && stepFinish != null
  const hasStepFinishData = stepFinish != null

  const showTurnDurationFooter =
    allowStepFinishOnMessage &&
    !isStreaming &&
    !hasStepFinishData &&
    stepFinishDisplay.turnDuration &&
    turnDuration != null &&
    turnDuration > 0
  const showCompletedAtFooter =
    allowStepFinishOnMessage && !isStreaming && !hasStepFinishData && stepFinishDisplay.completedAt && completed != null

  const showRetry = showMessageFailure && message.retry != null
  const showError = showMessageIssue && messageError != null
  if (renderItems.length === 0) {
    // 空内容不占位；但该消息负责的问题仍要显示，
    // 否则「只有过程内容、没有正文」的最后一步会把错误 / 重试整个吞掉。
    if (!showRetry && !showError) return null
    return (
      <div className={`flex flex-col ${MSG_SPACING.stack} w-full`}>
        {showRetry && (
          <RetryPartView retry={message.retry!} stateKey={`message:${message.id}:retry:${message.retry!.attempt}`} />
        )}
        {showError && (
          <MessageIssueView error={messageError!} stateKey={`message:${message.id}:error`} time={message.time} />
        )}
      </div>
    )
  }

  return (
    <div ref={wrapperRef} className={`flex flex-col ${MSG_SPACING.stack} w-full group`}>
      {/* 流式增高走 SmoothHeight 0.12s 补间：贴底跟随时内容丝滑生长。
          不限 scope——过程壳内的流式消息（scope 'process'）同样需要，
          否则壳内文本每 chunk 瞬时撑开，行高抖动且丢失生长动画 */}
      <SmoothHeight isActive={isStreaming && allowStreamingLayoutAnimation}>
        <div className={`flex flex-col ${MSG_SPACING.stack}`}>
          {renderItems.map((item: RenderItem) => {
            if (item.type === 'tool-group') {
              return (
                <ToolGroup
                  key={item.tools[0].id}
                  tools={item.tools}
                  messageContext={toolMessageContext}
                  isStreaming={isStreaming}
                />
              )
            }

            const content = item.content
            switch (content.type) {
              case 'text':
                return (
                  <TextPartView
                    key={item.id}
                    part={content}
                    isStreaming={isStreaming && !endedBlockIds.has(item.id)}
                  />
                )
              case 'reasoning': {
                const reasoningDone = endedBlockIds.has(item.id)
                return (
                  <ReasoningPartView
                    key={item.id}
                    part={content}
                    partID={item.id}
                    isStreaming={isStreaming && !reasoningDone}
                  />
                )
              }
              default:
                return null
            }
          })}

          {/* 回合文件变更：放在正文末尾、step 信息之前，避免和正文分离 */}
          {turnDiff && processContentScope !== 'process' && processContentScope !== 'inline' && (
            <TurnDiffPartView
              sessionId={sessionId ?? null}
              from={turnDiff.from}
              files={turnDiff.files}
              stateKey={`turn-diff:${turnDiff.from}`}
            />
          )}

          {/* step 完成信息：v2 里一个助手消息就是一整个 step，tokens / cost / finish
              全挂在消息上，所以固定放在本消息内容末尾一行。

              以前挂「最后一个可见条目」：末尾是正文（最常见）时整块数据跟着丢，
              只有工具组收尾才显示，过程折叠时还会藏在壳里。 */}
          {stepFinish && showStepFinish && (
            <StepFinishPartView
              part={stepFinish}
              duration={duration}
              turnDuration={turnDuration}
              agent={agent}
              modelLabel={modelLabel}
              completedAt={completed}
            />
          )}
        </div>
      </SmoothHeight>

      {/* 重试状态（v2：助手消息上的 retry 字段） */}
      {showMessageFailure && message.retry && (
        <RetryPartView retry={message.retry} stateKey={`message:${message.id}:retry:${message.retry.attempt}`} />
      )}

      {/* Message-level error：只由该回合最后一步（或中断消息的所属渲染）负责 */}
      {showMessageIssue && messageError && (
        <MessageIssueView error={messageError} stateKey={`message:${message.id}:error`} time={message.time} />
      )}

      {processContentScope !== 'process' &&
        processContentScope !== 'inline' &&
        (showTurnDurationFooter || showCompletedAtFooter) && (
          <div className="flex items-center gap-3 py-0.5 text-[length:var(--fs-xxs)] text-text-500">
            {showTurnDurationFooter && (
              <span>{t('stepFinish.totalDuration', { duration: formatDuration(turnDuration!) })}</span>
            )}
            {showCompletedAtFooter && (
              <span title={formatDetailedDateTime(completed!)}>{formatCompletedAt(completed!, completedAtFormat)}</span>
            )}
          </div>
        )}

      {showMessageActions && hasCopyableText && (
        <div className={actionBarClass}>
          <ForkActionButton message={message} onFork={onFork} forkMessageId={forkMessageId} />
          <CopyButton text={getCopyText} position="static" />
        </div>
      )}
    </div>
  )
})

// ============================================
// Tool Group (连续的 tool content)
// ============================================

interface ToolGroupProps {
  tools: ToolEntry[]
  messageContext: { messageID: string; created: number; completed?: number }
  isStreaming?: boolean
}

/** 用户需要阅读/交互的工具：沉浸模式下这些工具完成后保持展开 */
const READABLE_TOOL_PATTERNS = /bash|\bsh\b|cmd|terminal|shell|write|save|edit|replace|patch|question|ask/i

function isReadableTool(toolName: string): boolean {
  return READABLE_TOOL_PATTERNS.test(toolName.toLowerCase())
}

/** 工具数超过这个值：组内 body 按视口挂载，且不做 grid-rows 过渡 */
const LARGE_TOOL_GROUP_SIZE = 20

const ToolGroup = memo(function ToolGroup({ tools, messageContext, isStreaming }: ToolGroupProps) {
  const { t } = useTranslation('message')
  // 组初次挂载时的工具数：这批由组级入场带出来，之后新增的卡自己播
  const [initialToolCount] = useState(tools.length)
  const { descriptiveToolSteps, inlineToolRequests, immersiveMode, processCollapseEnabled } = useTheme()
  const { serverId, pendingPermissions, pendingQuestions } = useInlineToolRequests()
  const hasPendingInteraction =
    inlineToolRequests &&
    tools.some(tool => {
      const childSession = getTaskChildSessionRef(tool.content, serverId)
      return (
        findPermissionRequestForTool(pendingPermissions, tool.content.id, childSession) ||
        findQuestionRequestForTool(pendingQuestions, tool.content.id, childSession)
      )
    })

  const doneCount = tools.filter(tool => !isToolPartActive(tool.content) && !currentToolFailed(tool.content)).length
  const totalCount = tools.length
  /** 工具数超过这个值：组内 body 按视口挂载，且不做展开动画 */
  const isLargeGroup = totalCount > LARGE_TOOL_GROUP_SIZE
  const isAllDone = !tools.some(tool => isToolPartActive(tool.content))
  const hasActiveTools = tools.some(tool => isToolPartActive(tool.content))
  const stepsSummary = useMemo(
    () => (descriptiveToolSteps ? buildDescriptiveToolStepsSummary(tools, t) : undefined),
    [descriptiveToolSteps, tools, t],
  )

  // 汇总所有成功完成的工具的 diff stats（失败的不算）
  const totalDiffStats = useMemo(() => {
    if (!descriptiveToolSteps) return undefined
    let additions = 0,
      deletions = 0
    for (const tool of tools) {
      if (currentToolFailed(tool.content)) continue
      const data = extractToolData(toToolRenderPart(tool.content, messageContext.messageID))
      const stats = data.diffStats || computePartDiffStats(data)
      if (stats) {
        additions += stats.additions
        deletions += stats.deletions
      }
    }
    return additions || deletions ? { additions, deletions } : undefined
  }, [descriptiveToolSteps, tools, messageContext.messageID])

  // 沉浸模式下：判断工具组是否包含需要用户阅读的工具
  const hasReadableTools = immersiveMode && tools.some(tool => isReadableTool(tool.content.name))
  // 过程折叠：steps 默认收起，只有权限/提问才自动展开
  // 其它模式：活跃/流式/可读工具时展开
  const shouldStartExpanded = processCollapseEnabled
    ? !!hasPendingInteraction
    : !descriptiveToolSteps ||
      hasActiveTools ||
      hasPendingInteraction ||
      (immersiveMode && !!isStreaming && hasReadableTools)

  const groupStateKey = `message:${messageContext.messageID}:tool-group:${tools[0]?.id || 'empty'}`
  const [expanded, setExpanded] = useUiDisclosureState(groupStateKey, shouldStartExpanded)
  const hasAutoExpandedReadableRef = useRef(
    !processCollapseEnabled && shouldStartExpanded && immersiveMode && hasReadableTools,
  )
  const {
    rootRef: stepsRootRef,
    headerRef: stepsHeaderRef,
    withScrollLock: withStepsScrollLock,
  } = useDisclosureScrollLock()

  useEffect(() => {
    if (!descriptiveToolSteps) return

    // 权限/提问：必须展开让用户操作
    if (hasPendingInteraction) {
      setExpanded(true, { touched: false, respectUser: true })
      return
    }

    // 过程折叠：不因 active/streaming 自动展开 steps
    if (processCollapseEnabled) return

    // 沉浸模式下没有可读工具：始终收起
    if (immersiveMode && !hasReadableTools) {
      setExpanded(false, { touched: false, respectUser: true })
      return
    }
    if (hasActiveTools) {
      if (immersiveMode && hasReadableTools) {
        hasAutoExpandedReadableRef.current = true
      }
      setExpanded(true, { touched: false, respectUser: true })
      return
    }
    // 某些可读工具（如 todo）可能首帧已完成，错过 running 态；流仍在继续时也自动展开一次
    if (immersiveMode && isStreaming && hasReadableTools && !hasAutoExpandedReadableRef.current) {
      hasAutoExpandedReadableRef.current = true
      setExpanded(true, { touched: false, respectUser: true })
    }
  }, [
    descriptiveToolSteps,
    processCollapseEnabled,
    hasActiveTools,
    hasPendingInteraction,
    immersiveMode,
    hasReadableTools,
    isStreaming,
    setExpanded,
  ])

  const effectiveExpanded = expanded || hasPendingInteraction
  // Android expand: instant layout + max-height fake; collapse: original grid-rows.
  // Only animate at the steps shell level so nested ToolPartView does not double-animate.
  const {
    contentRef: stepsExpandContentRef,
    layoutOpen: stepsLayoutOpen,
    keepMounted: stepsKeepMounted,
    panelClassName: stepsPanelClassName,
  } = useCompositorExpand(effectiveExpanded, !isLargeGroup)
  // 展开即挂工具行：默认展开时 header 与 body 同帧
  const shouldRenderBody = useMessageExpandRender(stepsKeepMounted)

  // compact: 单工具时用紧凑布局（图标内联，无 timeline 连接线）
  // 不区分 streaming 状态 — 单工具始终 compact，第二个工具到来时再自然过渡到 timeline
  const isSingleCompact = totalCount === 1 && !descriptiveToolSteps
  // steps header: 多工具始终显示；描述型 steps 模式下，单工具也显示
  const showStepsHeader = totalCount > 1 || descriptiveToolSteps

  // 组级入场：header 和第一张卡一起长出来，避免 header 先蹦、卡片再长。
  // 之后新加进来的卡自己播入场（idx >= 初始数量）。
  const {
    ref: groupEnterRef,
    willAnimate: groupWillAnimate,
  } = useCardEnter({
    id: `group:${tools[0]?.id ?? 'empty'}`,
    created: tools[0]?.content.time.created ?? 0,
    enabled: !!isStreaming && showStepsHeader,
  })
  const setGroupRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      groupEnterRef(node)
      stepsRootRef(node)
    },
    [groupEnterRef, stepsRootRef],
  )
  // 只 map 一次：有 header 时受 expand mount 控制，无 header 时始终挂载
  const toolParts =
    !showStepsHeader || shouldRenderBody
      ? tools.map((tool, idx) => (
          <ToolPartView
            key={tool.id}
            part={toToolRenderPart(tool.content, messageContext.messageID)}
            context={messageContext}
            isFirst={idx === 0}
            isLast={idx === tools.length - 1}
            compact={isSingleCompact}
            descriptive={descriptiveToolSteps}
            isStreaming={isStreaming}
            lazyBody={isLargeGroup}
            skipEnter={groupWillAnimate && idx < initialToolCount}
          />
        ))
      : null

  // 统一容器结构 — ToolPartView 始终在同一 React 树位置，
  // streaming→idle / 1→N 工具切换时不 remount，expanded 状态不丢失
  return (
    <div ref={setGroupRootRef} className="flex flex-col">
      {showStepsHeader &&
        (descriptiveToolSteps ? (
          <button
            type="button"
            ref={stepsHeaderRef}
            onClick={() => withStepsScrollLock(() => setExpanded(!expanded))}
            className={`flex w-full items-baseline rounded-md ${MSG_SPACING.header} text-left hover:bg-bg-200/30 transition-colors`}
          >
            <span className="text-[length:var(--fs-sm)] leading-5">
              {stepsSummary?.map((seg, i) => (
                <span
                  key={i}
                  className={
                    seg.type === 'error'
                      ? 'text-danger-100'
                      : seg.type === 'active'
                        ? 'reasoning-shimmer-text'
                        : 'text-text-300'
                  }
                >
                  {seg.text}
                </span>
              ))}
            </span>
            {totalDiffStats && !hasActiveTools && (
              <span className="ml-1.5 inline-flex items-center gap-1 text-[length:var(--fs-xxs)] font-mono font-medium tabular-nums">
                {totalDiffStats.additions > 0 && <span className="text-success-100">+{totalDiffStats.additions}</span>}
                {totalDiffStats.deletions > 0 && <span className="text-danger-100">-{totalDiffStats.deletions}</span>}
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            ref={stepsHeaderRef}
            onClick={() => withStepsScrollLock(() => setExpanded(!expanded))}
            className={`flex items-center gap-1.5 ${MSG_SPACING.header} text-text-400 text-[length:var(--fs-base)] hover:text-text-200 hover:bg-bg-200/30 rounded-md transition-colors`}
          >
            <span className="inline-flex w-[14px] items-center justify-center shrink-0">
              {effectiveExpanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
            </span>
            <span className="inline-flex items-baseline gap-2 whitespace-nowrap">
              <span className="text-[length:var(--fs-md)] font-medium leading-tight">
                {isAllDone
                  ? t('stepsCount', { done: totalCount, total: totalCount })
                  : t('stepsCount', { done: doneCount, total: totalCount })}
              </span>
            </span>
          </button>
        ))}

      {showStepsHeader ? (
        <MessageExpandPanel
          open={stepsLayoutOpen}
          panelClassName={stepsPanelClassName}
          contentRef={stepsExpandContentRef}
          clip
          // 工具很多的组不做 grid-rows 过渡：每一帧都要重排整棵子树，
          // 几十条命令的展开会直接卡死主线程
          animate={!isLargeGroup}
          innerClassName="flex flex-col min-h-0 min-w-0 overflow-hidden"
        >
          {toolParts}
        </MessageExpandPanel>
      ) : (
        <div className="flex flex-col">{toolParts}</div>
      )}
    </div>
  )
}, (prev, next) => {
  if (prev.isStreaming !== next.isStreaming) return false
  const previousContext = prev.messageContext
  const nextContext = next.messageContext
  if (
    previousContext.messageID !== nextContext.messageID ||
    previousContext.created !== nextContext.created ||
    previousContext.completed !== nextContext.completed
  ) {
    return false
  }
  if (prev.tools.length !== next.tools.length) return false
  for (let index = 0; index < prev.tools.length; index += 1) {
    const left = prev.tools[index]
    const right = next.tools[index]
    if (left.id !== right.id || left.content !== right.content) return false
  }
  return true
})

// ============================================
// Helpers
// ============================================

/**
 * 消息级「步骤完成」信息。
 *
 * v2 没有 step-finish part：tokens / cost / finish 都挂在助手消息上。
 * 没有任何可用数据时返回 undefined（不渲染页脚）。
 */
function toStepFinishInfo(message: AssistantMessage): StepFinishInfo | undefined {
  const tokens = message.tokens
  const cost = message.cost ?? 0
  if (!tokens && cost <= 0) return undefined

  return {
    tokens: {
      input: tokens?.input ?? 0,
      output: tokens?.output ?? 0,
      reasoning: tokens?.reasoning ?? 0,
      cache: { read: tokens?.cache?.read ?? 0, write: tokens?.cache?.write ?? 0 },
    },
    cost,
  }
}

/**
 * 原生工具 content → 渲染层工具条目（补上所属 messageID）。
 *
 * 按 content 对象缓存：流式期间只有真正变化的那一条会换引用，
 * 其余工具必须复用同一个 part，否则 ToolPartView 的 memo / useMemo 全部失效，
 * 一帧要重算几十次 input 的 JSON 和 diff。
 */
const toolRenderPartCache = new WeakMap<Extract<AssistantContent, { type: 'tool' }>, ToolViewPart>()

function toToolRenderPart(tool: Extract<AssistantContent, { type: 'tool' }>, messageID: string): ToolViewPart {
  const cached = toolRenderPartCache.get(tool)
  if (cached && cached.messageID === messageID) return cached
  const part = { ...tool, messageID }
  toolRenderPartCache.set(tool, part)
  return part
}

/** task/subagent 工具派出的子 session：metadata 权威值 + 早期绑定表兜底（服务器以 pane 绑定的 serverId 为权威） */
function getTaskChildSessionRef(
  tool: Extract<AssistantContent, { type: 'tool' }>,
  serverId: string,
): TaskChildSessionRef | undefined {
  return resolveTaskChildSessionRef(tool, serverId)
}

/** 从 extractToolData 的结果计算 diff stats（当 metadata 没给 diffStats 时） */
/** 结果按 toolData 缓存：流式每帧重算几十条 diff 是纯浪费 */
const partDiffStatsCache = new WeakMap<object, { additions: number; deletions: number } | undefined>()

function computePartDiffStats(data: {
  diff?: { before: string; after: string } | string
  files?: Array<{ before?: string; after?: string; additions?: number; deletions?: number }>
}): { additions: number; deletions: number } | undefined {
  if (partDiffStatsCache.has(data)) return partDiffStatsCache.get(data)
  const stats = computePartDiffStatsUncached(data)
  partDiffStatsCache.set(data, stats)
  return stats
}

function computePartDiffStatsUncached(data: {
  diff?: { before: string; after: string } | string
  files?: Array<{ before?: string; after?: string; additions?: number; deletions?: number }>
}): { additions: number; deletions: number } | undefined {
  if (data.files?.length) {
    let a = 0,
      d = 0
    for (const f of data.files) {
      if (f.additions !== undefined) a += f.additions
      if (f.deletions !== undefined) d += f.deletions
      if (f.additions === undefined && f.before !== undefined && f.after !== undefined) {
        const s = diffLineStats(f.before, f.after)
        if (s) {
          a += s.additions
          d += s.deletions
        }
      }
    }
    return a || d ? { additions: a, deletions: d } : undefined
  }
  if (data.diff && typeof data.diff === 'object') {
    const s = diffLineStats(data.diff.before, data.diff.after)
    return s && (s.additions || s.deletions) ? s : undefined
  }
  return undefined
}
