import { invoke } from '@tauri-apps/api/core'
import { expect, it, vi } from 'vitest'
import { runtime } from './bridge'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('routes Claude catalogs and file searches through the Claude Provider IPC', async () => {
  vi.mocked(invoke).mockResolvedValue({ data: [{ name: 'plugin:review', description: 'Review', argumentHint: '' }] })
  expect((await runtime.listClaudeSkills('/repo')).data[0].name).toBe('plugin:review')
  expect(invoke).toHaveBeenLastCalledWith('claude_runtime_request', { method: 'provider/skills', params: { cwd: '/repo' } })
  vi.mocked(invoke).mockResolvedValue({ files: [] })
  expect(await runtime.searchClaudeFiles('/repo', '文 件')).toEqual({ files: [] })
  expect(invoke).toHaveBeenLastCalledWith('claude_runtime_request', { method: 'provider/files', params: { cwd: '/repo', query: '文 件' } })
})
