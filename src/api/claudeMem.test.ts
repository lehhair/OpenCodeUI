import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_MEM_HOMEPAGE_URL,
  CLAUDE_MEM_HOSTED_MCP_URL,
  CLAUDE_MEM_LOCAL_STDIO_COMMAND,
  CLAUDE_MEM_MCP_PRESETS,
  CLAUDE_MEM_OAUTH_REGISTER_URL,
  buildClaudeMemMcpPreset,
  buildClaudeMemOpenCodeConfigSnippet,
  deriveClaudeMemProject,
  prepareClaudeMemSessionNote,
  redactClaudeMemSecrets,
  scrubPrivateTags,
  validateClaudeMemProject,
} from './claudeMem'

const { mcpAddMock } = vi.hoisted(() => ({
  mcpAddMock: vi.fn(),
}))

vi.mock('./sdk', () => ({
  getSDKClient: () => ({
    mcp: {
      add: mcpAddMock,
    },
  }),
}))

vi.mock('./location', () => ({
  locationParam: (directory?: string) => (directory ? { directory } : undefined),
}))

describe('claudeMem presets and session note sanitizer', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mcpAddMock.mockReset().mockResolvedValue(undefined)
  })

  it('pins local stdio and hosted Streamable-HTTP MCP presets without UTM or :37777 calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    expect(CLAUDE_MEM_HOMEPAGE_URL).toBe('https://github.com/thedotmack/claude-mem')
    expect(CLAUDE_MEM_LOCAL_STDIO_COMMAND).toEqual(['npx', '-y', 'claude-mem@17.18.1', 'mcp'])
    expect(CLAUDE_MEM_HOSTED_MCP_URL).toBe('https://cmem.ai/api/mcp')
    expect(CLAUDE_MEM_OAUTH_REGISTER_URL).toBe('https://cmem.ai/oauth/register')

    expect(CLAUDE_MEM_MCP_PRESETS.local.config).toEqual({
      type: 'local',
      command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
    })
    expect(CLAUDE_MEM_MCP_PRESETS.hosted.config).toEqual({
      type: 'remote',
      url: 'https://cmem.ai/api/mcp',
    })

    const scoped = buildClaudeMemMcpPreset('local', { project: 'opencode-ui-demo' })
    expect(scoped.config).toEqual({
      type: 'local',
      command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
      environment: { CLAUDE_MEM_PROJECT: 'opencode-ui-demo' },
    })

    const snippet = JSON.parse(buildClaudeMemOpenCodeConfigSnippet('hosted')) as {
      mcp: { servers: Record<string, unknown> }
    }
    expect(snippet.mcp.servers['claude-mem-hosted']).toEqual({
      type: 'remote',
      url: 'https://cmem.ai/api/mcp',
    })

    const { installClaudeMemMcpPreset } = await import('./mcp')
    expect(mcpAddMock).not.toHaveBeenCalled()

    await installClaudeMemMcpPreset('local', {
      project: 'opencode-ui-demo',
      directory: '/workspace/opencode-ui',
    })
    expect(mcpAddMock).toHaveBeenCalledTimes(1)
    expect(mcpAddMock).toHaveBeenCalledWith({
      server: 'claude-mem',
      config: {
        type: 'local',
        command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
        environment: { CLAUDE_MEM_PROJECT: 'opencode-ui-demo' },
      },
      location: { directory: '/workspace/opencode-ui' },
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fails closed on empty, whitespace, or CR/LF project names', () => {
    expect(validateClaudeMemProject('')).toBeNull()
    expect(validateClaudeMemProject('   \t ')).toBeNull()
    expect(validateClaudeMemProject('demo\nproject')).toBeNull()
    expect(validateClaudeMemProject('demo\rproject')).toBeNull()
    expect(validateClaudeMemProject('opencode-ui')).toBe('opencode-ui')

    expect(() => buildClaudeMemMcpPreset('local', { project: '   ' })).toThrow(/project/i)
    expect(() => buildClaudeMemMcpPreset('local', { project: 'bad\nname' })).toThrow(/project/i)

    expect(deriveClaudeMemProject('')).toBeNull()
    const derived = deriveClaudeMemProject('/workspace/OpenCodeUI')
    expect(derived).toMatch(/^opencodeui-[0-9a-f]{8}$/)
    expect(deriveClaudeMemProject('/workspace/OpenCodeUI')).toBe(derived)
  })

  it('scrubs nested, quoted-attribute, stray, unclosed, and reconstructed <private> spans safely', () => {
    expect(scrubPrivateTags('before <private>inner <private>deep</private> tail</private> after')).toEqual({
      ok: true,
      value: 'before  after',
      strippedSpans: 1,
    })

    expect(scrubPrivateTags('ok <private note="</private>">secret</private> done')).toEqual({
      ok: true,
      value: 'ok  done',
      strippedSpans: 1,
    })

    expect(scrubPrivateTags('</private>visible')).toEqual({
      ok: true,
      value: 'visible',
      strippedSpans: 1,
    })

    expect(scrubPrivateTags('keep <private>unclosed secret')).toEqual({
      ok: true,
      value: 'keep ',
      strippedSpans: 1,
    })

    // Reconstructed closer guard: stripping inner <private>x</private> leaves </private>
    // across a spliced boundary; it must never pop an original outer <private> scope.
    const reconstructedInput = '<private>secret1 </pri<private>x</private>vate> leak'
    const reconstructedResult = scrubPrivateTags(reconstructedInput)
    expect(reconstructedResult).toEqual({
      ok: true,
      value: '',
      strippedSpans: 1,
    })

    // Fail closed when pass budget is exhausted by deeply nested reconstructed tags.
    const makeLayer = (inner: string, body: string) => `<pri${inner}vate>${body}</pri${inner}vate>`
    let fiveLayerNested = '<private>x</private>'
    for (const label of ['a', 'b', 'c', 'secret']) {
      fiveLayerNested = makeLayer(fiveLayerNested, label)
    }
    expect(scrubPrivateTags(fiveLayerNested, { maxPasses: 3 })).toEqual({
      ok: false,
      reason: 'pass_exhausted',
    })
    expect(scrubPrivateTags(fiveLayerNested, { maxPasses: 5 })).toEqual({
      ok: true,
      value: '',
      strippedSpans: 31,
    })
  })

  it('refuses un-monkeypatched oversized inputs via finite scan caps before any write', () => {
    const oversizedText = 'a'.repeat(600_000)
    expect(
      prepareClaudeMemSessionNote({
        project: 'opencode-ui',
        text: oversizedText,
      }),
    ).toEqual({ ok: false, reason: 'scan_cap_exceeded' })

    const oversizedTitle = 't'.repeat(250_000)
    expect(
      prepareClaudeMemSessionNote({
        project: 'opencode-ui',
        title: oversizedTitle,
        text: 'valid note',
      }),
    ).toEqual({ ok: false, reason: 'scan_cap_exceeded' })

    const oversizedMetadataValue = 'm'.repeat(250_000)
    expect(
      prepareClaudeMemSessionNote({
        project: 'opencode-ui',
        text: 'valid note',
        metadata: { blob: oversizedMetadataValue },
      }),
    ).toEqual({ ok: false, reason: 'scan_cap_exceeded' })
  })

  it('redacts Bearer, API-key, and PEM secrets across text, title, and metadata keys/values', () => {
    const sample = [
      'authorization: bearer tok_secret_1234567890',
      'openai=sk-proj-abcdefghijklmnopqrstuvwxyz1234',
      'gh=ghp_1234567890abcdef1234567890abcdef',
      'slack=xoxb-1234567890-abcdefg',
      'google=AIzaSyDummyKeyValue1234567890abcdef',
      'aws=AKIAIOSFODNN7EXAMPLE',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBALeak\n-----END RSA PRIVATE KEY-----',
    ].join('\n')

    const redacted = redactClaudeMemSecrets(sample)
    expect(redacted).not.toContain('tok_secret_1234567890')
    expect(redacted).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz1234')
    expect(redacted).not.toContain('ghp_1234567890abcdef1234567890abcdef')
    expect(redacted).not.toContain('xoxb-1234567890-abcdefg')
    expect(redacted).not.toContain('AIzaSyDummyKeyValue1234567890abcdef')
    expect(redacted).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(redacted).not.toContain('MIIBOgIBAAJBALeak')

    const prepared = prepareClaudeMemSessionNote({
      project: 'opencode-ui',
      title: 'Token bearer my_secret_token_999999',
      text: '<private>secret</private>Session note with sk-proj-abcdefghijklmnopqrstuvwxyz1234',
      metadata: {
        key_ghp_1234567890abcdef1234567890abcdef: 'val_AIzaSyDummyKeyValue1234567890abcdef',
      },
    })
    expect(prepared.ok).toBe(true)
    if (prepared.ok) {
      expect(prepared.payload.title).toBe('Token bearer [REDACTED]')
      expect(prepared.payload.text).toBe('Session note with [REDACTED_KEY]')
      expect(prepared.payload.metadata).toEqual({
        'key_[REDACTED_KEY]': 'val_[REDACTED_KEY]',
      })
    }

    expect(
      prepareClaudeMemSessionNote({
        project: 'opencode-ui',
        text: '<private>only private content</private>',
      }),
    ).toEqual({ ok: false, reason: 'empty_after_redaction' })
  })
})
