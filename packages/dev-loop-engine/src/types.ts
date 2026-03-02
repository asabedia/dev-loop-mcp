export interface Workflow {
  name: string
  description: string
  getPhases(): PhaseConfig[]
  buildPrompt(phase: string, context: WorkflowContext, feedback?: string): string
  handlePhaseComplete(
    phase: string,
    output: PhaseOutput,
    context: WorkflowContext,
  ): PhaseResult
}

export interface PhaseConfig {
  name: string
  mode: "readonly" | "full"
  requiresApproval: boolean
  maxRevisions?: number // default 5
  timeout?: number // approval timeout ms, default 15min (900000)
}

export interface PhaseResult {
  next: string | null // next phase name, null = done
  autoAdvance?: boolean // skip approval for this transition
  output?: unknown // passed to next phase as context
}

export interface PhaseOutput {
  text: string
  structured?: unknown
  cost?: { inputTokens: number; outputTokens: number }
}

export interface WorkflowContext {
  sessionId: string
  task: string
  projectRoot: string
  previousOutputs: Record<string, PhaseOutput>
  metadata: Record<string, unknown>
}

export type SessionStatus =
  | "running"
  | "awaiting_approval"
  | "awaiting_permission"
  | "complete"
  | "error"
  | "cancelled"

export interface SessionState {
  id: string
  workflow: string
  phase: string
  status: SessionStatus
  phaseOutputs: Record<string, PhaseOutput>
  startedAt: Date
  abortController: AbortController
}

export interface McpServerConfig {
  command: string
  args: string[]
  env?: Record<string, string>
}

export interface EngineConfig {
  projectRoot: string
  mcpServers: Record<string, McpServerConfig>
}

export interface EngineEvents {
  needs_approval: (
    sessionId: string,
    phase: string,
    output: PhaseOutput,
  ) => void
  needs_permission: (
    sessionId: string,
    toolName: string,
    input: unknown,
  ) => void
  phase_started: (sessionId: string, phase: string) => void
  phase_complete: (
    sessionId: string,
    phase: string,
    output: PhaseOutput,
  ) => void
  session_complete: (sessionId: string, result: PhaseOutput) => void
  session_error: (sessionId: string, error: Error) => void
  thinking: (sessionId: string, text: string) => void
}
