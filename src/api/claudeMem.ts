import type { McpServerConfig } from '../types/api/mcp'

export const CLAUDE_MEM_HOMEPAGE_URL = 'https://github.com/thedotmack/claude-mem'
export const CLAUDE_MEM_LOCAL_STDIO_COMMAND = ['npx', '-y', 'claude-mem@17.18.1', 'mcp'] as const
export const CLAUDE_MEM_HOSTED_MCP_URL = 'https://cmem.ai/api/mcp'
export const CLAUDE_MEM_OAUTH_REGISTER_URL = 'https://cmem.ai/oauth/register'

export const CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS = 200_000
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_OPS = 400_000
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_PASSES = 4
export const CLAUDE_MEM_DEFAULT_MAX_METADATA_CHARS = 200_000

export type ClaudeMemPresetMode = 'local' | 'hosted'

export interface ClaudeMemMcpPreset {
  mode: ClaudeMemPresetMode
  name: string
  config: McpServerConfig
  commandLine?: string
  url?: string
  oauthRegisterUrl?: string
}

export interface ClaudeMemScrubOptions {
  maxChars?: number
  maxOps?: number
  maxPasses?: number
}

export type ClaudeMemScrubResult =
  | { ok: true; value: string; strippedSpans: number }
  | { ok: false; reason: 'scan_cap_exceeded' | 'pass_exhausted' }

export interface ClaudeMemSessionNoteInput {
  project: string
  text: string
  title?: string
  metadata?: Record<string, unknown>
  scrubOptions?: ClaudeMemScrubOptions
}

export type ClaudeMemSessionNoteResult =
  | {
      ok: true
      payload: {
        project: string
        title?: string
        text: string
        metadata?: Record<string, string | number | boolean | null>
      }
    }
  | {
      ok: false
      reason: 'invalid_project' | 'scan_cap_exceeded' | 'pass_exhausted' | 'empty_after_redaction'
    }

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function validateClaudeMemProject(project: unknown): string | null {
  if (typeof project !== 'string') return null
  if (hasControlChars(project)) return null
  const trimmed = project.trim()
  if (trimmed.length === 0) return null
  return trimmed
}

export function deriveClaudeMemProject(directory?: string | null): string | null {
  if (typeof directory !== 'string') return null
  if (hasControlChars(directory)) return null
  const trimmed = directory.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return null
  const parts = trimmed.split(/[\\/]+/).filter(Boolean)
  const rawBase = parts[parts.length - 1] ?? 'workspace'
  const safeBase =
    rawBase
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'workspace'
  let hash = 0x811c9dc5
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0')
  return `${safeBase}-${suffix}`
}

export const CLAUDE_MEM_MCP_PRESETS: Record<ClaudeMemPresetMode, ClaudeMemMcpPreset> = {
  local: {
    mode: 'local',
    name: 'claude-mem',
    config: {
      type: 'local',
      command: [...CLAUDE_MEM_LOCAL_STDIO_COMMAND],
    },
    commandLine: CLAUDE_MEM_LOCAL_STDIO_COMMAND.join(' '),
  },
  hosted: {
    mode: 'hosted',
    name: 'claude-mem-hosted',
    config: {
      type: 'remote',
      url: CLAUDE_MEM_HOSTED_MCP_URL,
    },
    url: CLAUDE_MEM_HOSTED_MCP_URL,
    oauthRegisterUrl: CLAUDE_MEM_OAUTH_REGISTER_URL,
  },
}

