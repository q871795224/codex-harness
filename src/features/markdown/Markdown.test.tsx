// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  jiraSummaries: vi.fn(),
  openExternalUrl: vi.fn(),
  openSessionLink: vi.fn().mockResolvedValue(undefined),
  openWorkspacePath: vi.fn(),
  recordClientDiagnostic: vi.fn(),
}))

vi.mock('../../core/runtime/bridge', () => ({
  runtime,
  diagnosticErrorCode: () => 'request_failed',
}))

vi.mock('./MermaidBlock', () => ({
  MermaidBlock: ({ code }: { code: string }) => <div data-testid="mermaid-block">{code}</div>,
}))

import { JiraProvider } from './JiraLink'
import { Markdown, MarkdownLocalFilesContext } from './Markdown'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('renders markdown content', () => {
  render(<Markdown text={'# 标题\n\n正文 **加粗**'} />)
  expect(screen.getByRole('heading', { name: '标题' })).toBeTruthy()
  expect(screen.getByText('加粗').tagName).toBe('STRONG')
})

describe('math rendering', () => {
  it('keeps dollar amounts and their Markdown formatting as a reply streams in', () => {
    const daily = '平均每天 **$3.69**，按这个节奏一个月大概 '
    const { container, rerender } = render(<Markdown text={daily} />)
    expect(container.querySelector('strong')?.textContent).toBe('$3.69')
    rerender(<Markdown text={daily + '$111。'} />)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('$3.69')
    expect(container.textContent).toBe('平均每天 $3.69，按这个节奏一个月大概 $111。')
  })

  it('allows formulas starting with numbers alongside prices', () => {
    const { container } = render(<Markdown text="Cost $5 to $10 and then $2x + 1$ and $3.69$" />)
    expect(container.textContent).toContain('Cost $5 to $10 and then ')
    expect(Array.from(container.querySelectorAll('.katex annotation'), node => node.textContent))
      .toEqual(['2x + 1', '3.69'])
  })

  it('renders the reported Little’s Law block and inline symbols', () => {
    const { container } = render(<Markdown text={String.raw`## Little's Law

\[
L = \lambda W
\]

- \(L\)：系统中平均存在的请求数量。
- \(\lambda\)：平均请求到达速率。
- \(W\)：请求平均在系统中停留的时间。`} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(4)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(container.querySelector('.katex-display annotation')?.textContent).toBe(String.raw`L = \lambda W`)
    expect(container.querySelectorAll('li math')).toHaveLength(3)
    expect(container.querySelector('.katex-error')).toBeNull()
  })

  it.each([
    ['$x_1^2 + \\frac{1}{2}$', false],
    ['$$\nx_1^2 + \\frac{1}{2}\n$$', true],
    ['$$x_1^2 + \\frac{1}{2}$$', false],
    [String.raw`\[x_1^2 + \frac{1}{2}\]`, true],
    [String.raw`\(x_1^2 + \frac{1}{2}\)`, false],
    [String.raw`\[\begin{aligned}a &= b \\ c &= d\end{aligned}\]`, true],
    ['> \\[\n> L = \\lambda W\n> \\]', true],
    ['- \\[\n  L = \\lambda W\n  \\]', true],
    ['\\[\r\nL = \\lambda W\r\n\\]', true],
  ])('renders supported delimiters and TeX without Markdown interpreting the contents: %s', (text, display) => {
    const { container } = render(<Markdown text={text} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(1)
    expect(!!container.querySelector('.katex-display')).toBe(display)
    expect(container.querySelector('.katex-error')).toBeNull()
    expect(container.querySelector('em')).toBeNull()
  })

  it('preserves code, escaped delimiters, link destinations and ordinary brackets', () => {
    const { container } = render(<Markdown text={[
      '`' + String.raw`\(x\) $y$` + '`',
      '',
      '```text',
      String.raw`\[L = \lambda W\]`,
      '$x$',
      '```',
      '',
      String.raw`\\(literal\\) \\[literal\\] \$5 [plain] (text)`,
      '',
      String.raw`[docs](https://example.com/\(x\))`,
    ].join('\n')} />)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.querySelector('code')?.textContent).toBe(String.raw`\(x\) $y$`)
    expect(screen.getByRole('link', { name: /docs/ }).getAttribute('href')).toBe('https://example.com/(x)')
    expect(container.textContent).toContain(String.raw`\(literal\) \[literal\] $5 [plain] (text)`)
  })

  it('renders math in lists, blockquotes, tables and alongside CJK emphasis', () => {
    const { container } = render(<Markdown text={String.raw`- **公式：**\(a_1 + b_2\)

> \[L = \lambda W\]

| 符号 |
| --- |
| $\lambda$ |`} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(3)
    expect(container.querySelector('strong')?.textContent).toBe('公式：')
    expect(container.querySelector('.katex-error')).toBeNull()
  })

  it('updates an incomplete streamed formula when the closing delimiter arrives', () => {
    const { container, rerender } = render(<Markdown text={String.raw`公式：\(x_1`} />)
    expect(container.querySelector('.katex')).toBeNull()
    rerender(<Markdown text={String.raw`公式：\(x_1\)`} />)
    expect(container.querySelector('.katex annotation')?.textContent).toBe('x_1')
  })

  it('keeps invalid TeX readable and leaves the rest of the message intact', () => {
    const { container } = render(<Markdown text={String.raw`$\frac{$

后续 **正文**`} />)
    expect(container.querySelector('.katex-error')?.textContent).toBe(String.raw`\frac{`)
    expect(screen.getByText('正文').tagName).toBe('STRONG')
  })

  it('does not allow TeX to create trusted HTML or executable links', () => {
    const { container } = render(<Markdown text={String.raw`$\href{javascript:alert(1)}{click}$ $\htmlClass{injected}{x}$`} />)
    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('.injected')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
  })
})

describe('CJK emphasis boundaries', () => {
  it('renders the reported list labels without adding spaces to the message', () => {
    const { container } = render(<Markdown text={[
      '- **左下角：**只留了日期 `2026.12.23`。',
      '- **翻页区分：**第 2 页左右对调。',
      '- **数字位置：**每一行改成标签在左、数字靠右。',
      '- **序号：**标题上方加了 01、02、03。',
    ].join('\n')} />)
    expect(Array.from(container.querySelectorAll('li strong'), node => node.textContent))
      .toEqual(['左下角：', '翻页区分：', '数字位置：', '序号：'])
    expect(screen.getAllByRole('listitem')[0].textContent).toBe('左下角：只留了日期 2026.12.23。')
    expect(screen.getByText('2026.12.23').tagName).toBe('CODE')
  })

  it.each([
    ['中文**（重点）**继续', '（重点）', 'STRONG'],
    ['**注意。**下一句', '注意。', 'STRONG'],
    ['中文*（重点）*继续', '（重点）', 'EM'],
  ])('renders emphasis beside CJK punctuation: %s', (text, label, tag) => {
    render(<Markdown text={text} />)
    expect(screen.getByText(label).tagName).toBe(tag)
  })

  it('preserves links and inline code nested inside CJK bold text', () => {
    const { container } = render(<Markdown text={'**参见 [文档](https://example.com/docs) 与 `code`：**继续'} />)
    const bold = container.querySelector('strong')
    expect(bold?.textContent).toBe('参见 文档 与 code：')
    expect(bold?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs')
    expect(bold?.querySelector('code')?.textContent).toBe('code')
  })

  it('keeps escaped markers and code literal', () => {
    const literal = '**左下角：**只留了日期'
    const { container } = render(<Markdown text={[
      '\\*\\*左下角：\\*\\*只留了日期',
      '',
      '`' + literal + '`',
      '',
      '```text',
      literal,
      '```',
    ].join('\n')} />)
    expect(container.querySelector('strong')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe(literal)
    expect(Array.from(container.querySelectorAll('code'), node => node.textContent?.trim()))
      .toEqual([literal, literal])
  })

  it('keeps incomplete markers literal until the streamed closing pair arrives', () => {
    const { container, rerender } = render(<Markdown text="- **左下角：" />)
    expect(container.querySelector('strong')).toBeNull()
    expect(screen.getByRole('listitem').textContent).toBe('**左下角：')
    rerender(<Markdown text="- **左下角：**只留了日期" />)
    expect(container.querySelector('strong')?.textContent).toBe('左下角：')
    expect(screen.getByRole('listitem').textContent).toBe('左下角：只留了日期')
  })
})

describe('table column resizing', () => {
  const text = '| 日期 / 编号 | 新增内容 | 意义 |\n| --- | --- | --- |\n| 10/7 · Day 2 | 内容 | [公告](https://example.com) |'

  function mockColumnSizes() {
    screen.getAllByRole('columnheader').forEach((cell, index) => {
      vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue({ width: [140, 240, 400][index] } as DOMRect)
    })
  }

  it('preserves markdown semantics and adjusted widths as more rows stream in', () => {
    const { container, rerender } = render(<Markdown text={text} />)
    mockColumnSizes()
    expect(screen.getAllByRole('columnheader')).toHaveLength(3)
    expect(screen.getByRole('link', { name: /公告/ })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('separator', { name: '调整第 1 列宽度' }), { key: 'ArrowRight' })
    expect(screen.getByRole('table').style.width).toBe('796px')
    expect(container.querySelector('col')?.style.width).toBe('156px')
    rerender(<Markdown text={`${text}\n| 10/8 | 追加的长文本 | 意义 |`} />)
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(container.querySelector('col')?.style.width).toBe('156px')
    fireEvent.doubleClick(screen.getByRole('separator', { name: '调整第 1 列宽度' }))
    expect(container.querySelector('colgroup')).toBeNull()
    expect(screen.getByRole('table').style.width).toBe('')
  })

  it('clamps dragging at the minimum width and ends resizing on cancellation', () => {
    vi.stubGlobal('PointerEvent', MouseEvent)
    const { container } = render(<Markdown text={text} />)
    mockColumnSizes()
    const handle = screen.getByRole('separator', { name: '调整第 1 列宽度' })
    Object.assign(handle, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() })
    fireEvent.pointerDown(handle, { button: 0, clientX: 140 })
    fireEvent.pointerMove(handle, { clientX: 0 })
    expect(container.querySelector('col')?.style.width).toBe('112px')
    fireEvent.pointerCancel(handle)
    fireEvent.pointerMove(handle, { clientX: 300 })
    expect(container.querySelector('col')?.style.width).toBe('112px')
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(container.querySelector('colgroup')).toBeNull()
  })

  it('returns to automatic layout when the streamed table changes column count', () => {
    const { container, rerender } = render(<Markdown text={text} />)
    mockColumnSizes()
    fireEvent.keyDown(screen.getByRole('separator', { name: '调整第 1 列宽度' }), { key: 'ArrowRight' })
    rerender(<Markdown text={'| 日期 | 内容 |\n| --- | --- |\n| 10/8 | 新内容 |'} />)
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
    expect(container.querySelector('colgroup')).toBeNull()
    expect(screen.getByRole('table').style.width).toBe('')
  })

  it('keeps alignment and independent widths for multiple tables', () => {
    const { container } = render(<Markdown text={`${text}\n\n| 金额 |\n| ---: |\n| 100 |`} />)
    mockColumnSizes()
    const handles = screen.getAllByRole('separator', { name: '调整第 1 列宽度' })
    fireEvent.keyDown(handles[0], { key: 'ArrowRight' })
    const tables = screen.getAllByRole('table')
    expect(tables[0].style.width).toBe('796px')
    expect(tables[1].style.width).toBe('')
    expect(container.querySelectorAll('th')[3].style.textAlign).toBe('right')
  })
})

it('renders mermaid fenced blocks with the MermaidBlock component', () => {
  render(<Markdown text={'```mermaid\ngraph TD; A-->B\n```'} />)
  expect(screen.getByTestId('mermaid-block').textContent).toBe('graph TD; A-->B')
})

it('keeps regular code blocks as code blocks with a copy button', () => {
  render(<Markdown text={'```ts\nconst a = 1\n```'} />)
  expect(screen.queryByTestId('mermaid-block')).toBeNull()
  expect(screen.getByRole('button', { name: '复制代码' })).toBeTruthy()
  expect(screen.getByText('const a = 1')).toBeTruthy()
})

it('does not treat inline code as a mermaid block', () => {
  render(<Markdown text={'这是 `mermaid` 内联代码'} />)
  expect(screen.queryByTestId('mermaid-block')).toBeNull()
  expect(screen.getByText('mermaid').tagName).toBe('CODE')
})

it('opens external links through the runtime when cwd is provided', () => {
  runtime.openExternalUrl.mockResolvedValue(undefined)
  render(<Markdown text={'[docs](https://example.com/docs)'} cwd="/repo" />)
  fireEvent.click(screen.getByRole('link', { name: /docs/ }))
  expect(runtime.openExternalUrl).toHaveBeenCalledWith('https://example.com/docs')
})

it.each([undefined, '/repo'])('opens SeaTalk conversation links directly through the runtime (cwd: %s)', (cwd) => {
  const href = 'seatalk://conversation?v=1&owner_id=123&target_type=group&target_id=456&message_id=000000009d2c9290'
  runtime.openExternalUrl.mockResolvedValue(undefined)
  render(<Markdown text={`[查看群聊分支](${href})`} cwd={cwd} />)
  const link = screen.getByRole('link', { name: /查看群聊分支/ })
  expect(link.getAttribute('href')).toBe(href)
  expect(fireEvent.click(link)).toBe(false)
  expect(runtime.openExternalUrl).toHaveBeenCalledWith(href)
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
})

it.each(['javascript:alert%281%29', 'data:text/html,test', 'command:run', 'unknown://conversation'])('keeps unsupported Markdown schemes inert: %s', (href) => {
  render(<Markdown text={`[链接](${href})`} cwd="/repo" />)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  fireEvent.click(screen.getByText('链接'))
  expect(runtime.openExternalUrl).not.toHaveBeenCalled()
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
})

it('opens external links before and after workspace context becomes available', () => {
  runtime.openExternalUrl.mockResolvedValue(undefined)
  const text = '[#104](https://github.com/q871795224/codex-harness/pull/104)'
  const { rerender } = render(<Markdown text={text} />)
  expect(fireEvent.click(screen.getByRole('link', { name: /#104/ }))).toBe(false)
  expect(runtime.openExternalUrl).toHaveBeenCalledWith('https://github.com/q871795224/codex-harness/pull/104')
  rerender(<Markdown text={text} cwd="/repo" />)
  expect(fireEvent.click(screen.getByRole('link', { name: /#104/ }))).toBe(false)
  expect(runtime.openExternalUrl).toHaveBeenCalledTimes(2)
})

it('waits for workspace context before opening relative files', () => {
  runtime.openWorkspacePath.mockResolvedValue(undefined)
  const { rerender } = render(<Markdown text="[file](src/main.ts)" />)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  fireEvent.click(screen.getByText('file'))
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
  rerender(<Markdown text="[file](src/main.ts)" cwd="/repo" />)
  fireEvent.click(screen.getByRole('button', { name: 'file' }))
  expect(runtime.openWorkspacePath).toHaveBeenCalledWith('goland', '/repo', 'src/main.ts', undefined)
})

it.each([
  ['file:///repo/labs/close_test.go', '/repo/labs/close_test.go', undefined],
  ['file:///repo/prep/pprof.md', '/repo/prep/pprof.md', undefined],
  ['file:///repo/Notes%20%E5%A4%8D%E4%B9%A0.md#L9', '/repo/Notes 复习.md', 9],
  ['file:///repo/main.go:42:7', '/repo/main.go', 42],
])('opens file URI links through the native file handler: %s', (href, path, line) => {
  runtime.openWorkspacePath.mockResolvedValue(undefined)
  render(<Markdown text={`[查看文件](${href})`} cwd="/repo" />)
  fireEvent.click(screen.getByRole('button', { name: '查看文件' }))
  expect(runtime.openWorkspacePath).toHaveBeenCalledExactlyOnceWith('goland', '/repo', path, line)
  expect(runtime.openExternalUrl).not.toHaveBeenCalled()
})

it('waits for workspace context before opening a file URI', () => {
  runtime.openWorkspacePath.mockResolvedValue(undefined)
  const text = '[查看文件](file:///repo/prep/pprof.md)'
  const { rerender } = render(<Markdown text={text} />)
  expect(screen.queryByRole('button')).toBeNull()
  fireEvent.click(screen.getByText('查看文件'))
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
  rerender(<Markdown text={text} cwd="/repo" />)
  fireEvent.click(screen.getByRole('button', { name: '查看文件' }))
  expect(runtime.openWorkspacePath).toHaveBeenCalledWith('goland', '/repo', '/repo/prep/pprof.md', undefined)
})

it('keeps file URI links inert when local file access is disabled', () => {
  render(<MarkdownLocalFilesContext.Provider value={false}>
    <Markdown text="[查看文件](file:///repo/prep/pprof.md)" cwd="/repo" />
  </MarkdownLocalFilesContext.Provider>)
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.click(screen.getByText('查看文件'))
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
  expect(runtime.openExternalUrl).not.toHaveBeenCalled()
})

describe('CJK autolink repair', () => {
  it('keeps full-width parenthesis text out of an autolink wrapped in failed bold markers', () => {
    const { container } = render(
      <Markdown text={'PR：**https://github.com/q871795224/codex-harness/pull/76**（base `main`，MERGEABLE）'} />,
    )
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('https://github.com/q871795224/codex-harness/pull/76')
    expect(link.textContent).toBe('https://github.com/q871795224/codex-harness/pull/76')
    expect(link.parentElement?.tagName).toBe('STRONG')
    expect(container.textContent).toBe('PR：https://github.com/q871795224/codex-harness/pull/76（base main，MERGEABLE）')
  })

  it('splits trailing CJK annotation off bare autolinks', () => {
    const { container } = render(<Markdown text={'见 https://github.com/a/b（中文说明）谢谢'} />)
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('https://github.com/a/b')
    expect(container.textContent).toBe('见 https://github.com/a/b（中文说明）谢谢')
  })

  it('repairs www autolinks while keeping the synthesized protocol', () => {
    const { container } = render(<Markdown text={'见 www.example.com/a（b）即可'} />)
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('http://www.example.com/a')
    expect(container.textContent).toBe('见 www.example.com/a（b）即可')
  })

  it('restores strikethrough and underline-style bold wrappers around repaired autolinks', () => {
    const { container: strike } = render(<Markdown text={'看 ~~https://x.com/a~~（b）'} />)
    const strikeLink = strike.querySelector('del a')
    expect(strikeLink?.getAttribute('href')).toBe('https://x.com/a')
    expect(strike.textContent).toBe('看 https://x.com/a（b）')

    const { container: bold } = render(<Markdown text={'看 __https://x.com/a__（b）'} />)
    const boldLink = bold.querySelector('strong a')
    expect(boldLink?.getAttribute('href')).toBe('https://x.com/a')
    expect(bold.textContent).toBe('看 https://x.com/a（b）')
  })

  it('restores single-asterisk emphasis around repaired autolinks', () => {
    const { container } = render(<Markdown text={'看 *https://x.com/a*（b）'} />)
    const link = container.querySelector('em a')
    expect(link?.getAttribute('href')).toBe('https://x.com/a')
    expect(container.textContent).toBe('看 https://x.com/a（b）')
  })

  it('keeps unpaired markers literal while still cleaning the URL', () => {
    const { container } = render(<Markdown text={'看 **https://x.com/a（b）'} />)
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://x.com/a')
    expect(container.querySelector('strong')).toBeNull()
    expect(container.textContent).toBe('看 **https://x.com/a（b）')
  })

  it('splits full-width sentence punctuation off autolinks', () => {
    const { container } = render(<Markdown text={'链接是 https://x.com/a。下一句'} />)
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://x.com/a')
    expect(container.textContent).toBe('链接是 https://x.com/a。下一句')
  })

  it('leaves angle-bracket autolinks untouched', () => {
    render(<Markdown text={'见 <https://x.com/a（b）> 即可'} />)
    const href = screen.getByRole('link').getAttribute('href') ?? ''
    expect(decodeURI(href)).toBe('https://x.com/a（b）')
  })

  it('leaves explicit links with CJK destinations untouched', () => {
    render(<Markdown text={'见 [文字](https://x.com/a（b）) 即可'} />)
    const href = screen.getByRole('link', { name: '文字' }).getAttribute('href') ?? ''
    expect(decodeURI(href)).toBe('https://x.com/a（b）')
  })

  it('leaves legitimate CJK URL paths untouched', () => {
    render(<Markdown text={'见 https://zh.wikipedia.org/wiki/测试 即可'} />)
    const href = screen.getByRole('link').getAttribute('href') ?? ''
    expect(decodeURI(href)).toBe('https://zh.wikipedia.org/wiki/测试')
  })

  it('leaves underscores and tildes inside URL paths untouched', () => {
    render(<Markdown text={'见 https://x.com/a_b/c~d 即可'} />)
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://x.com/a_b/c~d')
  })
})

it('opens a session hyperlink in the current Harness instance', () => {
  render(<Markdown text="[旧会话](codex-harness://session?thread=old-session)" cwd="/repo" />)
  const link = screen.getByRole('link', { name: '旧会话' })
  expect(link.getAttribute('href')).toBe('codex-harness://session?thread=old-session')
  fireEvent.click(link)
  expect(runtime.openSessionLink).toHaveBeenCalledExactlyOnceWith('codex-harness://session?thread=old-session')
  expect(runtime.openExternalUrl).not.toHaveBeenCalled()
  expect(runtime.openWorkspacePath).not.toHaveBeenCalled()
})

it('does not make Harness execution links clickable', () => {
  render(<Markdown text="[执行](codex-harness://session?thread=old-session&execute=true)" />)
  expect(screen.queryByRole('link')).toBeNull()
})

describe('assistant Jira links', () => {
  it('batches unique keys and renders trailing references in separate rows without URLs', async () => {
    runtime.jiraSummaries.mockResolvedValueOnce({ 'SPPE-1': '第一项', 'SATOS-2': '第二项' })
    const { container } = render(<Markdown jira cwd="/repo" text={'**SPPE-1** 已关闭。\n\n[SPPE-1](https://jira.shopee.io/browse/SPPE-1) · https://jira.shopee.io/browse/SATOS-2'} />)
    await screen.findByText('（第二项）')
    expect(runtime.jiraSummaries).toHaveBeenCalledTimes(1)
    expect(runtime.jiraSummaries).toHaveBeenCalledWith(['SPPE-1', 'SATOS-2'])
    expect(screen.getAllByText(/第一项/)).toHaveLength(1)
    expect(container.querySelectorAll('.jira-row')).toHaveLength(2)
    expect(container.textContent).not.toContain('https')
    expect(container.textContent).not.toContain('·')
  })

  it('refreshes rendered titles when a turn finishes and when switching threads', async () => {
    runtime.jiraSummaries.mockResolvedValueOnce({ 'SPPE-15': '旧标题' })
      .mockResolvedValueOnce({ 'SPPE-15': '新标题' })
      .mockResolvedValueOnce({ 'SPPE-15': '最新标题' })
    const view = (thread: string, working: boolean) => <JiraProvider threadId={thread} working={working}>
      <Markdown jira text="SPPE-15" />
    </JiraProvider>
    const { rerender } = render(view('one', false))
    await screen.findByText('（旧标题）')
    rerender(view('one', true))
    rerender(view('one', false))
    await screen.findByText('（新标题）')
    expect(screen.queryByText('（旧标题）')).toBeNull()
    rerender(view('two', false))
    await screen.findByText('（最新标题）')
    expect(runtime.jiraSummaries).toHaveBeenCalledTimes(3)
  })

  it('resolves standalone inline code keys without rewriting commands', async () => {
    runtime.jiraSummaries.mockResolvedValueOnce({ 'SATOS-12': '测试任务' })
    render(<Markdown jira text={'跟进 `SATOS-12`，保留 `git show SPPE-10`'} />)
    await screen.findByText('（测试任务）')
    expect(runtime.jiraSummaries).toHaveBeenCalledWith(['SATOS-12'])
    expect(screen.getByText('git show SPPE-10').tagName).toBe('CODE')
  })

  it('keeps existing titles with different punctuation or omitted project tags', async () => {
    runtime.jiraSummaries.mockResolvedValueOnce({ 'SPPE-3': '[DNS] 修复 DNS，转发失败' })
    const { container } = render(<Markdown jira text="SPPE-3 修复 DNS 转发失败" />)
    await screen.findByRole('link')
    expect(container.querySelector('.jira-title')).toBeNull()
  })

  it('skips code blocks, named links, lookalike URLs and non-assistant Markdown', () => {
    render(<Markdown jira cwd="/repo" text={'~~~\nSPPE-4\n~~~\n[发布单](https://jira.shopee.io/browse/SPPE-5) [SPPE-6](https://jira.shopee.io.example/browse/SPPE-6)'} />)
    render(<Markdown text="SPPE-7" />)
    expect(screen.getByText('(https://jira.shopee.io.example/browse/SPPE-6)')).toBeTruthy()
    expect(document.querySelector('.jira-link')).toBeNull()
    expect(runtime.jiraSummaries).not.toHaveBeenCalled()
  })

  it('keeps plain keys and working Jira links on lookup failure', async () => {
    runtime.jiraSummaries.mockRejectedValueOnce(new Error('offline'))
    render(<Markdown jira text="SPPE-8 和 [QA-9](https://jira.shopee.io/browse/QA-9)" />)
    await vi.waitFor(() => expect(runtime.jiraSummaries).toHaveBeenCalledWith(['SPPE-8', 'QA-9']))
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://jira.shopee.io/browse/QA-9')
  })
})
