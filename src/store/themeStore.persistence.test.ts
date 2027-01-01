import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThemeBackup } from './themeStore'

async function importFreshThemeStore() {
  vi.resetModules()
  return import('./themeStore')
}

describe('themeStore 持久化与备份完整性', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('reasoningDisplayMode = capsule 在重载后保留', async () => {
    localStorage.setItem('reasoning-display-mode', 'capsule')
    const { themeStore } = await importFreshThemeStore()
    expect(themeStore.reasoningDisplayMode).toBe('capsule')
  })

  it('备份导入覆盖全部持久化设置，并可被重新加载', async () => {
    const codeBlockThemes = await import('../lib/codeBlockThemes')
    const altLight = codeBlockThemes.AVAILABLE_CODE_BLOCK_THEMES.find(
      item => item.type === 'light' && item.id !== codeBlockThemes.DEFAULT_CODE_BLOCK_THEME_LIGHT,
    )
    const altDark = codeBlockThemes.AVAILABLE_CODE_BLOCK_THEMES.find(
      item => item.type === 'dark' && item.id !== codeBlockThemes.DEFAULT_CODE_BLOCK_THEME_DARK,
    )
    expect(altLight && altDark).toBeTruthy()

    const backup: ThemeBackup = {
      presetId: 'claude',
      colorMode: 'dark',
      customCSS: ':root { --demo: 1; }',
      customCSSSnippets: [{ id: 'snippet-1', name: 'Demo', css: 'body { --x: 1; }', createdAt: 1, updatedAt: 2 }],
      activeCustomCSSSnippetId: 'snippet-1',
      collapseUserMessages: false,
      renderUserMarkdown: true,
      renderHtmlContent: true,
      streamPacingEnabled: false,
      streamFadeEnabled: false,
      markdownCodeFoldEnabled: false,
      stepFinishDisplay: {
        latestOnly: false,
        tokens: false,
        cache: false,
        cost: false,
        duration: false,
        turnDuration: false,
        agent: true,
        model: true,
        completedAt: true,
      },
      completedAtFormat: 'dateTime',
      reasoningDisplayMode: 'capsule',
      wideMode: true,
      chatContentWidth: 912,
      chatInputWidth: 733,
      diffStyle: 'changeBars',
      descriptiveToolSteps: false,
      inlineToolRequests: false,
      codeWordWrap: true,
      uiFontScale: 2,
      codeFontScale: 1,
      toolCardStyle: 'classic',
      immersiveMode: false,
      compactInlinePermission: false,
      compactionAutoCollapse: false,
      queueAutoCollapse: false,
      glassEffect: false,
      appearanceStyle: 'glass',
      glassAlpha: 0.42,
      wallpaperEnabled: true,
      wallpaperFit: 'contain',
      wallpaperInChat: true,
      wallpaperFileName: 'sky.png',
      wallpaperUrl: null,
      liveBackdrop: false,
      desktopBackdrop: 'live',
      backdropBlur: 37,
      backdropInterval: 21,
      queueFollowupMessages: true,
      queueDeliveryChipVisible: false,
      manualTerminalTitles: true,
      externalFileDropMode: 'mention',
      outlineCurrentHighlight: false,
      actionsOnLatestAssistantOnly: false,
      desktopCollapsedInputDock: false,
      processCollapseEnabled: true,
      showTimelineNotices: true,
      showTurnDiff: true,
      showQueuedCompaction: true,
      composerSelectorStyle: 'seat',
      codeBlockThemeLight: altLight!.id,
      codeBlockThemeDark: altDark!.id,
    }

    const { importThemeBackup } = await importFreshThemeStore()
    importThemeBackup(backup)

    // 与真实重载一致：丢弃模块缓存后重新构造 store，只从 localStorage 恢复。
    const fresh = await importFreshThemeStore()
    expect(fresh.themeStore.getState()).toEqual(backup)
    expect(fresh.exportThemeBackup()).toEqual(backup)
  })

  it('旧版/非法值与导入时统一规范化（玻璃透明度迁移、抓取间隔与模糊钳制、模式白名单）', async () => {
    const { importThemeBackup } = await importFreshThemeStore()
    importThemeBackup({
      glassAlpha: 0.88, // 旧版固定值 → 迁移到默认浓度
      backdropInterval: 4, // 低于最小 8ms → 钳制
      backdropBlur: 999, // 高于最大 96px → 钳制
      reasoningDisplayMode: 'bogus',
      desktopBackdrop: 'bogus',
    })

    const fresh = await importFreshThemeStore()
    expect(fresh.themeStore.getState()).toMatchObject({
      glassAlpha: 0.6,
      backdropInterval: 8,
      backdropBlur: 96,
      reasoningDisplayMode: 'markdown',
      desktopBackdrop: 'native',
    })
  })
})

