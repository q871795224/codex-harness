import { runtime } from './bridge'

export const STUDY_KEY = 'workbench.study'

export async function loadStudySettings(): Promise<{ root: string } | null> {
  const raw = await runtime.getAppState(STUDY_KEY)
  if (!raw) return null
  const { root } = JSON.parse(raw)
  if (typeof root !== 'string') throw new Error('学习工作区配置无效')
  return { root }
}
