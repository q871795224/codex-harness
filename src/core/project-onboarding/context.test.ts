import { expect, it, vi } from 'vitest'
import { prepareProjectInput } from './context'
import type { ProjectDocService } from '../project-docs/types'
it('keeps an unbound send unbound', async () => {
  const docs={threadBinding:vi.fn(async () => null),read:vi.fn()} as unknown as ProjectDocService
  expect((await prepareProjectInput(docs,'t',[])).projectId).toBeNull()
  expect(docs.read).not.toHaveBeenCalled()
})
it.each(['codex-thread', 'claude:thread'])('adds only a short read notice for both providers, even before the card renders, and does not duplicate it', async threadId => {
  const docs={threadBinding:vi.fn(async () => ({projectId:'opaque-project',phase:'pending'})),get:vi.fn(async () => ({name:'当前项目'})),read:vi.fn()} as unknown as ProjectDocService
  const original=[{type:'text' as const,text:'继续推进',text_elements:[]}]
  const prepared=await prepareProjectInput(docs,threadId,original)
  expect(prepared.input).toEqual([{type:'text',text:'当前会话已加入项目「当前项目」。继续前请调用 harness_project_read 读取最新项目文档。',text_elements:[]},...original])
  expect(prepared.projectId).toBe('opaque-project')
  expect(JSON.stringify(prepared.input)).not.toContain('opaque-project')
  expect(docs.read).not.toHaveBeenCalled()
  expect((await prepareProjectInput(docs,threadId,prepared.input)).input).toBe(prepared.input)
  vi.mocked(docs.threadBinding).mockResolvedValueOnce({projectId:'opaque-project',phase:'locked'})
  expect((await prepareProjectInput(docs,threadId,original)).input).toBe(original)
})
it('retains a native draft when the project name cannot be read', async () => {
  const docs={threadBinding:vi.fn(async () => ({projectId:'p',phase:'pending'})),get:vi.fn().mockRejectedValue(new Error('项目不可用')),read:vi.fn()} as unknown as ProjectDocService
  await expect(prepareProjectInput(docs,'t',[])).rejects.toThrow('项目不可用')
  expect(docs.read).not.toHaveBeenCalled()
})