export function buildClaudeMemMcpPreset(
  mode: ClaudeMemPresetMode,
  options: { name?: string; project?: string } = {},
): ClaudeMemMcpPreset {
  const customName = options.name !== undefined ? options.name.trim() : undefined
  if (customName !== undefined && (customName.length === 0 || hasControlChars(customName))) {
    throw new Error('Claude-Mem MCP server name must be non-empty and free of control characters')
  }

  let validatedProject: string | undefined
  if (options.project !== undefined) {
    const valid = validateClaudeMemProject(options.project)
    if (!valid) {
      throw new Error('Claude-Mem project must be a non-empty string without control characters')
    }
    validatedProject = valid
  }

  if (mode === 'local') {
    const config: McpServerConfig = {
      type: 'local',
      command: [...CLAUDE_MEM_LOCAL_STDIO_COMMAND],
      ...(validatedProject ? { environment: { CLAUDE_MEM_PROJECT: validatedProject } } : {}),
    }
    return {
      mode,
      name: customName ?? CLAUDE_MEM_MCP_PRESETS.local.name,
      config,
      commandLine: CLAUDE_MEM_LOCAL_STDIO_COMMAND.join(' '),
    }
  }

  return {
    mode,
    name: customName ?? CLAUDE_MEM_MCP_PRESETS.hosted.name,
    config: {
      type: 'remote',
      url: CLAUDE_MEM_HOSTED_MCP_URL,
    },
    url: CLAUDE_MEM_HOSTED_MCP_URL,
    oauthRegisterUrl: CLAUDE_MEM_OAUTH_REGISTER_URL,
  }
}

