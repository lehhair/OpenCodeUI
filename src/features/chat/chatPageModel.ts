import type { AssistantMessage, SessionMessageInfo, ToolState, UserMessage } from '../../types/api/message'
import { contentEntries, isAssistantMessage, isFailedIdleMessage, isUserMessage, userMessageText } from '../../types/api/message'
import { isInterruptedError } from '../../utils/errorMessage'
import { isNoticeMessage } from './chatAreaVisibility'

export const PAGE_MESSAGE_COUNT = 20
export const PAGE_EXTREME_RENDER_WEIGHT = 700
export const PAGE_OVERSCAN_VIEWPORTS = 2
export const PAGE_ADJACENT_OVERSCAN = 1

export interface MessageGroupRow {
  key: string
  messages: SessionMessageInfo[]
  messageIds: string[]
  estimatedHeight: number
  renderWeight?: number
  continuesFromPrevious?: boolean
  continuesToNext?: boolean
}

export interface ChatPage {
  key: string
  rows: MessageGroupRow[]
  messageIds: string[]
  estimatedHeight: number
  renderWeight?: number
}

export interface StableChatPage extends ChatPage {
  key: string
}

export interface PageRange {
  startIndex: number
  endIndex: number
}

export type PageRenderSegment =
  | {
      kind: 'expanded'
      key: string
      page: StableChatPage
      measuredHeight: number
    }
  | {
      kind: 'collapsed'
      key: string
      height: number
    }

export type ExpandedPageSelection = Set<number>

const messageRenderWeightCache = new WeakMap<SessionMessageInfo, number>()

export function computeAnchorRestoreScrollDelta(previousTopOffset: number, nextTopOffset: number): number {
  return nextTopOffset - previousTopOffset
}

