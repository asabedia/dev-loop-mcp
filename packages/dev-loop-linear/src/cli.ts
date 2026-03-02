#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { loadLinearConfig, validateConfig, getWebhookUrl } from "./config.js"
import { emitActivity } from "./linear-client.js"
import { createWebhookServer } from "./server.js"
import { createLinearMcpServer } from "./mcp-server.js"
import { getBuiltinWorkflows } from "./workflows/router.js"
import { WorkflowEngine, type McpServerConfig } from "@dev-loop/engine"
import { runOAuthSetup } from "./oauth-setup.js"
import { postVerificationLinks } from "./verification.js"
import { startFunnel, stopFunnel } from "./funnel.js"

const command = process.argv[2] ?? "start"

async function main(): Promise<void> {
  switch (command) {
    case "start":
      return commandStart()
    case "stop":
      return commandStop()
    case "oauth":
      return commandOauth()
    case "mcp":
      return commandMcp()
    default:
      console.error(`Unknown command: ${command}`)
      console.error("Usage: dev-loop-linear [start|stop|oauth|mcp]")
      process.exit(1)
  }
}

async function commandStart(): Promise<void> {
  const config = loadLinearConfig()
  const errors = validateConfig(config)
  if (errors.length > 0) {
    console.error("[dev-loop-linear] Config errors:")
    errors.forEach((e) => console.error(`  - ${e}`))
    process.exit(1)
  }

  // Build MCP server configs for Claude's use during execution
  const mcpServers: Record<string, McpServerConfig> = {
    dev: { command: "npx", args: ["@dev-loop/mcp"] },
    linear: { command: "npx", args: ["@dev-loop/linear", "mcp"] },
  }

  // Optionally detect database MCP from dev-loop config
  // (future: parse dev-loop.config.yaml for DB connection)

  const engine = new WorkflowEngine({
    projectRoot: config.projectDir,
    mcpServers,
  })

  // Register built-in workflows
  for (const workflow of getBuiltinWorkflows()) {
    engine.registerWorkflow(workflow)
  }

  // Wire engine events to Linear API
  engine.onEvent("needs_approval", (sessionId, phase, output) => {
    emitActivity(config.accessToken, sessionId, "elicitation", output.text).catch(
      (err) => console.error("[dev-loop-linear] Failed to emit approval elicitation:", err),
    )
  })

  engine.onEvent("thinking", (sessionId, text) => {
    if (text.length > 500) {
      emitActivity(config.accessToken, sessionId, "thought", text).catch(
        (err) => console.error("[dev-loop-linear] Failed to emit thinking:", err),
      )
    }
  })

  engine.onEvent("session_complete", (sessionId, result) => {
    emitActivity(config.accessToken, sessionId, "response", result.text).catch(
      (err) => console.error("[dev-loop-linear] Failed to emit completion:", err),
    )

    // Post verification links — get issueId from session metadata
    const session = engine.getSession(sessionId)
    const issueId = (session as any)?.metadata?.issueId as string | undefined
    if (issueId) {
      postVerificationLinks(config.accessToken, sessionId, issueId, config.projectDir).catch(
        (err) => console.error("[dev-loop-linear] Failed to post verification:", err),
      )
    }
  })

  engine.onEvent("session_error", (sessionId, error) => {
    emitActivity(config.accessToken, sessionId, "error", error.message).catch(
      (err) => console.error("[dev-loop-linear] Failed to emit error:", err),
    )
  })

  engine.onEvent("phase_started", (sessionId, phase) => {
    emitActivity(config.accessToken, sessionId, "thought", `Starting ${phase}...`).catch(
      (err) => console.error("[dev-loop-linear] Failed to emit phase start:", err),
    )
  })

  // Start Tailscale Funnel
  const funnelUrl = await startFunnel(config.port)
  if (funnelUrl) {
    console.log(`[dev-loop-linear] Tailscale Funnel: ${funnelUrl}`)
  } else {
    console.log("[dev-loop-linear] Tailscale Funnel not available, using local webhook")
  }

  // Start webhook server
  const server = createWebhookServer(config, engine)
  server.start()

  console.log(`[dev-loop-linear] Webhook URL: ${getWebhookUrl(config)}`)

  // Graceful shutdown
  const shutdown = async () => {
    console.log("\n[dev-loop-linear] Shutting down...")
    await stopFunnel(config.port)
    process.exit(0)
  }

  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

async function commandStop(): Promise<void> {
  const config = loadLinearConfig()
  await stopFunnel(config.port)
  console.log("[dev-loop-linear] Stopped")
}

async function commandOauth(): Promise<void> {
  const browserMode = process.argv.includes("--browser")
  await runOAuthSetup(browserMode)
}

async function commandMcp(): Promise<void> {
  const config = loadLinearConfig()
  const server = createLinearMcpServer(config)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  console.error("[dev-loop-linear] Fatal:", err)
  process.exit(1)
})