export function buildClaudeMemOpenCodeConfigSnippet(
  mode: ClaudeMemPresetMode,
  options: { name?: string; project?: string } = {},
): string {
  const preset = buildClaudeMemMcpPreset(mode, options)
  return `${JSON.stringify(
    {
      mcp: {
        servers: {
          [preset.name]: preset.config,
        },
      },
    },
    null,
    2,
  )}\n`
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function isTagNameBoundary(code: number | undefined): boolean {
  return code === undefined || isAsciiWhitespace(code) || code === 62 /* '>' */ || code === 47 /* '/' */
}

interface PrivateFrame {
  start: number
  frameReconstructed: boolean
}

/**
 * Linear-time, quote-aware `<private>` tag scrubber with reconstructed closer protection
 * and bounded finite scan caps (`maxChars`, `maxOps`, `maxPasses`).
 */
export function scrubPrivateTags(input: string, options: ClaudeMemScrubOptions = {}): ClaudeMemScrubResult {
  const maxChars = options.maxChars ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS
  const maxOps = options.maxOps ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_OPS
  const maxPasses = options.maxPasses ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_PASSES

  if (input.length > maxChars || maxChars < 0 || maxOps < 0 || maxPasses < 1) {
    return { ok: false, reason: 'scan_cap_exceeded' }
  }

  let current = input
  let splicedBoundary = new Uint8Array(current.length + 1)
  let totalStripped = 0
  let ops = 0

  for (let pass = 0; pass <= maxPasses; pass += 1) {
    if (current.length > maxChars) {
      return { ok: false, reason: 'scan_cap_exceeded' }
    }

    const stack: PrivateFrame[] = []
    const removeRanges: Array<[number, number]> = []
    const len = current.length
    let i = 0

    while (i < len) {
      ops += 1
      if (ops > maxOps) {
        return { ok: false, reason: 'scan_cap_exceeded' }
      }

      if (current.charCodeAt(i) !== 60 /* '<' */) {
        i += 1
        continue
      }

      // Check closing tag: </private ...>
      if (
        i + 9 <= len &&
        current.slice(i, i + 9).toLowerCase() === '</private' &&
        isTagNameBoundary(current.charCodeAt(i + 9))
      ) {
        let j = i + 9
        while (j < len && isAsciiWhitespace(current.charCodeAt(j))) {
          j += 1
          ops += 1
          if (ops > maxOps) return { ok: false, reason: 'scan_cap_exceeded' }
        }
        if (j < len && current.charCodeAt(j) === 62 /* '>' */) {
          let tokenReconstructed = false
          for (let k = i + 1; k <= j; k += 1) {
            if (splicedBoundary[k] === 1) {
              tokenReconstructed = true
              break
            }
          }

          if (stack.length > 0) {
            const top = stack[stack.length - 1]
            if (tokenReconstructed && !top.frameReconstructed) {
              // Reconstructed </private> cannot pop an original outer <private> scope.
              i = j + 1
              continue
            }
            stack.pop()
            if (stack.length === 0) {
              removeRanges.push([top.start, j + 1])
            }
          } else {
            // Stray </private> outside any open scope.
            removeRanges.push([i, j + 1])
          }
          i = j + 1
          continue
        }
      }

      // Check opening tag: <private ...>
      if (
        i + 8 <= len &&
        current.slice(i, i + 8).toLowerCase() === '<private' &&
        isTagNameBoundary(current.charCodeAt(i + 8))
      ) {
        let j = i + 8
        let quote: number | null = null
        let foundClose = false
        let lastNonWsBeforeClose = 0

        while (j < len) {
          ops += 1
          if (ops > maxOps) return { ok: false, reason: 'scan_cap_exceeded' }
          const ch = current.charCodeAt(j)
          if (quote !== null) {
            if (ch === quote) {
              quote = null
            }
            j += 1
            continue
          }
          if (ch === 34 /* '"' */ || ch === 39 /* "'" */) {
            quote = ch
            lastNonWsBeforeClose = ch
            j += 1
            continue
          }
          if (ch === 62 /* '>' */) {
            foundClose = true
            break
          }
          if (!isAsciiWhitespace(ch)) {
            lastNonWsBeforeClose = ch
          }
          j += 1
        }

        if (!foundClose) {
          // Unclosed <private ... without '>' runs to EOF.
          if (stack.length === 0) {
            removeRanges.push([i, len])
          }
          break
        }

        let tokenReconstructed = false
        for (let k = i + 1; k <= j; k += 1) {
          if (splicedBoundary[k] === 1) {
            tokenReconstructed = true
            break
          }
        }

        const isSelfClosing = lastNonWsBeforeClose === 47 /* '/' */
        if (isSelfClosing) {
          if (stack.length === 0) {
            removeRanges.push([i, j + 1])
          }
        } else {
          stack.push({ start: i, frameReconstructed: tokenReconstructed })
        }
        i = j + 1
        continue
      }

      i += 1
    }

    if (stack.length > 0) {
      const outermost = stack[0]
      removeRanges.push([outermost.start, len])
    }

    if (removeRanges.length === 0) {
      return { ok: true, value: current, strippedSpans: totalStripped }
    }

    if (pass === maxPasses) {
      return { ok: false, reason: 'pass_exhausted' }
    }

    totalStripped += removeRanges.length

    // Rebuild string and boundary provenance in O(N).
    const chunks: string[] = []
    let keptLength = 0
    let cursor = 0
    for (const [start, end] of removeRanges) {
      if (start > cursor) {
        chunks.push(current.slice(cursor, start))
        keptLength += start - cursor
      }
      cursor = end
    }
    if (cursor < len) {
      chunks.push(current.slice(cursor))
      keptLength += len - cursor
    }

    const nextSpliced = new Uint8Array(keptLength + 1)
    let outIdx = 0
    cursor = 0
    for (const [start, end] of removeRanges) {
      if (start > cursor) {
        for (let k = cursor; k < start; k += 1) {
          if (splicedBoundary[k] === 1 && outIdx > 0) {
            nextSpliced[outIdx] = 1
          }
          outIdx += 1
        }
      }
      nextSpliced[outIdx] = 1
      cursor = end
    }
    if (cursor < len) {
      for (let k = cursor; k < len; k += 1) {
        if (splicedBoundary[k] === 1 && outIdx > 0) {
          nextSpliced[outIdx] = 1
        }
        outIdx += 1
      }
    }

    current = chunks.join('')
    splicedBoundary = nextSpliced
  }

  return { ok: false, reason: 'pass_exhausted' }
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
const BEARER_TOKEN_RE = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const API_KEY_TOKEN_RE =
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-[a-z0-9_-]*-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|A(?:KIA|SIA)[0-9A-Z]{16})(?![A-Za-z0-9_])/gi

export function redactClaudeMemSecrets(input: string): string {
  return input
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(BEARER_TOKEN_RE, '$1 [REDACTED]')
    .replace(API_KEY_TOKEN_RE, '[REDACTED_KEY]')
}

/**
 * Prepares a sanitized, project-scoped session memory note for MCP tool handoff
 * without issuing any browser HTTP calls to `:37777`.
 */
export function prepareClaudeMemSessionNote(input: ClaudeMemSessionNoteInput): ClaudeMemSessionNoteResult {
  const project = validateClaudeMemProject(input.project)
  if (!project) {
    return { ok: false, reason: 'invalid_project' }
  }

  const maxChars = input.scrubOptions?.maxChars ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS
  const scrubbedText = scrubPrivateTags(input.text, input.scrubOptions)
  if (!scrubbedText.ok) {
    return { ok: false, reason: scrubbedText.reason }
  }

  let cleanTitle: string | undefined
  if (input.title !== undefined) {
    const scrubbedTitle = scrubPrivateTags(input.title, input.scrubOptions)
    if (!scrubbedTitle.ok) {
      return { ok: false, reason: scrubbedTitle.reason }
    }
    const redactedTitle = redactClaudeMemSecrets(scrubbedTitle.value).trim()
    if (redactedTitle.length > 0) {
      cleanTitle = redactedTitle
    }
  }

  let cleanMetadata: Record<string, string | number | boolean | null> | undefined
  if (input.metadata !== undefined) {
    let totalMetaChars = 0
    cleanMetadata = {}
    for (const [rawKey, rawValue] of Object.entries(input.metadata)) {
      totalMetaChars += rawKey.length
      if (totalMetaChars > maxChars) {
        return { ok: false, reason: 'scan_cap_exceeded' }
      }
      const scrubbedKey = scrubPrivateTags(rawKey, input.scrubOptions)
      if (!scrubbedKey.ok) {
        return { ok: false, reason: scrubbedKey.reason }
      }
      const safeKey = redactClaudeMemSecrets(scrubbedKey.value).trim()
      if (!safeKey) continue

      if (typeof rawValue === 'string') {
        totalMetaChars += rawValue.length
        if (totalMetaChars > maxChars) {
          return { ok: false, reason: 'scan_cap_exceeded' }
        }
        const scrubbedVal = scrubPrivateTags(rawValue, input.scrubOptions)
        if (!scrubbedVal.ok) {
          return { ok: false, reason: scrubbedVal.reason }
        }
        cleanMetadata[safeKey] = redactClaudeMemSecrets(scrubbedVal.value)
      } else if (typeof rawValue === 'number' || typeof rawValue === 'boolean' || rawValue === null) {
        cleanMetadata[safeKey] = rawValue
      } else {
        const serialized = JSON.stringify(rawValue)
        totalMetaChars += serialized.length
        if (totalMetaChars > maxChars) {
          return { ok: false, reason: 'scan_cap_exceeded' }
        }
        const scrubbedSerialized = scrubPrivateTags(serialized, input.scrubOptions)
        if (!scrubbedSerialized.ok) {
          return { ok: false, reason: scrubbedSerialized.reason }
        }
        cleanMetadata[safeKey] = redactClaudeMemSecrets(scrubbedSerialized.value)
      }
    }
  }

  const cleanText = redactClaudeMemSecrets(scrubbedText.value).trim()
  if (cleanText.length === 0) {
    return { ok: false, reason: 'empty_after_redaction' }
  }

  return {
    ok: true,
    payload: {
      project,
      ...(cleanTitle !== undefined ? { title: cleanTitle } : {}),
      text: cleanText,
      ...(cleanMetadata && Object.keys(cleanMetadata).length > 0 ? { metadata: cleanMetadata } : {}),
    },
  }
}
