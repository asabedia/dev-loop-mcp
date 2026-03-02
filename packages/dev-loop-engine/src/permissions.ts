export type ToolDecision =
  | { behavior: "allow"; updatedInput?: unknown }
  | { behavior: "deny"; message: string }

const READONLY_TOOLS = new Set([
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
])

const FULL_TOOLS = new Set([
  ...READONLY_TOOLS,
  "Write",
  "Edit",
  "Bash",
  "NotebookEdit",
])

export class PermissionModel {
  private overrides: Map<string, "allow" | "deny"> = new Map()

  allowTool(toolName: string): void {
    this.overrides.set(toolName, "allow")
  }

  denyTool(toolName: string): void {
    this.overrides.set(toolName, "deny")
  }

  evaluate(
    toolName: string,
    mode: "readonly" | "full",
  ): "allow" | "deny" | "ask" {
    const override = this.overrides.get(toolName)
    if (override) return override

    // MCP tools always allowed
    if (toolName.startsWith("mcp__")) return "allow"

    const whitelist = mode === "readonly" ? READONLY_TOOLS : FULL_TOOLS
    if (whitelist.has(toolName)) return "allow"

    return "ask"
  }
}
