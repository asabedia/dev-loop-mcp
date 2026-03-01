import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import type { DevLoopConfig, ToolContext } from "./types.js"
import { ProcessManager } from "./process-manager.js"
import { DockerOrchestrator } from "./docker.js"
import { TailscaleHelper } from "./tailscale.js"
import { checkHealth, waitForHealthy } from "./health.js"
import { loadAdapter } from "./adapter.js"
import { exec as execCb } from "node:child_process"
import { promisify } from "node:util"

const execAsync = promisify(execCb)

export async function createDevMcpServer(config: DevLoopConfig, projectRoot: string) {
  const pm = new ProcessManager(projectRoot)
  const docker = config.docker ? new DockerOrchestrator(projectRoot, config.docker) : null
  const tailscale = config.tailscale?.enabled ? new TailscaleHelper() : null
  const adapter = await loadAdapter(projectRoot, config.adapter)

  // Resolve env
  const env: Record<string, string> = {}
  if (config.env) {
    for (const [k, v] of Object.entries(config.env)) {
      env[k] = v
    }
  }

  // Note: adapter env validation deferred to tool invocation time
  // so missing env vars don't block unrelated tools

  // Build tool context factory
  function buildToolContext(): ToolContext {
    const services: ToolContext["services"] = {}
    for (const [name, svc] of Object.entries(config.services)) {
      if (svc.port) {
        services[name] = {
          port: svc.port,
          url: `http://localhost:${svc.port}`,
          tailscaleUrl: tailscale?.url(svc.port) ?? null,
        }
      }
    }
    return {
      services,
      env: { ...process.env, ...env } as Record<string, string>,
      exec: async (cmd: string) => {
        const { stdout } = await execAsync(cmd, { cwd: projectRoot })
        return stdout
      },
    }
  }

  // Identify service types
  const nativeServices = Object.entries(config.services).filter(([_, s]) => s.type !== "docker")
  const dockerServices = Object.entries(config.services).filter(([_, s]) => s.type === "docker")
  const serviceNames = Object.keys(config.services)

  // Build tool definitions
  const tools: Array<{
    name: string
    description: string
    inputSchema: Record<string, unknown>
  }> = [
    {
      name: "start",
      description: `Start all services (${serviceNames.join(", ")}) or a specific one`,
      inputSchema: {
        type: "object",
        properties: {
          service: {
            type: "string",
            description: `Service to start: ${serviceNames.join(", ")}, or omit for all`,
          },
        },
      },
    },
    {
      name: "stop",
      description: "Stop all running services",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "restart",
      description: "Restart a specific service or all services",
      inputSchema: {
        type: "object",
        properties: {
          service: {
            type: "string",
            description: `Service to restart: ${serviceNames.join(", ")}, infra, or all`,
          },
        },
        required: ["service"],
      },
    },
    {
      name: "get_status",
      description: "Get health status of all services",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_urls",
      description: "Get connection URLs for all services (local + Tailscale if available)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_logs",
      description: "Get recent logs for a service",
      inputSchema: {
        type: "object",
        properties: {
          service: {
            type: "string",
            description: `Service name: ${serviceNames.join(", ")}`,
          },
          lines: { type: "number", description: "Number of lines (default 100)" },
        },
        required: ["service"],
      },
    },
  ]

  // Add adapter tools
  if (adapter?.tools) {
    for (const [name, tool] of Object.entries(adapter.tools)) {
      tools.push({
        name,
        description: tool.description,
        inputSchema: { type: "object", properties: {} },
      })
    }
  }

  // Create MCP server
  const server = new Server(
    { name: `${config.name}-dev`, version: "1.0.0" },
    { capabilities: { tools: {} } }
  )

  // Register tool list
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))

  // Helper functions
  const json = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  })
  const error = (msg: string) => ({
    content: [{ type: "text" as const, text: msg }],
    isError: true,
  })

  // Register tool handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params

    try {
      switch (name) {
        case "start": {
          const target = args?.service as string | undefined

          if (!target || target === "all") {
            // Start docker infra first
            if (docker) {
              await docker.up()
              for (const [, svc] of dockerServices) {
                if (svc.port) {
                  await waitForHealthy(svc.health?.port ?? svc.port, svc.health)
                }
              }
            }

            // Inject Tailscale IP into env if available
            const tailscaleEnv: Record<string, string> = {}
            if (tailscale) {
              const ip = await tailscale.getIp()
              if (ip) {
                tailscaleEnv.TAILSCALE_IP = ip
              }
            }

            // Start native services sequentially
            for (const [svcName, svc] of nativeServices) {
              await pm.start(svcName, svc, tailscaleEnv)
              if (svc.port) {
                const healthy = await waitForHealthy(svc.port, svc.health)
                if (!healthy) return error(`${svcName} failed to become healthy`)
              }
            }

            if (adapter?.hooks?.afterStart) {
              await adapter.hooks.afterStart(buildToolContext())
            }

            return json({ status: "started", services: serviceNames })
          }

          // Start single service
          const svcConfig = config.services[target]
          if (!svcConfig) return error(`Unknown service: ${target}`)

          if (svcConfig.type === "docker") {
            if (docker) await docker.up()
          } else {
            await pm.start(target, svcConfig)
            if (svcConfig.port) {
              await waitForHealthy(svcConfig.port, svcConfig.health)
            }
          }
          return json({ status: "started", service: target })
        }

        case "stop": {
          if (adapter?.hooks?.beforeStop) {
            await adapter.hooks.beforeStop(buildToolContext())
          }
          await pm.stopAll()
          if (docker) await docker.down()
          return json({ status: "stopped" })
        }

        case "restart": {
          const target = args?.service as string
          if (target === "infra") {
            if (docker) {
              await docker.down()
              await docker.up()
            }
          } else if (target === "all") {
            await pm.stopAll()
            if (docker) {
              await docker.down()
              await docker.up()
            }
            for (const [svcName, svc] of nativeServices) {
              await pm.start(svcName, svc)
            }
          } else {
            const svc = config.services[target]
            if (!svc) return error(`Unknown service: ${target}`)
            if (svc.type === "docker") {
              if (docker) {
                await docker.compose("restart", target)
              }
            } else {
              await pm.stop(target)
              await pm.start(target, svc)
            }
          }
          return json({ status: "restarted", service: target })
        }

        case "get_status": {
          const statuses: Record<string, string> = {}

          if (docker) {
            const containers = await docker.getStatus()
            for (const [svcName, svc] of dockerServices) {
              const container = containers.find(
                (c) => c.name.includes(svc.container ?? svcName)
              )
              statuses[svcName] = container?.state ?? "unknown"
            }
          }

          for (const [svcName, svc] of nativeServices) {
            if (!pm.isRunning(svcName)) {
              statuses[svcName] = "stopped"
            } else if (svc.port) {
              const healthy = await checkHealth(svc.port, svc.health)
              statuses[svcName] = healthy ? "healthy" : "unhealthy"
            } else {
              statuses[svcName] = "running"
            }
          }

          return json(statuses)
        }

        case "get_urls": {
          if (tailscale) {
            const urls = await tailscale.buildUrls(config.services)
            return json(urls)
          }
          const urls: Record<string, { local: string }> = {}
          for (const [svcName, svc] of Object.entries(config.services)) {
            if (svc.port) {
              urls[svcName] = { local: `http://localhost:${svc.port}` }
            }
          }
          return json(urls)
        }

        case "get_logs": {
          const service = args?.service as string
          const lines = (args?.lines as number) ?? 100
          const svc = config.services[service]
          if (!svc) return error(`Unknown service: ${service}`)

          let logs: string
          if (svc.type === "docker" && docker) {
            logs = await docker.getLogs(service, lines)
          } else {
            logs = pm.getLogs(service, lines)
          }
          return json({ service, logs })
        }

        default: {
          if (adapter?.tools?.[name]) {
            const tool = adapter.tools[name]
            // Validate requiredEnv at invocation time
            if (tool.requiredEnv) {
              const resolvedEnv = { ...process.env, ...env } as Record<string, string>
              for (const envVar of tool.requiredEnv) {
                if (!resolvedEnv[envVar]) {
                  return error(`Tool '${name}' requires env var '${envVar}' but it's not set. Add it to .env`)
                }
              }
            }
            const result = await tool.execute(buildToolContext())
            return json(result)
          }
          return error(`Unknown tool: ${name}`)
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      return error(`Error in ${name}: ${message}`)
    }
  })

  pm.setupSignalHandlers()

  return { server, processManager: pm, docker, tailscale }
}
