export type AgentActivity = {
  id: string
  description: string
  type: string
  model: string
  prompt: string
  status: string
  startedAt: number
  lastAt: number
  endedAt: number | null
  steps: string[]
  toolCount: number
  summary: string | null
  summarizedTools: number
  summarizedAt: number
  isListed: boolean
  workflowRun: string | null
  // Haiku's guess, 0 to 100, of how much of the task is done.
  estimate: number | null
  // Task id to status, from the agent's TaskCreate/TaskUpdate/TodoWrite calls.
  tasks: Record<string, string>
}

// A background shell command (Bash run_in_background or ctrl+b) or a Monitor.
export type BackgroundTask = {
  id: string
  kind: 'shell' | 'monitor'
  // The call's description, else its command.
  label: string
  command: string
  // The subagent whose call started it; null for the main conversation.
  agentId: string | null
  // A shell's output file; null for a monitor, whose lines arrive as events.
  outputPath: string | null
  startedAt: number
  // A monitor's time limit, 0 for none. Absent on a shell.
  timeoutMs?: number
  endedAt: number | null
  status: string
  // Bytes of the output file read so far.
  seenBytes: number
  // The latest output lines or monitor events, oldest first.
  tail: string[]
  events: number
  summary: string | null
  estimate: number | null
  summarizedAt: number
  // seenBytes + events when the summary was made: no new output, no new call.
  summarizedMark: number
}

declare module 'claude-code' {
  interface PluginState {
    'agent-watch': {
      agents: Shaped<Record<string, AgentActivity>>
      tasks: Shaped<Record<string, BackgroundTask>>
    }
  }
}
