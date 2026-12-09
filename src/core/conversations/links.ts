/** Session links navigate only; they never carry prompts or actions. */
export function parseSessionLink(value: string): string {
  const url = new URL(value)
  const thread = url.searchParams.get('thread')
  if (value.length > 8192 || url.protocol !== 'codex-harness:' || url.host !== 'session'
    || url.username || url.password || url.hash || (url.pathname !== '' && url.pathname !== '/')
    || [...url.searchParams.keys()].some(key => key !== 'thread') || url.searchParams.getAll('thread').length !== 1
    || !thread || thread.length > 512 || /[\s\u0000-\u001f\u007f]/.test(thread)) {
    throw new Error('无效的 Harness 会话链接')
  }
  return thread
}

export function isSessionLink(value: string): boolean {
  try { parseSessionLink(value); return true } catch { return false }
}
