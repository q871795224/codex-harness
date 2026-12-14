import type { RelayDispatchPromptSettings } from '../../core/runtime/bridge'
import type { DispatchEdge } from './RelayDispatchInspector'

export function RelayCallbackInspector({ childProvider, parentInput, preview }: {
  childProvider: DispatchEdge
  parentInput: string
  preview?: RelayDispatchPromptSettings['callbackPreview']
}) {
  return <>
    <p>{childProvider === 'superbot'
      ? 'SuperBot 结束后由 Decision 2B 判断结果是否可汇报。受阻时暂停回调，等待用户处理。'
      : '本机 Codex 的派发轮次结束后，Harness 收集它的回复和轮次状态。'}</p>
    <p>同一父轮次派出的任务都就绪后，Harness 合成一条消息，等父会话空闲时启动新一轮。</p>
    {preview && <>
      <section className="relay-callback-preview" aria-label="回调消息预览">
        <div className="relay-prompt-field">
          <strong>父会话收到的消息</strong>
          <code>{parentInput}</code>
        </div>
        <pre>{preview.single}</pre>
      </section>
      <details className="relay-prompt-tools">
        <summary>同一轮派出多个子会话</summary>
        <pre>{preview.batch}</pre>
      </details>
      <p>每个子会话的回复最多取前 {preview.replyLimitChars.toLocaleString('zh-CN')} 个字符，超出时附截断提示。</p>
    </>}
  </>
}
