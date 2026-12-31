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
  courseNumber?: number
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
// Older entries store the generated title separately from the user-editable thread name.
export function matchesCourse(entry: Entry, courseNumber?: number) {
  if (courseNumber === undefined) return true
  return (entry.courseNumber ?? Number(entry.title.match(/^\[Day (\d+)\]/)?.[1])) === courseNumber
}
export function matchingEntry(entries: Entry[], task: Routine, day = localDay(), courseNumber?: number) {
  if (task.policy === 'fresh') return
  return entries.find(
    (e) =>
      !e.failed &&
      e.root === task.root &&
      e.member === task.member &&
      e.routine === task.id &&
      matchesCourse(e, courseNumber) &&
      (task.policy === 'reuse' || e.day === day),
  )
}
