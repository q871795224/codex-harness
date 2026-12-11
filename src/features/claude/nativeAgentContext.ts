import { createContext } from 'react'
import type { ClaudeNativeAgent } from '../../core/claude/types'
export const NativeAgentContext = createContext<{ agents: ClaudeNativeAgent[]; open: (id: string) => void }>({ agents: [], open: () => {} })
