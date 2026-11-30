import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('reads persisted rolling workspace counts through the native command', async () => {
  const counts = [{ root: '/repo', turns: 8 }]
  vi.mocked(invoke).mockResolvedValue(counts)
  expect(await runtime.workspaceUsage()).toEqual(counts)
  expect(invoke).toHaveBeenCalledWith('workspace_usage')
})
