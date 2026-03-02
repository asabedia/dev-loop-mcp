import type { McpServerConfig, PhaseOutput } from "./types.js"
import type { ToolDecision } from "./permissions.js"

export interface BridgeConfig {
  projectRoot: string
  mcpServers: Record<string, McpServerConfig>
}

export interface QueryOptions {
  prompt: string
  abortController: AbortController
  allowedTools?: string[]
  onPermissionRequest: (
    toolName: string,
    input: unknown,
  ) => Promise<ToolDecision>
  onThinking?: (text: string) => void
  sessionDir?: string // for structured output reading
}

const DEFAULT_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Write",
  "Edit",
  "Bash",
  "WebSearch",
  "WebFetch",
  "LS",
  "TodoRead",
  "TodoWrite",
  "NotebookEdit",
  "NotebookRead",
  "Agent",
]

export class ClaudeBridge {
  private config: BridgeConfig

  constructor(config: BridgeConfig) {
    this.config = config
  }

  async runQuery(options: QueryOptions): Promise<PhaseOutput> {
    // Dynamic import — SDK may not be installed in all environments
    const { query } = await import("@anthropic-ai/claude-agent-sdk")

    let resultText = ""
    const assistantTexts: string[] = []
    let totalCostUsd = 0

    const allowedTools = options.allowedTools ?? DEFAULT_TOOLS

    const q = query({
      prompt: options.prompt,
      options: {
        cwd: this.config.projectRoot,
        allowedTools,
        abortController: options.abortController,
        mcpServers: this.config.mcpServers as Record<
          string,
          { command: string; args: string[]; env?: Record<string, string> }
        >,
        canUseTool: async (toolName, input) => {
          const decision = await options.onPermissionRequest(toolName, input)
          if (decision.behavior === "allow") {
            return {
              behavior: "allow" as const,
              updatedInput: (decision.updatedInput ?? input) as Record<string, unknown>,
            }
          }
          return { behavior: "deny" as const, message: decision.message }
        },
      },
    })

    for await (const message of q) {
      if (message.type === "assistant") {
        const content = (message as Record<string, unknown>).message as
          | { content: unknown }
          | undefined
        const contentValue = content?.content
        if (Array.isArray(contentValue)) {
          for (const block of contentValue) {
            if (
              block &&
              typeof block === "object" &&
              "text" in block &&
              typeof block.text === "string" &&
              block.text
            ) {
              assistantTexts.push(block.text)
              if (options.onThinking && block.text.length > 100) {
                options.onThinking(block.text)
              }
            }
          }
        } else if (contentValue && typeof contentValue === "string") {
          assistantTexts.push(contentValue)
        }
      } else if (message.type === "result") {
        resultText = extractResultText(message)
        totalCostUsd =
          (message as Record<string, unknown>).total_cost_usd as number ?? 0
        break
      }
    }

    // The SDK result message is often a brief summary. The real content
    // (plans, analysis, etc.) lives in assistant text blocks. Prefer the
    // longest assistant text when it's substantially more detailed.
    const bestAssistant = assistantTexts
      .filter((t) => t.length > 50)
      .sort((a, b) => b.length - a.length)[0]

    let finalText = resultText
    if (
      bestAssistant &&
      (!resultText || bestAssistant.length > resultText.length * 2)
    ) {
      finalText = bestAssistant
    } else if (!resultText && assistantTexts.length > 0) {
      finalText = assistantTexts[assistantTexts.length - 1]
    }

    const output: PhaseOutput = {
      text: finalText,
      cost: {
        inputTokens: 0, // SDK reports cost in USD, not tokens
        outputTokens: 0,
      },
    }

    // Read structured output if session dir provided
    if (options.sessionDir) {
      output.structured = await this.readStructuredOutput(options.sessionDir)
    }

    return output
  }

  private async readStructuredOutput(
    dir: string,
  ): Promise<unknown | undefined> {
    try {
      const { readdirSync, readFileSync } = await import("node:fs")
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"))
      if (files.length === 0) return undefined
      const latest = files.sort().pop()!
      return JSON.parse(readFileSync(`${dir}/${latest}`, "utf-8"))
    } catch {
      return undefined
    }
  }
}

/**
 * Extract text from a result message (handles multiple SDK response shapes).
 */
function extractResultText(message: unknown): string {
  const msg = message as Record<string, unknown>
  const result = msg.result
  if (typeof result === "string") return result
  if (result && typeof result === "object") {
    const r = result as Record<string, unknown>
    if (typeof r.content === "string") return r.content
    if (Array.isArray(r.content)) {
      return r.content
        .filter(
          (b: unknown) =>
            b && typeof b === "object" && (b as Record<string, unknown>).type === "text",
        )
        .map((b: unknown) => (b as Record<string, unknown>).text as string)
        .join("\n")
    }
  }
  return typeof result === "object"
    ? JSON.stringify(result)
    : String(result || "")
}
