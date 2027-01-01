import { memo, useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDownIcon, LightbulbIcon, SpinnerIcon } from '../../../components/Icons'
import { ScrollArea } from '../../../components/ui'
import { useDisclosureScrollLock } from '../../../hooks'
import { useTheme } from '../../../hooks/useTheme'
import { MarkdownRenderer } from '../../../components/MarkdownRenderer'
import type { AssistantReasoning } from '../../../types/api/message'
import { useUiDisclosureState } from '../../../utils/uiDisclosureState'
import { MSG_SPACING } from '../messageSpacing'
import { MessageExpandPanel } from '../messageExpand'
import { chevronClass, useMessageExpandRender } from '../messageExpandCore'

// italic 默认不显示前导图标；如果后续要恢复，只改这里。
const ITALIC_SHOW_LEADING_GLYPH = false

interface ReasoningPartViewProps {
  /** v2 原生推理内容：`{ type:'reasoning', text, state?, time? }` */
  part: AssistantReasoning
  /** 内容派生 id（`${messageID}:reasoning:${ordinal}`），用于展开状态 key */
  partID: string
  /** 所属助手消息仍在流式中（`time.completed == null`） */
  isStreaming?: boolean
}

export const ReasoningPartView = memo(function ReasoningPartView({
  part,
  partID,
  isStreaming,
}: ReasoningPartViewProps) {
  const { t } = useTranslation('message')
  const { reasoningDisplayMode } = useTheme()
  const rawText = part.text || ''

  // v2 的推理时间段是 { created, completed }（毫秒）；completed 缺失说明还在生成
  const isPartStreaming = isStreaming && part.time?.completed == null
  const hasContent = !!rawText.trim()

  const displayText = rawText
  const [expanded, setExpanded] = useUiDisclosureState(`message:${partID}:reasoning`, false)
  const shouldRenderBody = useMessageExpandRender(expanded)
  const { rootRef, headerRef, withScrollLock } = useDisclosureScrollLock()
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const summaryContainerRef = useRef<HTMLDivElement>(null)
  const summaryMeasureRef = useRef<HTMLSpanElement>(null)
  const [summaryOverflow, setSummaryOverflow] = useState(false)
  const toggleExpanded = useCallback(() => {
    withScrollLock(() => setExpanded(!expanded))
  }, [expanded, setExpanded, withScrollLock])

  const collapsedPreview = useMemo(() => {
    // header 是单行省略号，只需要开头足够长的片段；
    // 对整段思考做 trim/空白折叠会在流式时每帧复制一遍长文本
    const source = displayText.length > 1200 ? displayText.slice(0, 1200) : displayText
    return source.replace(/\s+/g, ' ').trim()
  }, [displayText])
  // markdown 折叠只取第一行，避免整段压扁后末尾硬切
  const collapsedMarkdownPreview = useMemo(() => {
    const head = displayText.length > 1200 ? displayText.slice(0, 1200) : displayText
    const firstLine = head.split(/\r?\n/, 1)[0] ?? ''
    return firstLine.trim() || collapsedPreview
  }, [displayText, collapsedPreview])
  const thoughtDurationLabel = useMemo(() => {
    const start = part.time?.created
    const end = part.time?.completed
    if (!start || !end || end <= start) return null
    const durationMs = end - start
    if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`
    if (durationMs < 10000) return `${(durationMs / 1000).toFixed(1)}s`
    return `${Math.round(durationMs / 1000)}s`
  }, [part.time?.created, part.time?.completed])
  const summaryText = collapsedPreview || (isPartStreaming ? t('reasoning.thinking') : '')
  const hasLineBreak = /[\r\n]/.test(rawText)

  const measureSummaryOverflow = useCallback(() => {
    if (reasoningDisplayMode !== 'italic' && reasoningDisplayMode !== 'markdown') return
    const containerEl = summaryContainerRef.current
    const measureEl = summaryMeasureRef.current
    if (!containerEl || !measureEl) return
    const overflow = measureEl.scrollWidth - containerEl.clientWidth > 1
    setSummaryOverflow(prev => (prev === overflow ? prev : overflow))
  }, [reasoningDisplayMode])

  useEffect(() => {
    let frameId: number | null = null

    if (isPartStreaming && hasContent) {
      frameId = requestAnimationFrame(() => {
        setExpanded(true, { touched: false, respectUser: true })
      })
    } else if (!isPartStreaming) {
      frameId = requestAnimationFrame(() => {
        setExpanded(false, { touched: false, respectUser: true })
      })
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [hasContent, isPartStreaming, setExpanded])

  useEffect(() => {
    if (reasoningDisplayMode !== 'capsule') return
    if (isPartStreaming && expanded && scrollAreaRef.current) {
      scrollAreaRef.current.scrollTop = scrollAreaRef.current.scrollHeight
    }
  }, [displayText, isPartStreaming, expanded, reasoningDisplayMode])

  useEffect(() => {
    if (reasoningDisplayMode !== 'italic' && reasoningDisplayMode !== 'markdown') return
    measureSummaryOverflow()

    const raf = requestAnimationFrame(measureSummaryOverflow)
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && summaryContainerRef.current) {
      ro = new ResizeObserver(measureSummaryOverflow)
      ro.observe(summaryContainerRef.current)
    }

    const fontsReady = document.fonts?.ready
    if (fontsReady && typeof fontsReady.then === 'function') {
      fontsReady.then(() => measureSummaryOverflow()).catch(() => {})
    }

    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [reasoningDisplayMode, summaryText, measureSummaryOverflow])

  if (!hasContent) return null

  if (reasoningDisplayMode === 'italic' || reasoningDisplayMode === 'markdown') {
    const isMarkdownMode = reasoningDisplayMode === 'markdown'
    const shouldUseToggle = isPartStreaming || hasLineBreak || summaryOverflow
    const expandedMetaText = isPartStreaming
      ? t('reasoning.thinking')
      : thoughtDurationLabel
        ? t('reasoning.thoughtFor', { duration: thoughtDurationLabel })
        : t('reasoning.thoughtProcess')
    // 展开态状态行：inline-block 按文字宽度铺渐变（block 会铺满父级，短词像整段闪）
    // italic 模式保留斜体；扫光靠 layout，不靠去掉 italic
    const expandedMetaClassName = [
      'inline-block text-[length:var(--fs-sm)] leading-5',
      isMarkdownMode ? '' : 'italic',
      isPartStreaming ? 'reasoning-shimmer-text' : 'text-text-400',
    ]
      .filter(Boolean)
      .join(' ')
    const summaryClassName = isPartStreaming
      ? 'text-[length:var(--fs-sm)] leading-5 text-text-200 whitespace-nowrap overflow-hidden text-ellipsis'
      : 'text-[length:var(--fs-sm)] leading-5 text-text-300 whitespace-nowrap overflow-hidden text-ellipsis'
    // 折叠态 markdown：只渲染第一行 + 单行省略号（对齐斜体）
    const collapsedMarkdownClassName = [
      'h-5 max-h-5 overflow-hidden whitespace-nowrap text-ellipsis',
      isPartStreaming ? 'text-text-200' : 'text-text-300',
      isPartStreaming ? 'reasoning-shimmer-text' : '',
      // 第一行 markdown 压成单行，才能吃到 text-ellipsis
      '[&_.markdown-stream-block]:!my-0 [&_.markdown-stream-block]:inline',
      '[&_p]:!my-0 [&_p]:inline',
      '[&_h1]:!my-0 [&_h1]:inline [&_h2]:!my-0 [&_h2]:inline [&_h3]:!my-0 [&_h3]:inline',
      '[&_ul]:!my-0 [&_ol]:!my-0 [&_li]:inline [&_li]:!my-0',
      '[&_pre]:!my-0 [&_pre]:inline',
      '[&_code]:inline',
      // 行内代码在折叠行里只留等宽，去掉盒子（底色/描边/内边距/圆角）：
      // 折叠行只有 20px 高且 overflow-hidden，带盒子的 chip 会被裁掉上下边框
      '[&_code]:bg-transparent [&_code]:border-0 [&_code]:px-0 [&_code]:py-0 [&_code]:rounded-none',
      '[&_blockquote]:!my-0 [&_blockquote]:inline',
      '[&_br]:hidden',
    ].join(' ')

    // 与工具 steps / 过程折叠块对齐：header 用 MSG_SPACING.header，根节点不再额外加 py
    const content = shouldUseToggle ? (
      <div className="flex flex-col">
        <button
          type="button"
          ref={headerRef}
          onClick={toggleExpanded}
          aria-expanded={expanded}
          className={`group/reasoning flex w-full min-w-0 items-center gap-1.5 rounded-md ${MSG_SPACING.header} m-0 border-0 bg-transparent text-left cursor-pointer text-text-400 hover:bg-bg-200/30 hover:text-text-200 transition-colors`}
        >
          <div ref={summaryContainerRef} className="relative min-w-0 flex-1 overflow-hidden">
            <span className="relative block min-w-0 max-w-full">
              {expanded ? (
                <span className={expandedMetaClassName}>{expandedMetaText}</span>
              ) : isMarkdownMode ? (
                <div className={`min-w-0 text-[length:var(--fs-sm)] leading-5 ${collapsedMarkdownClassName}`}>
                  <MarkdownRenderer
                    content={collapsedMarkdownPreview}
                    variant="reasoning"
                    isStreaming={isPartStreaming}
                  />
                </div>
              ) : (
                <span
                  className={['block min-w-0 italic', summaryClassName, isPartStreaming ? 'reasoning-shimmer-text' : '']
                    .filter(Boolean)
                    .join(' ')}
                >
                  {summaryText}
                </span>
              )}
            </span>
            <span
              ref={summaryMeasureRef}
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 invisible whitespace-nowrap text-[length:var(--fs-sm)] leading-5 ${
                isMarkdownMode ? '' : 'italic'
              }`}
            >
              {summaryText}
            </span>
          </div>
          <span className={chevronClass(expanded, 'sm', 'group-hover/reasoning:text-text-300')}>
            <ChevronDownIcon size={12} />
          </span>
        </button>

        <MessageExpandPanel open={expanded} clip>
          {shouldRenderBody &&
            (isMarkdownMode ? (
              <div className={`${MSG_SPACING.body} text-[length:var(--fs-sm)]`}>
                <MarkdownRenderer content={displayText} variant="reasoning" isStreaming={isPartStreaming} />
              </div>
            ) : (
              <div
                className={`${MSG_SPACING.body} text-[length:var(--fs-sm)] leading-6 italic whitespace-pre-wrap break-words overflow-x-hidden text-text-300`}
              >
                {displayText}
              </div>
            ))}
        </MessageExpandPanel>
      </div>
    ) : (
      <div
        ref={summaryContainerRef}
        className={`relative min-w-0 overflow-hidden ${MSG_SPACING.header} text-[length:var(--fs-sm)]`}
      >
        {isMarkdownMode ? (
          <MarkdownRenderer content={displayText} variant="reasoning" isStreaming={isPartStreaming} />
        ) : (
          <span className="block min-w-0 text-[length:var(--fs-sm)] leading-5 italic whitespace-pre-wrap break-words text-text-300">
            {displayText}
          </span>
        )}
        <span
          ref={summaryMeasureRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 invisible whitespace-nowrap text-[length:var(--fs-sm)] leading-5 ${
            isMarkdownMode ? '' : 'italic'
          }`}
        >
          {summaryText}
        </span>
      </div>
    )

    return (
      <div ref={rootRef}>
        {ITALIC_SHOW_LEADING_GLYPH ? (
          <div className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-1.5 items-start">
            <span className="inline-flex h-5 w-[14px] items-start justify-center pt-[6px] text-text-500">
              {isPartStreaming ? <SpinnerIcon className="animate-spin" size={14} /> : <LightbulbIcon size={14} />}
            </span>
            <div className="min-w-0">{content}</div>
          </div>
        ) : (
          content
        )}

        <span className="sr-only" role="status" aria-live="polite">
          {summaryText}
        </span>
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className={`ring-1 ring-inset ring-border-300/20 rounded-lg overflow-hidden transition-all duration-300 ease-out ${
        expanded ? 'w-full' : 'w-[260px]'
      }`}
    >
      <button
        type="button"
        ref={headerRef}
        onClick={toggleExpanded}
        disabled={!hasContent && !isPartStreaming}
        className={`w-full grid grid-cols-[auto_minmax(0,1fr)_12px] items-center gap-x-1.5 px-2 py-2 text-text-400 hover:bg-bg-200/50 transition-colors ${
          !hasContent ? 'cursor-default' : ''
        }`}
      >
        <span className="inline-flex w-[14px] items-center justify-center shrink-0">
          {isPartStreaming ? (
            <SpinnerIcon className="animate-spin shrink-0" size={14} />
          ) : (
            <LightbulbIcon className="shrink-0" size={14} />
          )}
        </span>
        <span className="text-[length:var(--fs-sm)] font-medium leading-5 whitespace-nowrap text-left">
          {isPartStreaming ? t('reasoning.thinking') : t('reasoning.thinkingLabel')}
        </span>
        <span className={chevronClass(expanded, 'sm')}>
          <ChevronDownIcon size={12} />
        </span>
      </button>

      <MessageExpandPanel open={expanded} clip>
        {shouldRenderBody && (
          <ScrollArea ref={scrollAreaRef} maxHeight={192} className="border-t border-border-300/20 bg-bg-200/30">
            <div className="px-2 py-2 text-text-300 text-[length:var(--fs-sm)] font-mono whitespace-pre-wrap break-words overflow-x-hidden">
              {displayText}
            </div>
          </ScrollArea>
        )}
      </MessageExpandPanel>
    </div>
  )
})
