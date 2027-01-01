/** 技能名：input.name 优先，metadata.name 兜底（官方 skillToolName 同款） */
export function skillToolName(input: Record<string, unknown>, metadata: Record<string, unknown>): string | undefined {
  const name = input.name ?? metadata.name
  return typeof name === 'string' && name ? name : undefined
}
