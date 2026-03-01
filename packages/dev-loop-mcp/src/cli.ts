#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { loadConfig } from "./config.js"
import { createDevMcpServer } from "./server.js"

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]

  if (command === "init") {
    const { runInit } = await import("./init.js")
    await runInit(process.cwd())
    return
  }

  // Default: run MCP server
  let projectRoot: string | undefined
  const configIdx = args.indexOf("--config")
  if (configIdx !== -1 && args[configIdx + 1]) {
    const configPath = args[configIdx + 1]
    const { dirname } = await import("node:path")
    projectRoot = dirname(configPath)
  }

  const { config, projectRoot: root } = loadConfig(projectRoot)
  const { server } = await createDevMcpServer(config, root)

  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  console.error("Fatal:", err.message)
  process.exit(1)
})
