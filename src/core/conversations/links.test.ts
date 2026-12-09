import { expect, it } from 'vitest'
import { isSessionLink, parseSessionLink } from './links'

it('reads Codex and URL-encoded Claude IDs without treating them as actions', () => {
  expect(parseSessionLink('codex-harness://session?thread=old-session')).toBe('old-session')
  expect(parseSessionLink('codex-harness://session?thread=claude%3Aold-session')).toBe('claude:old-session')
})

it('rejects malformed links, duplicate IDs and execution parameters', () => {
  for (const link of [
    'https://session?thread=a', 'codex-harness://session', 'codex-harness://session?thread=',
    'codex-harness://session?thread=a&thread=b', 'codex-harness://session?thread=a&prompt=run',
    'codex-harness://session?thread=a&execute=true', 'codex-harness://session/path?thread=a',
    'codex-harness://user@session?thread=a', 'codex-harness://session:12?thread=a',
    'codex-harness://session?thread=a#action', 'codex-harness://session?thread=%00',
    'codex-harness://session?thread=a+b', `codex-harness://session?thread=${'x'.repeat(513)}`,
  ]) {
    expect(isSessionLink(link), link).toBe(false)
    expect(() => parseSessionLink(link), link).toThrow()
  }
})
