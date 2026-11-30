import { expect, it } from 'vitest'
import { sortWorkspacesByUsage } from './workspaceUsage'
import type { Workspace } from './codex'

const workspaces = ['/a/repo', '/b/repo', '/unused'].map((root) => ({ root, name: 'repo' } as Workspace))

it('ranks by rolling counts using full workspace paths, preserving ties and unused entries', () => {
  const ordered = sortWorkspacesByUsage(workspaces, [{ root: '/b/repo', turns: 9 }, { root: '/a/repo', turns: 2 }])
  expect(ordered.map((w) => w.root)).toEqual(['/b/repo', '/a/repo', '/unused'])
  expect(sortWorkspacesByUsage(workspaces, []).map((w) => w.root)).toEqual(['/a/repo', '/b/repo', '/unused'])
  expect(sortWorkspacesByUsage(workspaces, [{ root: '/a/repo', turns: 3 }, { root: '/b/repo', turns: 3 }])).toEqual(workspaces)
  expect(workspaces[0].root).toBe('/a/repo')
})

it('allows a different workspace to take first place when the window counts change', () => {
  expect(sortWorkspacesByUsage(workspaces, [{ root: '/a/repo', turns: 10 }, { root: '/b/repo', turns: 4 }])[0].root).toBe('/a/repo')
  expect(sortWorkspacesByUsage(workspaces, [{ root: '/a/repo', turns: 2 }, { root: '/b/repo', turns: 8 }])[0].root).toBe('/b/repo')
})
