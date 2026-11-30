import { textInput, type UserInput } from '../domain/codex'
import type { ProjectDocService } from '../project-docs/types'

export function projectBindingNotice(name: string): string {
  return `当前会话已加入项目「${name.replace(/\s+/g, ' ').trim()}」。继续前请调用 harness_project_read 读取最新项目文档。`
}

/** Send only a read notice; providers obtain project identity from their tool runtime. */
export async function prepareProjectInput(docs: ProjectDocService, threadId: string, input: UserInput[]) {
  const binding = await docs.threadBinding(threadId)
  if (!binding || binding.phase !== 'pending') return { input, projectId: null }
  const project = await docs.get(binding.projectId)
  const notice = projectBindingNotice(project.name)
  const present = input.some(item => item.type === 'text' && item.text.includes(notice))
  return { input: present ? input : [textInput(notice), ...input], projectId: binding.projectId }
}
