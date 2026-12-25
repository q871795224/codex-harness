export const policies = { daily: '每天新建', reuse: '始终复用', fresh: '每次新建' }
export type Assessment = '待加强' | '提示后答对' | '独立答对'
export interface ReviewSlot {
  name: string
  result?: { grade: Assessment; day: string }
}
export interface Routine {
  id: string
  root: string
  member: string
  name: string
  prompt: string
  policy: keyof typeof policies
}
export interface Entry {
  id: string
  root: string
  member: string
  title: string
  day: string
  routine?: string
  quiz?: ReviewSlot[]
  failed?: boolean
}
export interface Library {
  tasks: Routine[]
  entries: Entry[]
  learning: string[]
}
export const emptyLibrary = (): Library => ({ tasks: [], entries: [], learning: [] })
export function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}
export function matchingEntry(entries: Entry[], task: Routine, day = localDay()) {
  if (task.policy === 'fresh') return
  return entries.find(
    (e) =>
      !e.failed &&
      e.root === task.root &&
      e.member === task.member &&
      e.routine === task.id &&
      (task.policy === 'reuse' || e.day === day),
  )
}
