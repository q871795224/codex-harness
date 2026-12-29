import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { runtime } from './bridge'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('passes only issue keys for native Jira lookup', async () => {
  vi.mocked(invoke).mockResolvedValue({ 'SPPE-1': 'Example' })
  expect(await runtime.jiraSummaries(['SPPE-1'])).toEqual({ 'SPPE-1': 'Example' })
  expect(invoke).toHaveBeenCalledWith('jira_summaries', { keys: ['SPPE-1'] })
})
