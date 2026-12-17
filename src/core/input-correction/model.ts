import { protectedRanges, type Correction, type Range } from './engine'

export interface ModelReplacement { before: string; after: string }
export interface ModelCorrectionInput { text: string; context: string }
export const MODEL_IDLE_MS = 1200
export const MODEL_INTERVAL_MS = 1500
export const CORRECTION_MODEL = 'gemini-3.8-flash'

const known = new Set('codex harness compass claude gemini gpt deepseek glm kimi qwen minimax swp agw opsgw cmdb sam dns httpdns dpdkdns cachecloud unbound noti sre sop mcp cli api sdk sync async luna sol astra terra'.split(' '))
function literals(text: string): Range[] {
  return protectedRanges(text).map(range => ({ ...range, end: range.end - (text.slice(range.start, range.end).match(/[。！？；，]+$/)?.[0].length ?? 0) }))
}
export function modelProtectedRanges(text: string, ranges: Range[] = []): Range[] {
  const result = [...ranges, ...literals(text)]
  const pattern = /[a-z][a-z0-9+.-]*:\/\/[^\s]+|\b\d+(?:\.\d+)*\b|[A-Za-z][A-Za-z0-9_./:@+\\-]*/gi
  for (const match of text.matchAll(pattern)) {
    const word = match[0].replace(/[.:]+$/, '')
    if (/\d/.test(word[0]) || /[_./:@+\\-]/.test(word) || known.has(word.toLowerCase()) || /^[A-Z]{2,12}$/.test(word)) {
      result.push({ start: match.index!, end: match.index! + word.length })
    }
  }
  return result
}

function overlaps(a: Range, b: Range) { return a.start === a.end && b.start === b.end ? a.start === b.start : a.start < b.end && a.end > b.start }
function redact(text: string, ranges: Range[], start = 0, end = text.length): string {
  let output = '', cursor = start
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    if (range.end <= cursor || range.start >= end) continue
    const from = Math.max(cursor, range.start)
    output += text.slice(cursor, from) + '[受保护内容]'
    cursor = Math.min(end, range.end)
  }
  return output + text.slice(cursor, end)
}

export function sentenceRanges(text: string, blocked: Range[] = []): Array<Range & { complete: boolean }> {
  const output: Array<Range & { complete: boolean }> = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (blocked.some(range => i >= range.start && i < range.end)) continue
    const ch = text[i]
    const stop = /[。？！!?；;\n]/.test(ch) || ch === '.' && !/\d/.test(text[i - 1] ?? '') && (!text[i + 1] || /\s/.test(text[i + 1]))
      || /[,，]/.test(ch) && i + 1 - start >= 64
    if (!stop) continue
    output.push({ start, end: i + 1, complete: true }); start = i + 1
  }
  if (start < text.length) output.push({ start, end: text.length, complete: false })
  return output
}

export interface CorrectionTicket extends Range {
  text: string
  input: ModelCorrectionInput
  valid: boolean
  idle: boolean
  after: string
}

/** Tracks the version of each checked sentence, independently of later typing. */
export class ModelCorrectionDraft {
  text = ''
  blocked: Range[] = []
  private hidden: Range[] = []
  private checked: CorrectionTicket[] = []

  reset() {
    this.checked.forEach(ticket => { ticket.valid = false })
    this.checked = []
  }

