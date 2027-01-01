import type { SessionMessageInfo, UserMessage } from '../../types/api/message'
import {
  contentEntries,
  hasVisibleText,
  isAssistantMessage,
  isFailedIdleMessage,
  isUserMessage,
  userMessageText,
} from '../../types/api/message'
import { shellResultFailed } from '../../types/api'
import { isInterruptedError } from '../../utils/errorMessage'

/** 用户消息在 v2 里自带正文与附件 */
function userMessageHasAnyContent(message: UserMessage): boolean {
  return (
    userMessageText(message).length > 0 ||
    (message.files?.length ?? 0) > 0 ||
    (message.agents?.length ?? 0) > 0 ||
    (message.skills?.length ?? 0) > 0
  )
}

function userMessageHasRenderableContent(message: UserMessage): boolean {
  return (
    userMessageText(message).trim().length > 0 ||
    (message.files?.length ?? 0) > 0 ||
    (message.agents?.length ?? 0) > 0 ||
    (message.skills?.length ?? 0) > 0
  )
}

/** synthetic 的可见性：官方 timelineNoticeRequired（错误 / shell 失败必须露出） */
function syntheticNoticeRequired(message: Extract<SessionMessageInfo, { type: 'synthetic' }>): boolean {
  const metadata = message.metadata as Record<string, unknown> | undefined
  return (
    metadata?.['state'] === 'error' ||
    (metadata?.['source'] === 'shell' && metadata?.['state'] === 'completed' && shellResultFailed(metadata))
  )
}

/**
 * 提示行是否要占位。
 * - 普通切换 / 技能 / 指令更新：受「显示会话事件提示」开关控制，默认关。
 * - synthetic 错误 / shell 失败：是唯一能证明失败发生过的记录，不受开关影响，
 *   否则用户关掉提示后，失败就完全不可见了。
 */
function noticeVisible(message: SessionMessageInfo, showNotices: boolean): boolean {
  if (!isNoticeMessage(message)) return false
  if (message.type === 'synthetic' && syntheticNoticeRequired(message)) return true
  return showNotices
}

/**
 * 官方 projection.ts 的 `isNotice`：正文之外的记录行（切换记录 / 系统提示 /
 * 技能 / 合成上下文）。它们也是一条消息，只是渲染成细提示行。
 *
 * synthetic 特殊：没有 description 的纯上下文（如注入的规则文本）默认不占行，
 * 但错误与 shell 失败必须可见，否则信息流里会凭空少一条失败记录。
 */
export function isNoticeMessage(message: SessionMessageInfo): boolean {
  if (message.type === 'synthetic') {
    return !!message.description?.trim() || syntheticNoticeRequired(message)
  }
  return (
    message.type === 'system' ||
    message.type === 'skill' ||
    message.type === 'agent-switched' ||
    message.type === 'model-switched' ||
    message.type === 'location-switched'
  )
}

/** 对应旧视图模型的 `message.parts.length !== 0`（原始存在性，不做 trim） */
function hasAnyContent(message: SessionMessageInfo, showNotices: boolean): boolean {
  if (isUserMessage(message)) return userMessageHasAnyContent(message)
  if (isAssistantMessage(message)) return message.content.length > 0 || message.retry != null
  if (message.type === 'compaction') return true
  // `!` shell 命令消息：command + 状态即内容（官方 timeline 里独立成行）
  if (message.type === 'shell') return true
  // 切换记录 / 系统提示 / 技能 / 合成上下文：官方 timeline 的 Notice 行
  if (noticeVisible(message, showNotices)) return true
  return false
}

/** 对应旧视图模型的 `hasRenderableParts(message)` */
function hasRenderableContent(message: SessionMessageInfo, showNotices: boolean): boolean {
  if (isUserMessage(message)) return userMessageHasRenderableContent(message)
  if (isAssistantMessage(message)) {
    if (message.retry) return true
    return contentEntries(message).some(({ content }) => {
      if (content.type === 'tool') return true
      return hasVisibleText(content)
    })
  }
  if (message.type === 'compaction') return true
  if (message.type === 'shell') return true
  if (noticeVisible(message, showNotices)) return true
  return false
}

function messageHasContent(message: SessionMessageInfo, showNotices: boolean): boolean {
  const hasRenderable = hasRenderableContent(message, showNotices)
  // 有非 abort 错误的助手消息始终可见（展示错误信息）。
  // abort 只有在已经产生可见内容时才显示；空 abort 不占信息流位置。
  if (isAssistantMessage(message) && message.error) {
    return isInterruptedError(message.error) ? hasRenderable : true
  }
  // 失败 idle 标记（会话级错误，如 pre-promotion failure）始终可见：
  // 它没有 assistant 消息，错误卡片就是它唯一的内容（官方 isFailedIdle → Error 卡片）
  if (isFailedIdleMessage(message)) return true
  if (!hasAnyContent(message, showNotices)) {
    // 任何角色的空消息都不可见：没有内容可展示
    // 内容到达后自动进入可见列表；abort 后永远不会有内容 → 永远不可见
    return false
  }
  return hasRenderable
}

export interface VisibleMessageEntry {
  message: SessionMessageInfo
}

/**
 * 会话信息流的可见消息列表。
 *
 * 官方 v2 不再把连续 assistant 消息合并成一个虚拟消息：每条 assistant 消息
 * 是一个带自身 error / retry / tokens / snapshot 的 step，后续 turn 投影与
 * 行分组都建立在单条消息之上。合并属于 v1 旧视图模型，会丢步骤语义，已移除。
 */
export function buildVisibleMessageEntries(
  messages: SessionMessageInfo[],
  options?: { showNotices?: boolean },
): VisibleMessageEntry[] {
  const showNotices = options?.showNotices ?? false
  // 防御性去重：保证输入无重复 ID
  const seenIds = new Set<string>()
  const result: VisibleMessageEntry[] = []
  for (const message of messages) {
    if (seenIds.has(message.id)) continue
    seenIds.add(message.id)
    if (messageHasContent(message, showNotices)) result.push({ message })
  }
  return result
}

// ============================================
// 队列回声投影（官方 session/timeline/controller-projection.ts
// 的 visibleTimelineMessages 同款）：
//   - delivery='queue'  的回声用户消息从转写隐藏：队列气泡是它唯一的展示位
//     （否则同一条消息实心 + 虚线出现两次）
//   - delivery='steer'  的回声不隐藏，但挪到转写末尾：插队条目投递前
//     不占位 assistant 工作（服务端一投递，inbox 条目消失，它就自然落回原位）
// inbox 条目 id == 回声消息 id（官方 queue.ts 的 admit/rewrite 同款对应关系）
// ============================================

/** @param inboxItems 会话 inbox 里的用户条目（queue + steer） */
export function projectQueueEchoes(
  messages: SessionMessageInfo[],
  inboxItems: readonly { id: string; type: string; delivery: string }[],
): SessionMessageInfo[] {
  const queued = new Set(
    inboxItems.flatMap(item => (item.type === 'user' && item.delivery === 'queue' ? [item.id] : [])),
  )
  const steers = new Set(
    inboxItems.flatMap(item => (item.type === 'user' && item.delivery === 'steer' ? [item.id] : [])),
  )
  if (queued.size === 0 && steers.size === 0) return messages
  const visible = messages.filter(message => !queued.has(message.id))
  if (steers.size === 0) return visible
  // 插队条目投递前不占位 assistant 工作：挪到可见消息末尾
  return [
    ...visible.filter(message => !steers.has(message.id)),
    ...visible.filter(message => steers.has(message.id)),
  ]
}
