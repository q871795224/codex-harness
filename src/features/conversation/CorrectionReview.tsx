import type { Correction } from '../../core/input-correction/engine'

function visible(value: string) {
  return value.replaceAll(' ', '␣').replaceAll('\t', '⇥').replaceAll('\n', '↵')
}

export function CorrectionReview({ text, edits, disabled, undo }: {
  text: string
  edits: Correction[]
  disabled: boolean
  undo: (edit: Correction) => void
}) {
  return <ol className="correction-review" aria-label="纠正记录">
    {edits.map((edit, index) => {
      const { start, end, before, after } = edit
      // Only show nearby characters from this line. Undo uses the exact changed span.
      const left = Array.from(text.slice(Math.max(0, start - 8), start).split('\n').pop() ?? '').slice(-3).join('')
      const right = Array.from(text.slice(end, end + 8).split('\n')[0]).slice(0, 3).join('')
      return <li key={index}>
        <span className="correction-kind">{!after ? '删除' : !before ? '补入' : '替换'}</span>
        <span className="correction-diff">
          <span>{left}<del>{visible(before)}</del>{right}</span>
          <span aria-hidden="true">→</span>
          <span>{left}<ins>{visible(after)}</ins>{right}</span>
        </span>
        <button type="button" disabled={disabled} aria-label={'撤销第 ' + (index + 1) + ' 处纠正'}
          onMouseDown={event => event.preventDefault()} onClick={() => undo(edit)}>撤销</button>
      </li>
    })}
  </ol>
}
