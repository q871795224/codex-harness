import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type { Code, State, Tokenizer } from 'micromark-util-types'
import type { Plugin } from 'unified'
import type {} from 'remark-parse'

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    latexMath: 'latexMath'
    latexMathData: 'latexMathData'
    latexMathLineEnding: 'latexMathLineEnding'
  }
}

// Parse LaTeX delimiters before CommonMark consumes their backslashes. Using a
// text construct keeps code, link destinations and escaped backslashes literal.
const tokenize: Tokenizer = function (effects, ok, nok) {
  let closing: number
  return start

  function start(code: Code): State | undefined {
    effects.enter('latexMath')
    consume(code)
    return opening
  }

  function body(code: Code): State | undefined {
    if (code === null) return nok(code)
    // micromark needs a separate token for each CR, LF or CRLF chunk boundary.
    if (code === -5 || code === -4 || code === -3) {
      effects.enter('latexMathLineEnding')
      effects.consume(code)
      effects.exit('latexMathLineEnding')
      return body
    }
    consume(code)
    return code === 92 ? afterBackslash : body
  }

  function afterBackslash(code: Code): State | undefined {
    if (code === null) return nok(code)
    if (code === -5 || code === -4 || code === -3) return body(code)
    consume(code)
    if (code !== closing) return body
    effects.exit('latexMath')
    return ok
  }

  function opening(code: Code): State | undefined {
    if (code !== 40 && code !== 91) return nok(code)
    closing = code === 40 ? 41 : 93
    consume(code)
    return body
  }

  function consume(code: Code) {
    effects.enter('latexMathData')
    effects.consume(code)
    effects.exit('latexMathData')
  }
}

const fromMarkdown: FromMarkdownExtension = {
  enter: {
    latexMath(token) {
      const source = this.sliceSerialize(token)
      const value = source.slice(2, -2).trim()
      this.enter({
        type: 'inlineMath',
        value,
        data: {
          hName: 'code',
          hProperties: { className: ['language-math', source[1] === '[' ? 'math-display' : 'math-inline'] },
          hChildren: [{ type: 'text', value }],
        },
      }, token)
    },
  },
  exit: {
    latexMath(token) { this.exit(token) },
  },
}

export const remarkLatexMath: Plugin = function () {
  const data = this.data()
  const syntax = data.micromarkExtensions ??= []
  const handlers = data.fromMarkdownExtensions ??= []
  // Reject currency pairs before remark-math commits the span, so Markdown
  // can still parse emphasis and subsequent formulas inside the rejected match.
  for (const extension of syntax) {
    const math = extension.text?.[36]
    if (!math || Array.isArray(math) || math.name !== 'mathText') continue
    const original = math.tokenize
    math.tokenize = function (effects, ok, nok) {
      return original.call(this, effects, (next) => {
        const span = this.sliceSerialize(this.events[this.events.length - 1][1])
        const nextIsDigit = next !== null && next >= 48 && next <= 57
        const amountBeforeProse = /^\$[\d,.]+(?:\*\*|[，。；、]|\s+\p{L}{2})/u.test(span)
        if (/^\$\d/.test(span) && (nextIsDigit || amountBeforeProse)) return nok(next)
        return ok(next)
      }, nok)
    }
  }
  syntax.push({ text: { 92: { tokenize } } })
  handlers.push(fromMarkdown)
}
