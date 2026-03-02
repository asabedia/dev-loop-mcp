import { EventEmitter } from "node:events"
import { mkdirSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { ClaudeBridge } from "./claude-bridge.js"
import { PermissionModel } from "./permissions.js"
import { ApprovalGate } from "./approval.js"
import type {
  Workflow,
  WorkflowContext,
  SessionState,
  SessionStatus,
  PhaseOutput,
  EngineConfig,
  EngineEvents,
} from "./types.js"

const READONLY_ALLOWED = [
  "Read",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  "LS",
  "TodoRead",
  "TodoWrite",
  "NotebookRead",
  "Agent",
]

const FULL_ALLOWED = [
  ...READONLY_ALLOWED,
  "Write",
  "Edit",
  "Bash",
  "NotebookEdit",
]

export class WorkflowEngine extends EventEmitter {
  private config: EngineConfig
  private workflows = new Map<string, Workflow>()
  private sessions = new Map<string, SessionState>()
  private bridge: ClaudeBridge
  private permissions: PermissionModel
  private approvalGate: ApprovalGate
  private sessionDir: string

  constructor(config: EngineConfig) {
    super()
    this.config = config
    this.bridge = new ClaudeBridge({
      projectRoot: config.projectRoot,
      mcpServers: config.mcpServers,
    })
    this.permissions = new PermissionModel()
    this.approvalGate = new ApprovalGate()
    this.sessionDir = resolve(config.projectRoot, ".dev-loop", "sessions")
    mkdirSync(this.sessionDir, { recursive: true })
  }

  registerWorkflow(workflow: Workflow): void {
    this.workflows.set(workflow.name, workflow)
  }

  startSession(
    sessionId: string,
    workflowName: string,
    context: WorkflowContext,
  ): void {
    const workflow = this.workflows.get(workflowName)
    if (!workflow) throw new Error(`Unknown workflow: ${workflowName}`)

    const phases = workflow.getPhases()
    if (phases.length === 0)
      throw new Error(`Workflow ${workflowName} has no phases`)

    const session: SessionState = {
      id: sessionId,
      workflow: workflowName,
      phase: phases[0].name,
      status: "running",
      phaseOutputs: {},
      startedAt: new Date(),
      abortController: new AbortController(),
    }
    this.sessions.set(sessionId, session)

    // Run async — errors emit session_error
    this.runSessionLoop(session, workflow, context).catch((err) => {
      this.updateStatus(sessionId, "error")
      this.emitTyped(
        "session_error",
        sessionId,
        err instanceof Error ? err : new Error(String(err)),
      )
    })
  }

  resolveApproval(sessionId: string, message: string): void {
    this.approvalGate.resolve(`approval:${sessionId}`, message)
  }

  resolvePermission(
    sessionId: string,
    toolName: string,
    approved: boolean,
  ): void {
    this.approvalGate.resolve(
      `permission:${sessionId}:${toolName}`,
      approved ? "approved" : "rejected",
    )
  }

  cancelSession(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.abortController.abort()
    this.approvalGate.cancel(`approval:${sessionId}`)
    this.updateStatus(sessionId, "cancelled")
    this.cleanupSession(sessionId)
  }

  getSession(sessionId: string): SessionState | undefined {
    return this.sessions.get(sessionId)
  }

  listSessions(): SessionState[] {
    return Array.from(this.sessions.values())
  }

  // --- Typed event helpers ---

  private emitTyped<K extends keyof EngineEvents>(
    event: K,
    ...args: Parameters<EngineEvents[K]>
  ): boolean {
    return super.emit(event, ...args)
  }

  onEvent<K extends keyof EngineEvents>(
    event: K,
    listener: EngineEvents[K],
  ): this {
    return super.on(event, listener as (...args: unknown[]) => void)
  }

  // --- Session loop ---

  private async runSessionLoop(
    session: SessionState,
    workflow: Workflow,
    context: WorkflowContext,
  ): Promise<void> {
    const phases = workflow.getPhases()
    let currentPhaseIndex = 0
    let lastPhaseOutput: PhaseOutput | undefined

    while (currentPhaseIndex < phases.length) {
      const phaseConfig = phases[currentPhaseIndex]
      session.phase = phaseConfig.name
      this.updateStatus(session.id, "running")
      this.emitTyped("phase_started", session.id, phaseConfig.name)

      let prompt = workflow.buildPrompt(phaseConfig.name, context)
      let revisionCount = 0
      const maxRevisions = phaseConfig.maxRevisions ?? 5
      let phaseOutput: PhaseOutput | undefined
      let approved = !phaseConfig.requiresApproval

      // Revision loop: run phase, optionally wait for approval, re-run on feedback
      while (true) {
        const sessionOutputDir = resolve(this.sessionDir, session.id)
        mkdirSync(sessionOutputDir, { recursive: true })

        const allowedTools =
          phaseConfig.mode === "readonly" ? READONLY_ALLOWED : FULL_ALLOWED

        phaseOutput = await this.bridge.runQuery({
          prompt,
          abortController: session.abortController,
          allowedTools,
          sessionDir: sessionOutputDir,
          onPermissionRequest: async (toolName, input) => {
            return this.handlePermission(session.id, toolName, input, phaseConfig.mode)
          },
          onThinking: (text) => {
            this.emitTyped("thinking", session.id, text)
          },
        })

        session.phaseOutputs[phaseConfig.name] = phaseOutput
        context.previousOutputs[phaseConfig.name] = phaseOutput
        this.emitTyped(
          "phase_complete",
          session.id,
          phaseConfig.name,
          phaseOutput,
        )

        if (!phaseConfig.requiresApproval) {
          approved = true
          break
        }

        // Wait for approval
        this.updateStatus(session.id, "awaiting_approval")
        this.emitTyped(
          "needs_approval",
          session.id,
          phaseConfig.name,
          phaseOutput,
        )

        try {
          const key = `approval:${session.id}`
          const timeout = phaseConfig.timeout ?? 900_000
          const approvalResult = await this.approvalGate.wait(key, timeout)

          if (approvalResult.approved) {
            approved = true
            if (approvalResult.extraInstructions) {
              context.metadata.extraInstructions =
                approvalResult.extraInstructions
            }
            break
          }

          // Not approved and no feedback = rejection
          if (!approvalResult.feedback) {
            this.updateStatus(session.id, "cancelled")
            this.cleanupSession(session.id)
            return
          }

          // Revision
          revisionCount++
          if (revisionCount >= maxRevisions) {
            this.emitTyped(
              "session_error",
              session.id,
              new Error(`Max revisions (${maxRevisions}) exceeded`),
            )
            this.updateStatus(session.id, "error")
            this.cleanupSession(session.id)
            return
          }

          prompt = workflow.buildPrompt(
            phaseConfig.name,
            context,
            approvalResult.feedback,
          )
        } catch (err) {
          this.emitTyped(
            "session_error",
            session.id,
            err instanceof Error ? err : new Error(String(err)),
          )
          this.updateStatus(session.id, "error")
          this.cleanupSession(session.id)
          return
        }
      }

      lastPhaseOutput = phaseOutput
      if (!approved || !phaseOutput) break

      // Determine next phase
      const phaseResult = workflow.handlePhaseComplete(
        phaseConfig.name,
        phaseOutput,
        context,
      )
      if (phaseResult.next === null) break

      const nextIndex = phases.findIndex((p) => p.name === phaseResult.next)
      if (nextIndex === -1) {
        this.emitTyped(
          "session_error",
          session.id,
          new Error(`Unknown next phase: ${phaseResult.next}`),
        )
        this.updateStatus(session.id, "error")
        this.cleanupSession(session.id)
        return
      }
      currentPhaseIndex = nextIndex
    }

    const finalOutput = lastPhaseOutput ?? {
      text: "No output",
      cost: { inputTokens: 0, outputTokens: 0 },
    }
    this.updateStatus(session.id, "complete")
    this.emitTyped("session_complete", session.id, finalOutput)
    this.cleanupSession(session.id)
  }

  // --- Permission handling ---

  private async handlePermission(
    sessionId: string,
    toolName: string,
    input: unknown,
    mode: "readonly" | "full",
  ): Promise<
    | { behavior: "allow"; updatedInput?: unknown }
    | { behavior: "deny"; message: string }
  > {
    const decision = this.permissions.evaluate(toolName, mode)

    if (decision === "allow") return { behavior: "allow" }
    if (decision === "deny")
      return {
        behavior: "deny",
        message: `Tool ${toolName} not allowed in ${mode} mode`,
      }

    // "ask" — emit event and wait for external resolution
    this.emitTyped("needs_permission", sessionId, toolName, input)
    this.updateStatus(sessionId, "awaiting_permission")

    try {
      const key = `permission:${sessionId}:${toolName}`
      const result = await this.approvalGate.wait(key, 300_000)
      return result.approved
        ? { behavior: "allow" }
        : { behavior: "deny", message: "User denied tool usage" }
    } catch {
      return { behavior: "deny", message: "Permission request timed out" }
    }
  }

  // --- Helpers ---

  private updateStatus(sessionId: string, status: SessionStatus): void {
    const session = this.sessions.get(sessionId)
    if (session) session.status = status
  }

  private cleanupSession(sessionId: string): void {
    try {
      rmSync(resolve(this.sessionDir, sessionId), {
        recursive: true,
        force: true,
      })
    } catch {
      /* ignore */
    }
  }
}