  update(text: string, blocked: Range[]) {
    if (text !== this.text) {
      let start = 0, end = this.text.length, nextEnd = text.length
      while (start < end && start < nextEnd && this.text[start] === text[start]) start++
      while (end > start && nextEnd > start && this.text[end - 1] === text[nextEnd - 1]) { end--; nextEnd-- }
      for (const ticket of this.checked) {
        if (ticket.end <= start) continue
        if (ticket.start >= end) { ticket.start += nextEnd - end; ticket.end += nextEnd - end }
        else ticket.valid = false
      }
      this.checked = this.checked.filter(ticket => ticket.valid)
      this.text = text
    }
    this.blocked = modelProtectedRanges(text, blocked)
    // An unfinished sentence growing at either edge is a new sentence version,
    // not an unchanged substring that happens to remain inside the draft.
    const boundaries = text.length <= 12_000 ? sentenceRanges(text, this.blocked) : []
    for (const ticket of this.checked) {
      if (!boundaries.some(span => span.start === ticket.start && span.end === ticket.end)) ticket.valid = false
    }
    this.checked = this.checked.filter(ticket => ticket.valid)
    this.hidden = [...blocked, ...literals(text)]
    for (const match of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s]+|[A-Za-z_][\w.-]*(?:[/\\][\w.-]+)+|\b[A-Za-z_][\w.-]*\.[A-Za-z]{1,8}\b/gi)) {
      this.hidden.push({ start: match.index!, end: match.index! + match[0].replace(/[。！？；，]+$/, '').length })
    }
  }

  next(idle: boolean): CorrectionTicket | null {
    if (!this.text || this.text.length > 12_000) return null
    const spans = sentenceRanges(this.text, this.blocked)
    // At rest, finish the trailing fragment before rechecking earlier sentences with new context.
    if (idle) spans.sort((a, b) => {
      const seen = (span: Range) => this.checked.some(ticket => ticket.start === span.start && ticket.end === span.end)
      return Number(seen(a)) - Number(seen(b)) || Number(a.complete) - Number(b.complete) || a.start - b.start
    })
    for (const span of spans) {
      if (!span.complete && !idle || span.end - span.start > 1000) continue
      const checked = this.checked.filter(ticket => ticket.start === span.start && ticket.end === span.end)
      const after = redact(this.text, this.hidden, span.end, Math.min(this.text.length, span.end + 300))
      if (checked.length && (!idle || checked.some(ticket => ticket.idle) || checked.at(-1)!.after === after)) continue
      const text = this.text.slice(span.start, span.end)
      const masked = redact(this.text, this.hidden, span.start, span.end)
      if (!/[\p{Script=Han}A-Za-z]{2}/u.test(masked.replaceAll('[受保护内容]', '')) || masked.trim().length < 2) continue
      const ticket: CorrectionTicket = {
        ...span, text, idle, valid: true, after,
        input: { text: masked, context: `上文：${redact(this.text, this.hidden, Math.max(0, span.start - 300), span.start)}\n下文：${after}` },
      }
      this.checked.push(ticket)
      return ticket
    }
    return null
  }

  replacements(ticket: CorrectionTicket, proposals: ModelReplacement[]): { text: string; edits: Correction[] } | null {
    if (!ticket.valid || this.text.slice(ticket.start, ticket.end) !== ticket.text || !Array.isArray(proposals) || proposals.length > 8) return null
    const locations: Array<Range & ModelReplacement> = []
    for (const proposal of proposals) {
      if (typeof proposal.before !== 'string' || !proposal.before || typeof proposal.after !== 'string' || proposal.before === proposal.after
        || proposal.before.length > 120 || proposal.after.length > 120 || /[\p{Cc}\p{Cf}]/u.test(proposal.after)) continue
      const offset = ticket.text.indexOf(proposal.before)
      if (offset < 0 || ticket.text.indexOf(proposal.before, offset + 1) >= 0) continue
      const oldWords = proposal.before.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []
      const newWords = (proposal.after.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []).map(word => word.toLowerCase())
      if (oldWords.some(word => (known.has(word.toLowerCase()) || /^[A-Z]{2,12}$/.test(word)) && !newWords.includes(word.toLowerCase()))) continue
      // Do not permit new numeric/structured tokens through a mocked or future backend either.
      if ((proposal.before.match(/\d+(?:\.\d+)*/g) ?? []).join('|') !== (proposal.after.match(/\d+(?:\.\d+)*/g) ?? []).join('|')) continue
      if (/https?:\/\/|[_/@\\]|\b\w+[.-]\w+/.test(proposal.after) && !/https?:\/\/|[_/@\\]|\b\w+[.-]\w+/.test(proposal.before)) continue
      // A model may include unchanged context around a typo; only touch the actual difference.
      const oldChars = Array.from(proposal.before), newChars = Array.from(proposal.after)
      let begin = 0, end = oldChars.length, nextEnd = newChars.length
      while (begin < end && begin < nextEnd && oldChars[begin] === newChars[begin]) begin++
      while (end > begin && nextEnd > begin && oldChars[end - 1] === newChars[nextEnd - 1]) { end--; nextEnd-- }
      const prefix = oldChars.slice(0, begin).join('').length
      const before = oldChars.slice(begin, end).join(''), after = newChars.slice(begin, nextEnd).join('')
      const range = { start: ticket.start + offset + prefix, end: ticket.start + offset + prefix + before.length }
      if (this.blocked.some(block => overlaps(block, range)) || locations.some(other => overlaps(other, range))) continue
      locations.push({ ...range, before, after })
    }
    if (!locations.length) return null
    locations.sort((a, b) => a.start - b.start)
    let output = '', cursor = 0
    const edits: Correction[] = []
    for (const location of locations) {
      output += this.text.slice(cursor, location.start)
      edits.push({ start: output.length, end: output.length + location.after.length, before: location.before, after: location.after })
      output += location.after; cursor = location.end
    }
    return { text: output + this.text.slice(cursor), edits }
  }

  applied(ticket: CorrectionTicket, nextText: string, blocked: Range[]) {
    const start = ticket.start, end = ticket.end + nextText.length - this.text.length
    this.update(nextText, blocked)
    // Programmatic corrections are checked, not new user input; no correction loop.
    this.checked.push({ ...ticket, start, end, text: nextText.slice(start, end), idle: true, valid: true })
  }
}
