import type { Workspace } from './codex'

export interface WorkspaceUsage {
  root: string
  turns: number
}

/** Equal counts retain catalog order, including workspaces with no observed turns. */
export function sortWorkspacesByUsage(workspaces: Workspace[], usage: WorkspaceUsage[]): Workspace[] {
  const counts = new Map(usage.map((entry) => [entry.root, entry.turns]))
  return [...workspaces].sort((left, right) => (counts.get(right.root) ?? 0) - (counts.get(left.root) ?? 0))
}