const TEXT_RENDER_FEATURE_PATTERN = /\n|^[ \t]*```([^\r\n]*)|!\[[^\]]*\]\([^)]*\)/gm

function estimateTextRenderWeight(text: string): number {
  if (!text) return 0
  if (!text.trim()) return 0

  let lineCount = 1
  let fenceCount = 0
  let mermaidBlocks = 0
  let images = 0
  TEXT_RENDER_FEATURE_PATTERN.lastIndex = 0
  for (let match = TEXT_RENDER_FEATURE_PATTERN.exec(text); match; match = TEXT_RENDER_FEATURE_PATTERN.exec(text)) {
    if (match[0] === '\n') {
      lineCount += 1
    } else if (match[0].startsWith('!')) {
      images += 1
    } else {
      fenceCount += 1
      if (match[1]?.trim().toLowerCase() === 'mermaid') mermaidBlocks += 1
    }
  }
  const fencedBlocks = Math.ceil(fenceCount / 2)

  return Math.max(
    1,
    1 + Math.floor(text.length / 1400) + Math.floor(lineCount / 40) + fencedBlocks * 2 + mermaidBlocks * 4 + images * 2,
  )
}

/** v2 工具产出（`state.content`）的文本长度，对应旧视图模型的 `state.output.length` */
function toolOutputLength(state: ToolState): number {
  if (state.status === 'completed') {
    return state.content.reduce((total, entry) => {
      if (entry.type === 'text') return total + entry.text.length
      return total + (entry.name ?? entry.uri).length + 8
    }, 0)
  }
  if (state.status === 'error') return state.error?.message?.length ?? 0
  return 0
}

export function estimateMessageRenderWeight(message: SessionMessageInfo): number {
  const cached = messageRenderWeightCache.get(message)
  if (cached != null) return cached

  let weight = isUserMessage(message) ? 1 : 2

  if (isAssistantMessage(message)) {
    for (const { content } of contentEntries(message)) {
      switch (content.type) {
        case 'text':
          weight += estimateTextRenderWeight(content.text)
          break
        case 'reasoning':
          weight += 1 + estimateTextRenderWeight(content.text)
          break
        case 'tool':
          weight += 4 + Math.min(8, Math.floor(toolOutputLength(content.state) / 4000))
          break
      }
    }
    // 旧视图模型把 retry 投影成一个 part（+2）
    if (message.retry) weight += 2
  } else if (isUserMessage(message)) {
    // 用户消息的正文与附件在 v2 里是 text / files / agents / skills
    weight += estimateTextRenderWeight(userMessageText(message))
    weight += 2 * (message.files?.length ?? 0)
    weight += (message.agents?.length ?? 0) + (message.skills?.length ?? 0)
  } else if (message.type === 'compaction') {
    // 旧视图模型里 compaction 消息带一个 compaction part（+1）
    weight += 1
  }

  const result = Math.max(1, weight)
  messageRenderWeightCache.set(message, result)
  return result
}

/** 用户消息在旧视图模型里的 part 数（text + files + agents；skills 当时未投影） */
function countUserMessageParts(message: Extract<SessionMessageInfo, { type: 'user' }>): number {
  return (userMessageText(message) ? 1 : 0) + (message.files?.length ?? 0) + (message.agents?.length ?? 0)
}

function estimateMessageHeight(message: SessionMessageInfo): number {
  if (isUserMessage(message)) {
    return Math.max(72, countUserMessageParts(message) * 40)
  }
  if (isAssistantMessage(message)) {
    return Math.max(160, message.content.length * 80)
  }
  // 旧视图模型里其它类型的消息投影成 content 为空的助手消息（compaction 带 1 个 part）
  return 160
}

function estimateGroupHeight(messages: SessionMessageInfo[]): number {
  let total = 24
  for (let index = 0; index < messages.length; index++) {
    if (index > 0) total += 8
    total += estimateMessageHeight(messages[index])
  }
  return total
}

function estimateRowHeight(
  messages: SessionMessageInfo[],
  options?: { continuesFromPrevious?: boolean; continuesToNext?: boolean },
) {
  const paddingReduction = (options?.continuesFromPrevious ? 4 : 0) + (options?.continuesToNext ? 12 : 0)
  return estimateGroupHeight(messages) - paddingReduction
}

function estimateGroupRenderWeight(messages: SessionMessageInfo[]): number {
  return messages.reduce((total, message) => total + estimateMessageRenderWeight(message), 0)
}

function buildMessageGroupRow(
  group: SessionMessageInfo[],
  options?: { continuesFromPrevious?: boolean; continuesToNext?: boolean },
): MessageGroupRow {
  const firstId = group[0]?.id ?? 'empty'
  return {
    key: `row:${firstId}`,
    messages: group,
    messageIds: group.map(message => message.id),
    estimatedHeight: estimateRowHeight(group, options),
    renderWeight: estimateGroupRenderWeight(group),
    continuesFromPrevious: options?.continuesFromPrevious,
    continuesToNext: options?.continuesToNext,
  }
}

function buildMessageGroups(messages: SessionMessageInfo[]): MessageGroupRow[] {
  const groups: SessionMessageInfo[][] = []
  for (const message of messages) {
    const previous = groups[groups.length - 1]
    if (previous && isAssistantMessage(message) && isAssistantMessage(previous[0])) {
      previous.push(message)
    } else {
      groups.push([message])
    }
  }

  return groups.map(group => buildMessageGroupRow(group))
}

function splitOversizedMessageGroups(
  rows: MessageGroupRow[],
  pageMessageCount: number,
  maxRenderWeight: number,
): MessageGroupRow[] {
  return rows.flatMap(row => {
    if (row.messages.length <= pageMessageCount && (row.renderWeight ?? 0) <= maxRenderWeight) return row

    const chunks: SessionMessageInfo[][] = []
    let currentChunk: SessionMessageInfo[] = []
    let currentWeight = 0
    for (const message of row.messages) {
      const messageWeight = estimateMessageRenderWeight(message)
      if (
        currentChunk.length > 0 &&
        (currentChunk.length >= pageMessageCount || currentWeight + messageWeight > maxRenderWeight)
      ) {
        chunks.push(currentChunk)
        currentChunk = []
        currentWeight = 0
      }
      currentChunk.push(message)
      currentWeight += messageWeight
    }
    if (currentChunk.length > 0) chunks.push(currentChunk)

    return chunks.map((chunk, index) =>
      buildMessageGroupRow(chunk, {
        continuesFromPrevious: index > 0,
        continuesToNext: index < chunks.length - 1,
      }),
    )
  })
}

export function buildChatPages(
  messages: SessionMessageInfo[],
  pageMessageCount = PAGE_MESSAGE_COUNT,
  maxRenderWeight = PAGE_EXTREME_RENDER_WEIGHT,
): ChatPage[] {
  const rows = splitOversizedMessageGroups(buildMessageGroups(messages), pageMessageCount, maxRenderWeight)
  const renderPages: ChatPage[] = []

  let currentRows: MessageGroupRow[] = []
  let currentMessageCount = 0
  let currentRenderWeight = 0
  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex--) {
    const row = rows[rowIndex]
    const rowRenderWeight = row.renderWeight ?? estimateGroupRenderWeight(row.messages)
    if (
      currentRows.length > 0 &&
      (currentMessageCount + row.messages.length > pageMessageCount ||
        currentRenderWeight + rowRenderWeight > maxRenderWeight)
    ) {
      renderPages.push(buildChatPage(currentRows))
      currentRows = []
      currentMessageCount = 0
      currentRenderWeight = 0
    }
    currentRows.unshift(row)
    currentMessageCount += row.messages.length
    currentRenderWeight += rowRenderWeight
  }

  if (currentRows.length > 0) {
    renderPages.push(buildChatPage(currentRows))
  }

  return renderPages
}

function buildChatPage(rows: MessageGroupRow[]): ChatPage {
  const messageIds = rows.flatMap(row => row.messageIds)
  const newestId = messageIds[messageIds.length - 1] ?? 'empty'
  const oldestId = messageIds[0] ?? newestId
  return {
    key: `${newestId}:${oldestId}:${messageIds.length}`,
    rows,
    messageIds,
    estimatedHeight: rows.reduce((sum, row) => sum + row.estimatedHeight, 0),
    renderWeight: rows.reduce((sum, row) => sum + (row.renderWeight ?? estimateGroupRenderWeight(row.messages)), 0),
  }
}

function connectAssistantPageBoundary(
  olderPage: StableChatPage,
  newerPage: StableChatPage,
): { olderPage: StableChatPage; newerPage: StableChatPage } | null {
  const olderBoundaryRow = olderPage.rows.at(-1)
  const newerBoundaryRow = newerPage.rows[0]
  const olderBoundaryMessage = olderBoundaryRow?.messages[0]
  const newerBoundaryMessage = newerBoundaryRow?.messages[0]
  if (!olderBoundaryMessage || !newerBoundaryMessage) return null
  if (!isAssistantMessage(olderBoundaryMessage) || !isAssistantMessage(newerBoundaryMessage)) {
    return null
  }

  const olderRows = olderPage.rows.slice()
  olderRows[olderRows.length - 1] = buildMessageGroupRow(olderBoundaryRow.messages, {
    continuesFromPrevious: olderBoundaryRow.continuesFromPrevious,
    continuesToNext: true,
  })
  const newerRows = newerPage.rows.slice()
  newerRows[0] = buildMessageGroupRow(newerBoundaryRow.messages, {
    continuesFromPrevious: true,
    continuesToNext: newerBoundaryRow.continuesToNext,
  })

  return {
    olderPage: { ...buildChatPage(olderRows), key: olderPage.key },
    newerPage: { ...buildChatPage(newerRows), key: newerPage.key },
  }
}

export function buildStableChatPages(
  messages: SessionMessageInfo[],
  allocateKey: (page: ChatPage) => string,
  pageMessageCount = PAGE_MESSAGE_COUNT,
  maxRenderWeight = PAGE_EXTREME_RENDER_WEIGHT,
): StableChatPage[] {
  return buildChatPages(messages, pageMessageCount, maxRenderWeight).map(page => ({ ...page, key: allocateKey(page) }))
}

export function buildContentKeyedChatPages(
  messages: SessionMessageInfo[],
  pageMessageCount = PAGE_MESSAGE_COUNT,
  maxRenderWeight = PAGE_EXTREME_RENDER_WEIGHT,
): StableChatPage[] {
  return buildChatPages(messages, pageMessageCount, maxRenderWeight)
}

function flattenPageMessagesChronological(page: ChatPage): SessionMessageInfo[] {
  return page.rows.flatMap(row => row.messages)
}

function flattenPagesMessageIdsChronological(pages: ChatPage[]): string[] {
  return pages
    .slice()
    .reverse()
    .flatMap(page => page.messageIds)
}

export function findMessageSequenceOffset(nextIds: string[], previousIds: string[]): number {
  if (previousIds.length === 0) return 0
  if (previousIds.length > nextIds.length) return -1

  const firstId = previousIds[0]
  for (let startIndex = 0; startIndex <= nextIds.length - previousIds.length; startIndex++) {
    if (nextIds[startIndex] !== firstId) continue

    let matches = true
    for (let index = 1; index < previousIds.length; index++) {
      if (nextIds[startIndex + index] !== previousIds[index]) {
        matches = false
        break
      }
    }
    if (matches) return startIndex
  }

  return -1
}

function rebuildPageWithFreshMessages(page: StableChatPage, nextById: Map<string, SessionMessageInfo>): StableChatPage {
  let pageChanged = false
  const rows = page.rows.map(row => {
    const messages = row.messages.map(message => nextById.get(message.id) ?? message)
    if (messages.every((message, index) => message === row.messages[index])) return row
    pageChanged = true
    return {
      key: row.key,
      messages,
      messageIds: messages.map(message => message.id),
      estimatedHeight: estimateRowHeight(messages, row),
      renderWeight: estimateGroupRenderWeight(messages),
      continuesFromPrevious: row.continuesFromPrevious,
      continuesToNext: row.continuesToNext,
    }
  })

  if (!pageChanged) return page

  return {
    key: page.key,
    rows,
    messageIds: rows.flatMap(row => row.messageIds),
    estimatedHeight: rows.reduce((sum, row) => sum + row.estimatedHeight, 0),
    renderWeight: rows.reduce((sum, row) => sum + (row.renderWeight ?? estimateGroupRenderWeight(row.messages)), 0),
  }
}

export function reconcileStableChatPages(options: {
  currentPages: ChatPage[]
  nextMessages: SessionMessageInfo[]
  allocateKey: (page: ChatPage) => string
  pageMessageCount?: number
  maxRenderWeight?: number
}): StableChatPage[] {
  const { currentPages, nextMessages, allocateKey } = options
  const pageMessageCount = options.pageMessageCount ?? PAGE_MESSAGE_COUNT
  const maxRenderWeight = options.maxRenderWeight ?? PAGE_EXTREME_RENDER_WEIGHT
  if (nextMessages.length === 0) return []
  if (currentPages.length === 0) {
    return buildStableChatPages(nextMessages, allocateKey, pageMessageCount, maxRenderWeight)
  }

  const previousIds = flattenPagesMessageIdsChronological(currentPages)
  const nextIds = nextMessages.map(message => message.id)
  const offset = findMessageSequenceOffset(nextIds, previousIds)
  if (offset === -1) {
    return buildStableChatPages(nextMessages, allocateKey, pageMessageCount, maxRenderWeight)
  }

  const nextById = new Map(nextMessages.map(message => [message.id, message]))
  const refreshedPages = currentPages.map(page => rebuildPageWithFreshMessages(page as StableChatPage, nextById))
  const prefixMessages = nextMessages.slice(0, offset)
  const suffixMessages = nextMessages.slice(offset + previousIds.length)

  let nextPages = refreshedPages
  if (suffixMessages.length > 0) {
    const newestPage = refreshedPages[0]
    const newestMessages = newestPage ? flattenPageMessagesChronological(newestPage) : []
    const suffixWeight = suffixMessages.reduce((sum, message) => sum + estimateMessageRenderWeight(message), 0)
    const newestWeight = newestPage?.renderWeight ?? 0

    if (
      newestPage &&
      newestPage.messageIds.length + suffixMessages.length <= pageMessageCount &&
      newestWeight + suffixWeight <= maxRenderWeight
    ) {
      const combinedRows = buildMessageGroups([...newestMessages, ...suffixMessages])
      const previousFirstRow = newestPage.rows[0]
      if (
        previousFirstRow?.continuesFromPrevious &&
        combinedRows[0]?.messageIds[0] === previousFirstRow.messageIds[0]
      ) {
        combinedRows[0] = buildMessageGroupRow(combinedRows[0].messages, { continuesFromPrevious: true })
      }
      const combinedPage = buildChatPage(combinedRows)
      nextPages = [{ ...combinedPage, key: newestPage.key }, ...refreshedPages.slice(1)]
    } else {
      let appendedPages = buildStableChatPages(suffixMessages, allocateKey, pageMessageCount, maxRenderWeight)
      let continuedNewestPage = newestPage
      const boundaryPage = appendedPages.at(-1)
      const connection = newestPage && boundaryPage ? connectAssistantPageBoundary(newestPage, boundaryPage) : null
      if (connection) {
        continuedNewestPage = connection.olderPage
        appendedPages = appendedPages.slice()
        appendedPages[appendedPages.length - 1] = connection.newerPage
      }
      nextPages = [...appendedPages, ...(continuedNewestPage ? [continuedNewestPage] : []), ...refreshedPages.slice(1)]
    }
  }

  if (prefixMessages.length > 0) {
    // 纯 prepend：已有页对象尽量保持引用不变，只在更老一侧挂新页。
    // 不改写 currentOldestPage（connect 会换新对象），避免视口内页重组抖动。
    let prependedOlderPages = buildStableChatPages(prefixMessages, allocateKey, pageMessageCount, maxRenderWeight)
    const currentOldestPage = nextPages.at(-1)
    const prefixBoundaryPage = prependedOlderPages[0]
    if (prefixBoundaryPage && currentOldestPage) {
      const olderBoundaryRow = prefixBoundaryPage.rows.at(-1)
      const newerBoundaryRow = currentOldestPage.rows[0]
      if (olderBoundaryRow?.messages[0]?.type === 'assistant' && newerBoundaryRow?.messages[0]?.type === 'assistant') {
        const olderRows = prefixBoundaryPage.rows.slice()
        olderRows[olderRows.length - 1] = buildMessageGroupRow(olderBoundaryRow.messages, {
          continuesFromPrevious: olderBoundaryRow.continuesFromPrevious,
          continuesToNext: true,
        })
        prependedOlderPages = [
          { ...buildChatPage(olderRows), key: prefixBoundaryPage.key },
          ...prependedOlderPages.slice(1),
        ]
      }
    }
    nextPages = [...nextPages, ...prependedOlderPages]
  }

  return nextPages
}

export function buildPageOffsets(pages: ChatPage[], measuredPageHeights: Record<string, number>): number[] {
  const offsets = new Array<number>(pages.length + 1)
  offsets[0] = 0
  for (let index = 0; index < pages.length; index++) {
    offsets[index + 1] = offsets[index] + (measuredPageHeights[pages[index].key] ?? pages[index].estimatedHeight)
  }
  return offsets
}

export function seedMeasuredPageHeightsFromPreviousPages(options: {
  pages: ChatPage[]
  previousPages: ChatPage[]
  measuredPageHeights: Record<string, number>
}): Record<string, number> {
  const { pages, previousPages, measuredPageHeights } = options
  if (pages.length === 0 || previousPages.length === 0) return measuredPageHeights

  let nextHeights = measuredPageHeights
  for (const page of pages) {
    if (nextHeights[page.key] != null) continue

    const seedHeight = findMeasuredPageHeightSeed(page, previousPages, measuredPageHeights)
    if (seedHeight == null) continue

    if (nextHeights === measuredPageHeights) nextHeights = { ...measuredPageHeights }
    nextHeights[page.key] = seedHeight
  }

  return nextHeights
}

function findMeasuredPageHeightSeed(
  page: ChatPage,
  previousPages: ChatPage[],
  measuredPageHeights: Record<string, number>,
): number | null {
  let best: { messageCount: number; height: number } | null = null

  for (const previousPage of previousPages) {
    const measuredHeight = measuredPageHeights[previousPage.key]
    if (measuredHeight == null || measuredHeight <= 0) continue
    if (previousPage.messageIds.length === 0 || previousPage.messageIds.length > page.messageIds.length) continue
    if (findMessageSequenceOffset(page.messageIds, previousPage.messageIds) === -1) continue

    const estimatedAddedHeight = Math.max(0, page.estimatedHeight - previousPage.estimatedHeight)
    const height = Math.max(1, Math.ceil(measuredHeight + estimatedAddedHeight))
    if (!best || previousPage.messageIds.length > best.messageCount) {
      best = { messageCount: previousPage.messageIds.length, height }
    }
  }

  return best?.height ?? null
}

function findPageIndexAtOffset(offsets: number[], offset: number): number {
  let low = 0
  let high = offsets.length - 2
  let result = 0

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (offsets[mid] <= offset && offsets[mid + 1] > offset) return mid
    if (offsets[mid] > offset) {
      high = mid - 1
    } else {
      result = mid
      low = mid + 1
    }
  }

  return Math.max(0, Math.min(result, offsets.length - 2))
}

export function computeExpandedPageRange(options: {
  pages: ChatPage[]
  measuredPageHeights: Record<string, number>
  scrollOffsetFromBottom: number
  viewportHeight: number
  overscanPx?: number
  adjacentPageCount?: number
  adjacentPageMaxSourceHeight?: number
}): PageRange {
  const { pages, measuredPageHeights, scrollOffsetFromBottom, viewportHeight } = options
  if (pages.length === 0) return { startIndex: 0, endIndex: -1 }

  const offsets = buildPageOffsets(pages, measuredPageHeights)
  const viewportSpan = Math.max(1, viewportHeight)
  const overscanPx = Math.max(0, options.overscanPx ?? viewportSpan * PAGE_OVERSCAN_VIEWPORTS)
  const viewportStart = Math.max(0, scrollOffsetFromBottom - overscanPx)
  const viewportEnd = scrollOffsetFromBottom + viewportSpan + overscanPx
  const firstVisiblePageIndex = findPageIndexAtOffset(offsets, viewportStart)
  const lastVisiblePageIndex = findPageIndexAtOffset(offsets, Math.max(viewportStart, viewportEnd - 1))
  const adjacentPageCount = Math.max(0, Math.floor(options.adjacentPageCount ?? 0))
  const maxSourceHeight = options.adjacentPageMaxSourceHeight
  const canExpandFrom = (pageIndex: number) => {
    if (maxSourceHeight == null) return true
    const measuredHeight = measuredPageHeights[pages[pageIndex].key]
    return measuredHeight != null && measuredHeight <= maxSourceHeight
  }

  return {
    startIndex: canExpandFrom(firstVisiblePageIndex)
      ? Math.max(0, firstVisiblePageIndex - adjacentPageCount)
      : firstVisiblePageIndex,
    endIndex: canExpandFrom(lastVisiblePageIndex)
      ? Math.min(pages.length - 1, lastVisiblePageIndex + adjacentPageCount)
      : lastVisiblePageIndex,
  }
}

export function buildExpandedPageSelection(
  range: PageRange,
  forcedPageIndex?: number | readonly number[] | null,
): ExpandedPageSelection {
  const selection = new Set<number>()
  if (range.endIndex >= range.startIndex) {
    for (let index = range.startIndex; index <= range.endIndex; index++) selection.add(index)
  }
  if (typeof forcedPageIndex === 'number') {
    if (forcedPageIndex >= 0) selection.add(forcedPageIndex)
  } else if (forcedPageIndex) {
    for (const index of forcedPageIndex) {
      if (index >= 0) selection.add(index)
    }
  }
  return selection
}

export function expandSelectionWithPageKeys(options: {
  pages: ChatPage[]
  expandedPageSelection: ExpandedPageSelection
  pageKeys: ReadonlySet<string>
}): ExpandedPageSelection {
  const { pages, expandedPageSelection, pageKeys } = options
  if (pages.length === 0 || pageKeys.size === 0) return expandedPageSelection

  let nextSelection = expandedPageSelection
  for (let index = 0; index < pages.length; index += 1) {
    if (!pageKeys.has(pages[index].key) || nextSelection.has(index)) continue
    if (nextSelection === expandedPageSelection) nextSelection = new Set(expandedPageSelection)
    nextSelection.add(index)
  }

  return nextSelection
}

export function buildPageRenderSegments(options: {
  pages: StableChatPage[]
  expandedPageSelection: ExpandedPageSelection
  measuredPageHeights: Record<string, number>
}): PageRenderSegment[] {
  const { pages, expandedPageSelection, measuredPageHeights } = options
  if (pages.length === 0) return []

  const segments: PageRenderSegment[] = []
  const appendCollapsedSegment = (startPageIndex: number, endPageIndex: number) => {
    if (startPageIndex > endPageIndex) return

    let height = 0
    for (let index = startPageIndex; index <= endPageIndex; index++) {
      height += measuredPageHeights[pages[index].key] ?? pages[index].estimatedHeight
    }

    segments.push({
      kind: 'collapsed',
      key: `collapsed:${pages[startPageIndex].key}:${pages[endPageIndex].key}`,
      height,
    })
  }

  let collapsedStartIndex: number | null = null
  for (let index = 0; index < pages.length; index++) {
    if (!expandedPageSelection.has(index)) {
      if (collapsedStartIndex === null) collapsedStartIndex = index
      continue
    }

    if (collapsedStartIndex !== null) {
      appendCollapsedSegment(collapsedStartIndex, index - 1)
      collapsedStartIndex = null
    }

    const page = pages[index]
    segments.push({
      kind: 'expanded',
      key: page.key,
      page,
      measuredHeight: measuredPageHeights[page.key] ?? page.estimatedHeight,
    })
  }

  if (collapsedStartIndex !== null) appendCollapsedSegment(collapsedStartIndex, pages.length - 1)
  return segments
}

export function buildTurnDurationMap(
  messages: SessionMessageInfo[],
  visibleMessages: SessionMessageInfo[],
): Map<string, number> {
  const map = new Map<string, number>()
  const visibleAssistantIds = new Set(visibleMessages.filter(isAssistantMessage).map(message => message.id))

  let currentUserCreated: number | null = null
  let currentVisibleAssistantId: string | null = null
  let currentLastCompleted: number | null = null

  const commitTurn = () => {
    if (currentUserCreated == null || currentVisibleAssistantId == null || currentLastCompleted == null) return
    map.set(currentVisibleAssistantId, currentLastCompleted - currentUserCreated)
  }

  for (const message of messages) {
    if (isUserMessage(message)) {
      commitTurn()
      currentUserCreated = message.time.created
      currentVisibleAssistantId = null
      currentLastCompleted = null
      continue
    }

    if (currentUserCreated == null || !isAssistantMessage(message)) continue

    if (visibleAssistantIds.has(message.id)) {
      currentVisibleAssistantId = message.id
    }
    if (message.time.completed != null) {
      currentLastCompleted = message.time.completed
    }
  }

  commitTurn()

  return map
}

/**
 * 每个用户回合里，最后一条可见 assistant 消息的 id 集合。
 * 用于「仅最新 Step」：中间 assistant 消息不显示 step 完成信息。
 */
export function buildTurnLatestAssistantIdSet(visibleMessages: SessionMessageInfo[]): Set<string> {
  const latestIds = new Set<string>()
  let currentLatestAssistantId: string | null = null

  const commitTurn = () => {
    if (currentLatestAssistantId) latestIds.add(currentLatestAssistantId)
  }

  for (const message of visibleMessages) {
    if (isUserMessage(message)) {
      commitTurn()
      currentLatestAssistantId = null
      continue
    }
    // 独立 shell 消息开启新段：它之前的 assistant 仍是上一段最后一步，
    // 之后的 assistant 属于新段，错误归属不能跨过 shell 吞掉前一段。
    if (message.type === 'shell') {
      commitTurn()
      currentLatestAssistantId = null
      continue
    }
    if (isAssistantMessage(message)) {
      currentLatestAssistantId = message.id
    }
  }

  commitTurn()
  return latestIds
}

/** 回合文件变更摘要（附着在回合最后一条正文消息上，渲染在其正文末尾） */
export interface TurnDiffInfo {
  /** 该轮用户消息 id */
  from: string
  /** 各 step 记录到的变更文件（去重排序） */
  files: string[]
}

/** 过程折叠：虚拟时间线上的一行 */
export type ProcessTimelineItem =
  | {
      kind: 'message'
      key: string
      message: SessionMessageInfo
      /** 过程壳内消息的内容范围 */
      processContentScope?: 'process' | 'final' | 'inline'
      /** 回合文件变更摘要（仅挂在回合最后一条正文消息上） */
      turnDiff?: TurnDiffInfo
    }
  | {
      kind: 'process-shell'
      key: string
      userMessageId: string | null
      startedAt?: number
      durationMs?: number
      isActive: boolean
      /** 壳内消息（不含壳外 final） */
      children: Array<{
        message: SessionMessageInfo
        processContentScope: 'process' | 'inline'
      }>
      /** 壳外最终回答（结束后才有） */
      finalMessage?: SessionMessageInfo
      /** 回合文件变更摘要：有壳外 final 时挂在 final 上，没有时由壳外单独渲染 */
      turnDiff?: TurnDiffInfo
    }

/** 两行是否可共享同一对象（VirtualRow 靠 item 引用短路） */
export function sameProcessTimelineItem(a: ProcessTimelineItem, b: ProcessTimelineItem): boolean {
  if (a === b) return true
  if (a.kind !== b.kind || a.key !== b.key) return false

  if (a.kind === 'message' && b.kind === 'message') {
    return (
      a.message === b.message &&
      a.processContentScope === b.processContentScope &&
      a.turnDiff?.from === b.turnDiff?.from &&
      a.turnDiff?.files === b.turnDiff?.files
    )
  }

  if (a.kind === 'process-shell' && b.kind === 'process-shell') {
    if (
      a.userMessageId !== b.userMessageId ||
      a.startedAt !== b.startedAt ||
      a.durationMs !== b.durationMs ||
      a.isActive !== b.isActive ||
      a.finalMessage !== b.finalMessage ||
      a.turnDiff?.from !== b.turnDiff?.from ||
      a.turnDiff?.files !== b.turnDiff?.files ||
      a.children.length !== b.children.length
    ) {
      return false
    }
    for (let i = 0; i < a.children.length; i++) {
      const left = a.children[i]
      const right = b.children[i]
      if (left.message !== right.message || left.processContentScope !== right.processContentScope) {
        return false
      }
    }
    return true
  }

  return false
}

/**
 * 流式时只脏最后一行：按 key 复用未变 timeline item，让 VirtualRow memo 命中历史行。
 * 数组本身若完全未变则复用 previous 数组引用。
 */
export function reuseProcessTimelineItems(
  previous: ProcessTimelineItem[] | undefined,
  next: ProcessTimelineItem[],
): ProcessTimelineItem[] {
  if (!previous || previous.length === 0) return next
  if (previous === next) return previous

  const prevByKey = new Map(previous.map(item => [item.key, item]))
  let allSame = previous.length === next.length
  const result = new Array<ProcessTimelineItem>(next.length)

  for (let i = 0; i < next.length; i++) {
    const item = next[i]
    const prev = prevByKey.get(item.key)
    if (prev && sameProcessTimelineItem(prev, item)) {
      result[i] = prev
      if (previous[i] !== prev) allSame = false
    } else {
      result[i] = item
      allSame = false
    }
  }

  return allSame ? previous : result
}

/** 一个回合里所有 step 记录到的变更文件（去重、排序，官方 sort 同款） */
function collectTurnFiles(assistants: AssistantMessage[]): string[] {
  const files = new Set<string>()
  for (const message of assistants) {
    for (const file of message.snapshot?.files ?? []) files.add(file)
  }
  return [...files].sort()
}

/**
 * 平铺模式（processCollapseEnabled=false）：一行一条消息。
 *
 * 回合结束后仍要补一条文件变更摘要（官方 TurnDiff 行），否则关掉过程折叠
 * 就看不出这轮改了什么。`isStreaming` 为 true 时最后一个回合还没结束，
 * 先不显示（官方也是 idle 之后才追加）。
 */
export function buildFlatTimeline(
  messages: SessionMessageInfo[],
  sessionIsStreaming: boolean,
  turnDiff = false,
): ProcessTimelineItem[] {
  const items: ProcessTimelineItem[] = messages.map(message => ({
    kind: 'message',
    key: message.id,
    message,
  }))
  if (!turnDiff) return items

  const turns: Array<{ userId: string; lastAssistantIndex: number | null; files: Set<string> }> = []
  let current: (typeof turns)[number] | null = null

  messages.forEach((message, index) => {
    if (isUserMessage(message)) {
      if (current) turns.push(current)
      current = { userId: message.id, lastAssistantIndex: null, files: new Set() }
      return
    }
    if (!current) return
    if (isAssistantMessage(message)) {
      current.lastAssistantIndex = index
      for (const file of message.snapshot?.files ?? []) current.files.add(file)
    }
  })
  if (current) turns.push(current)

  turns.forEach((turn, index) => {
    if (turn.lastAssistantIndex == null || turn.files.size === 0) return
    if (index === turns.length - 1 && sessionIsStreaming) return
    const target = items[turn.lastAssistantIndex]
    if (target?.kind !== 'message') return
    items[turn.lastAssistantIndex] = {
      ...target,
      turnDiff: { from: turn.userId, files: [...turn.files].sort() },
    }
  })

  return items
}

const assistantLiveWorkCache = new WeakMap<AssistantMessage, boolean>()

function assistantHasLiveWork(message: AssistantMessage): boolean {
  const cached = assistantLiveWorkCache.get(message)
  if (cached !== undefined) return cached
  // completed == null 即旧模型的 message.isStreaming
  const live =
    message.time.completed == null
      ? true
      : message.content.some(
          content => content.type === 'tool' && (content.state.status === 'running' || content.state.status === 'streaming'),
        )
  assistantLiveWorkCache.set(message, live)
  return live
}

function resolveTurnDurationMs(
  assistants: AssistantMessage[],
  userStart: number | undefined,
  turnDurationMap: Map<string, number>,
): number | undefined {
  if (userStart == null) return undefined
  for (let index = assistants.length - 1; index >= 0; index -= 1) {
    const mapped = turnDurationMap.get(assistants[index].id)
    if (mapped != null && mapped > 0) return mapped
  }
  let latestEnd: number | undefined
  for (const m of assistants) {
    const completed = m.time.completed
    if (completed != null && (latestEnd == null || completed > latestEnd)) latestEnd = completed
    for (const { content } of contentEntries(m)) {
      // 旧模型读 part.state.time?.end
      if (content.type !== 'tool') continue
      const toolEnd = content.time.completed
      if (toolEnd != null && (latestEnd == null || toolEnd > latestEnd)) latestEnd = toolEnd
    }
  }
  if (latestEnd != null && latestEnd > userStart) return latestEnd - userStart
  return undefined
}

/**
 * 过程折叠时间线：按用户消息分组。
 *
 * 异步多发：
 * - 同一时刻只一个 Working，挂在最早仍 pending 的 user 回合
 * - 更晚空回合先只显示 user
 * - 后面回合 SSE live 一到，前面一律 Worked（不必等 completed / idle）
 * - 本轮 assistant 全 completed 且无 live → 永远 Worked，不因 session busy 重开
 *   （否则发送瞬间 streaming 先到、新 user 未入列，会把已 Worked 闪回 Working）
 *
 * isUserEntryReady：空壳等用户入场生长完成后再挂。
 */
export function buildProcessTimeline(
  visibleMessages: SessionMessageInfo[],
  options: {
    turnDurationMap: Map<string, number>
    sessionIsStreaming: boolean
    messageHasProcess: (message: AssistantMessage) => boolean
    messageHasFinal: (message: AssistantMessage) => boolean
    /** 用户消息入场生长是否完成；缺省视为已完成（历史消息 / 测试） */
    isUserEntryReady?: (userMessageId: string) => boolean
    /** 是否在回合结束后追加文件变更摘要（默认关闭） */
    turnDiff?: boolean
  },
): ProcessTimelineItem[] {
  const {
    turnDurationMap,
    sessionIsStreaming,
    messageHasProcess,
    messageHasFinal,
    isUserEntryReady = () => true,
    turnDiff = false,
  } = options
  const items: ProcessTimelineItem[] = []

  type TurnBag = {
    user: UserMessage | null
    assistants: AssistantMessage[]
    /**
     * 提示行（模型/agent 切换、skill、system、synthetic）。`at` = 出现时的
     * assistant 数量：0 表示排在本回合过程壳之前，>0 表示之后。
     */
    notices: Array<{ at: number; message: SessionMessageInfo }>
    /** 独立成行的消息（shell 命令等）：不进任何回合壳，按原位平铺 */
    standalone?: SessionMessageInfo
    /**
     * 会话级失败的 idle 标记（pre-promotion failure 等，官方 isFailedIdle）。
     * 不结束回合分组（重试的后续 assistant 仍归本回合），回合转换时追加成错误卡片。
     */
    failedIdle?: SessionMessageInfo
    /** failedIdle 出现时的 assistant 数量：之后再出现 assistant，它已不是最后一步 */
    failedIdleAssistantCount?: number
    /**
     * 这个袋子被独立行（压缩 / shell 命令）打断。
     * 被打断的回合不能再挂「进行中」——后面接着的输出已经不属于它了。
     */
    terminatedByStandalone?: boolean
    /**
     * 压缩之后重新开始的续写段。
     * 压缩是回合内的一个事件，不是回合终点：后面的输出仍然要挂过程壳，
     * 只是从压缩行下面重新开一段。
     */
    continuation?: boolean
    /** 续写段所属的 user 回合（回合级文件变更要跨压缩聚合） */
    continuationOf?: TurnBag
  }

  const turns: TurnBag[] = []
  let current: TurnBag | null = null
  let lastUserTurn: TurnBag | null = null
  /** 下一次创建无 user 袋子时，是否接在压缩行后面（续写段） */
  let expectContinuation = false
  /**
   * 官方 projection：失败且非中断的 compaction 后紧跟 failed idle 时，
   * 压缩行本身已经展示了错误，不再重复挂一张 idle 错误卡。
   */
  let suppressFailedIdleAfterCompaction = false
  const flushTurn = () => {
    if (!current) return
    turns.push(current)
    current = null
  }
  const ensureTurn = (continuation = false): TurnBag => {
    if (!current) {
      current = {
        user: null,
        assistants: [],
        notices: [],
        continuation,
        continuationOf: continuation ? (lastUserTurn ?? undefined) : undefined,
      }
    }
    return current
  }

  for (const message of visibleMessages) {
    if (isUserMessage(message)) {
      flushTurn()
      current = { user: message, assistants: [], notices: [] }
      lastUserTurn = current
      expectContinuation = false
      continue
    }
    // shell 命令消息独立成行（官方 projection.ts:188：shell 是独立 timeline 行），
    // 并结束当前回合的分组
    if (message.type === 'shell') {
      if (current) current.terminatedByStandalone = true
      flushTurn()
      turns.push({ user: null, assistants: [], notices: [], standalone: message })
      expectContinuation = false
      continue
    }
    // 压缩消息独立成行（官方 projection：compaction 是独立 timeline entry），
    // 并打断当前回合；压缩之后的输出从新的一段过程壳继续。
    // 漏掉这个分支会让压缩消息直接掉出时间线——压缩了但 UI 什么都不显示。
    if (message.type === 'compaction') {
      if (current) current.terminatedByStandalone = true
      flushTurn()
      turns.push({ user: null, assistants: [], notices: [], standalone: message })
      suppressFailedIdleAfterCompaction =
        message.status === 'failed' && !isInterruptedError(message.error)
      expectContinuation = true
      continue
    }
    if (suppressFailedIdleAfterCompaction && isFailedIdleMessage(message)) continue
    suppressFailedIdleAfterCompaction = false
    // 提示行：跟当前回合走（官方放进 turn 的 entries），没有回合就开一个平铺段
    if (isNoticeMessage(message)) {
      const turn = ensureTurn(expectContinuation)
      expectContinuation = false
      turn.notices.push({ at: turn.assistants.length, message })
      continue
    }
    // 失败的 idle 标记：会话级错误（如 prompt 没能提升成 assistant 工作）只在这条
    // 标记里，跳过它错误就永远不渲染。记到当前回合（没有就平铺），转换时追加。
    if (isFailedIdleMessage(message)) {
      const turn = ensureTurn(expectContinuation)
      expectContinuation = false
      turn.failedIdle = message
      turn.failedIdleAssistantCount = turn.assistants.length
      continue
    }
    if (!isAssistantMessage(message)) continue
    // 历史续段 / 页首无 user / 压缩后的续写：归到一个无 user 段。
    // 必须留在原位置输出，不能提前塞进 items（否则会跑到所有回合壳前面）。
    const turn = ensureTurn(expectContinuation)
    expectContinuation = false
    turn.assistants.push(message)
  }
  flushTurn()

  // 只关心带 user 的回合（过程壳的锚点）
  const userTurns = turns.filter((t): t is TurnBag & { user: UserMessage } => t.user != null)

  // 后缀聚合：否则每个回合都往后扫一遍，长会话是 O(回合数²)
  const laterAssistantSuffix = new Array<boolean>(userTurns.length + 1).fill(false)
  const laterLiveSuffix = new Array<boolean>(userTurns.length + 1).fill(false)
  for (let index = userTurns.length - 1; index >= 0; index -= 1) {
    const turn = userTurns[index]
    laterAssistantSuffix[index] = laterAssistantSuffix[index + 1] || turn.assistants.length > 0
    laterLiveSuffix[index] = laterLiveSuffix[index + 1] || turn.assistants.some(assistantHasLiveWork)
  }

  const laterHasAssistant = (fromIndex: number) => laterAssistantSuffix[fromIndex + 1] ?? false

  /** 更晚回合是否已有 live 助手——SSE 挂 Working 的绝对条件 */
  const laterHasLive = (fromIndex: number) => laterLiveSuffix[fromIndex + 1] ?? false

  const isTurnSettled = (turn: TurnBag & { user: UserMessage }, index: number): boolean => {
    const assistants = turn.assistants
    // 后面 SSE live → 前面 Worked（须最先判断；前轮 completed 常晚到）
    if (laterHasLive(index)) return true
    if (assistants.some(assistantHasLiveWork)) return false
    // 被压缩 / shell 命令打断：后续输出已经不在这个回合里，
    // 不能再因为「会话还在 streaming」把它挂在 Working 状态。
    if (turn.terminatedByStandalone) return assistants.every(m => m.time.completed != null)
    if (assistants.length === 0) {
      // 空回合：idle 结束；或后面已有 assistant（被跳过）
      return !sessionIsStreaming || laterHasAssistant(index)
    }
    // 全 completed 但会话还 busy（服务端 session.status busy/retry）且这是最后一个用户回合：
    // 只是同一回合「上一步已收尾、下一步还没到」的间隙（多步 agent 的常态），
    // 不能判成 Worked —— 否则壳会先收起、等下一步内容到了再展开。
    // 等 idle 把 busy 摘掉，或下一轮 user 接手（index 不再是最后一个）才收。
    if (sessionIsStreaming && index === userTurns.length - 1) return false
    // 确实收工（busy 已清 / 后面已有新一轮）
    return assistants.every(m => m.time.completed != null)
  }

  const isTurnPending = (turn: TurnBag & { user: UserMessage }, index: number): boolean => {
    if (isTurnSettled(turn, index)) return false
    if (turn.assistants.length > 0) return true
    return sessionIsStreaming && isUserEntryReady(turn.user.id)
  }

  // 唯一 Working：最早 pending 的用户回合
  let activeUserId: string | null = null
  for (let i = 0; i < userTurns.length; i++) {
    if (isTurnPending(userTurns[i], i)) {
      activeUserId = userTurns[i].user.id
      break
    }
  }

  // 回合末尾追加失败 idle 的错误卡片；错误已在末尾 assistant 上显示过就不重复
  // （官方 session-ui projection.ts:276 的同款去重：assistant.error 已渲染则跳过 idle 卡）
  const appendFailedIdle = (turn: TurnBag) => {
    const failedIdle = turn.failedIdle
    if (!failedIdle) return
    // 官方只在 idle 仍是回合最后一步时渲染错误；后续 assistant 已接手，
    // 之前的 failed idle 不能再作为回合结尾的错误卡出现。
    if (turn.failedIdleAssistantCount !== turn.assistants.length) return
    const last = turn.assistants.at(-1)
    if (last?.error && !isInterruptedError(last.error)) return
    items.push({ kind: 'message', key: failedIdle.id, message: failedIdle })
  }

  /**
   * 边界提示行：at=0 排在过程壳前，at=末尾 assistant 数排在壳后。
   * 夹在步骤中间的提示行随过程壳 children 保持原位置（见 segmentChildren）。
   */
  const emitBoundaryNotices = (turn: TurnBag, boundary: 'before' | 'after', assistantCount: number) => {
    for (const notice of turn.notices) {
      const belongs =
        boundary === 'before' ? notice.at === 0 : assistantCount > 0 && notice.at === assistantCount
      if (belongs) {
        items.push({ kind: 'message', key: notice.message.id, message: notice.message })
      }
    }
  }

  /** 压缩续写段 → 所属 user 回合的全部续写 assistant（回合级文件变更加总用） */
  const continuationAssistants = new Map<TurnBag, AssistantMessage[]>()
  /** user 回合 → 该回合最后一个带内容的续写段（文件变更行挂在这里，避免落在压缩行前面） */
  const lastContinuationByTurn = new Map<TurnBag, TurnBag>()
  for (const turn of turns) {
    if (!turn.continuationOf || turn.assistants.length === 0) continue
    const list = continuationAssistants.get(turn.continuationOf) ?? []
    list.push(...turn.assistants)
    continuationAssistants.set(turn.continuationOf, list)
    lastContinuationByTurn.set(turn.continuationOf, turn)
  }
  /** user 回合 → 已算好的文件变更（等最后一个续写段输出时再挂） */
  const groupTurnDiff = new Map<TurnBag, TurnDiffInfo | undefined>()

  const hasLaterTurn = (fromIndex: number, predicate: (turn: TurnBag) => boolean): boolean => {
    for (let i = fromIndex + 1; i < turns.length; i++) {
      if (predicate(turns[i])) return true
    }
    return false
  }

  /** 一段过程壳的 children：进行中全进壳，结束后末尾只留 process（正文挂在壳外） */
  const segmentChildren = (
    segmentAssistants: AssistantMessage[],
    active: boolean,
    notices: TurnBag['notices'] = [],
  ): Array<{ message: SessionMessageInfo; processContentScope: 'process' | 'inline' }> => {
    const lastId = segmentAssistants[segmentAssistants.length - 1].id
    const children: Array<{ message: SessionMessageInfo; processContentScope: 'process' | 'inline' }> = []
    // 0 与末尾的提示行走壳外边界；中间位置（1..n-1）按出现顺序插到对应 assistant 之前
    const noticesByIndex = new Map<number, SessionMessageInfo[]>()
    for (const notice of notices) {
      if (notice.at <= 0 || notice.at >= segmentAssistants.length) continue
      const list = noticesByIndex.get(notice.at) ?? []
      list.push(notice.message)
      noticesByIndex.set(notice.at, list)
    }
    const pushNoticesAt = (index: number) => {
      for (const message of noticesByIndex.get(index) ?? []) {
        children.push({ message, processContentScope: 'inline' })
      }
    }
    if (active) {
      for (let index = 0; index < segmentAssistants.length; index++) {
        pushNoticesAt(index)
        const m = segmentAssistants[index]
        children.push({ message: m, processContentScope: m.id === lastId ? 'process' : 'inline' })
      }
      return children
    }
    for (let index = 0; index < segmentAssistants.length; index++) {
      pushNoticesAt(index)
      const m = segmentAssistants[index]
      if (m.id === lastId) {
        if (messageHasProcess(m)) children.push({ message: m, processContentScope: 'process' })
      } else {
        children.push({ message: m, processContentScope: 'inline' })
      }
    }
    return children
  }

  for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
    const turn = turns[turnIndex]
    if (turn.standalone) {
      items.push({ kind: 'message', key: turn.standalone.id, message: turn.standalone })
      continue
    }
    if (turn.user) {
      items.push({ kind: 'message', key: turn.user.id, message: turn.user })
    }

    const assistants = turn.assistants
    if (!turn.user && assistants.length === 0) {
      emitBoundaryNotices(turn, 'before', 0)
      appendFailedIdle(turn)
      continue
    }

    // 压缩后的续写段：仍然按过程壳分组，只是从压缩行下面重新开一段。
    // 这样压缩只切分过程，不会让后续所有输出都变成没有折叠块的平铺消息。
    if (!turn.user && turn.continuation) {
      const laterHasUserTurn = hasLaterTurn(turnIndex, item => item.user != null)
      const laterHasAssistant = hasLaterTurn(turnIndex, item => item.assistants.length > 0)
      const hasLiveWork = assistants.some(assistantHasLiveWork)
      const segmentIsActive =
        hasLiveWork || (sessionIsStreaming && !turn.terminatedByStandalone && !laterHasUserTurn && !laterHasAssistant)

      const finalAssistant = assistants[assistants.length - 1]
      const startedAt = assistants[0].time.created
      const durationMs = segmentIsActive ? undefined : resolveTurnDurationMs(assistants, startedAt, turnDurationMap)
      const finalOutside = !segmentIsActive && messageHasFinal(finalAssistant) ? finalAssistant : undefined
      const owner = turn.continuationOf
      const segmentTurnDiff =
        owner && lastContinuationByTurn.get(owner) === turn ? groupTurnDiff.get(owner) : undefined

      emitBoundaryNotices(turn, 'before', assistants.length)
      items.push({
        kind: 'process-shell',
        key: `process-shell:${assistants[0].id}`,
        userMessageId: null,
        startedAt,
        durationMs,
        isActive: segmentIsActive,
        children: segmentChildren(assistants, segmentIsActive, turn.notices),
        finalMessage: finalOutside,
        turnDiff: segmentTurnDiff,
      })
      emitBoundaryNotices(turn, 'after', assistants.length)
      appendFailedIdle(turn)
      continue
    }

    // 无 user 的续段：按原位置平铺（页首历史）。
    // 这里不能再「壳前/壳后」二分，否则夹在两条助手消息之间的提示行会被挪到最后。
    if (!turn.user) {
      const pushNoticesAt = (at: number) => {
        for (const notice of turn.notices) {
          if (notice.at === at) {
            items.push({ kind: 'message', key: notice.message.id, message: notice.message })
          }
        }
      }
      pushNoticesAt(0)
      assistants.forEach((m, index) => {
        items.push({ kind: 'message', key: m.id, message: m })
        pushNoticesAt(index + 1)
      })
      appendFailedIdle(turn)
      continue
    }

    emitBoundaryNotices(turn, 'before', assistants.length)

    const userId = turn.user.id
    const turnIsActive = activeUserId != null && userId === activeUserId

    const finalAssistant = assistants.length > 0 ? assistants[assistants.length - 1] : null
    const startedAt = turn.user.time.created
    const durationMs = turnIsActive ? undefined : resolveTurnDurationMs(assistants, startedAt, turnDurationMap)

    // 进行中：全部进壳；结束：中间全进 + 末尾仅 process
    const children = assistants.length > 0 ? segmentChildren(assistants, turnIsActive, turn.notices) : []

    const finalOutside = !turnIsActive && finalAssistant && messageHasFinal(finalAssistant) ? finalAssistant : undefined

    // 回合级文件变更：把压缩续写段的 assistant 也算进来；
    // 整轮还没结束（仍有 live，或会话还在 streaming 且这是最后一组）时先不显示。
    const continuationList = continuationAssistants.get(turn) ?? []
    const groupHasLiveWork = assistants.some(assistantHasLiveWork) || continuationList.some(assistantHasLiveWork)
    // 本回合的续写段不算「后面的回合」；只有更晚的 user 回合 / 非续写内容才算
    const groupIsLast = !hasLaterTurn(
      turnIndex,
      item => item.continuationOf !== turn && (item.user != null || item.assistants.length > 0),
    )
    const files =
      turnDiff && !groupHasLiveWork && !(sessionIsStreaming && groupIsLast)
        ? collectTurnFiles([...assistants, ...continuationList])
        : []
    const turnDiffInfo: TurnDiffInfo | undefined = files.length > 0 ? { from: userId, files } : undefined
    // 有续写段时，文件变更行挂到最后一个续写段，避免落在压缩行前面
    const turnDiffForThisTurn = continuationList.length > 0 ? undefined : turnDiffInfo
    groupTurnDiff.set(turn, turnDiffInfo)

    // 进行中或有过程内容 → 挂壳
    // 更晚的空 pending 回合：turnIsActive=false 且无 children → 不挂壳（只显示 user）
    // 纯 final 正文、无过程 → 直接平铺
    if (children.length > 0 || turnIsActive) {
      items.push({
        kind: 'process-shell',
        key: `process-shell:${userId}`,
        userMessageId: userId,
        startedAt,
        durationMs,
        isActive: turnIsActive,
        children,
        finalMessage: finalOutside,
        turnDiff: turnDiffForThisTurn,
      })
    } else if (finalOutside) {
      items.push({
        kind: 'message',
        key: finalOutside.id,
        message: finalOutside,
        turnDiff: turnDiffForThisTurn,
      })
    } else {
      assistants.forEach((m, index) => {
        items.push({
          kind: 'message',
          key: m.id,
          message: m,
          turnDiff: index === assistants.length - 1 ? turnDiffForThisTurn : undefined,
        })
      })
    }

    emitBoundaryNotices(turn, 'after', assistants.length)

    appendFailedIdle(turn)
  }

  return items
}
