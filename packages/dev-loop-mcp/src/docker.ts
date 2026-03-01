import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { resolve } from "node:path"
import type { DockerConfig } from "./types.js"

const execFileAsync = promisify(execFile)

export interface ContainerStatus {
  name: string
  state: "up" | "down" | "healthy" | "unhealthy" | "unknown"
}

export class DockerOrchestrator {
  private composePath: string
  private prefix: string | undefined

  constructor(projectRoot: string, config?: DockerConfig) {
    this.composePath = resolve(projectRoot, config?.compose ?? "docker-compose.yml")
    this.prefix = config?.prefix
  }

  async compose(...args: string[]): Promise<string> {
    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["compose", "-f", this.composePath, ...args],
        { timeout: 120_000 }
      )
      return stdout
    } catch (err: any) {
      throw new Error(`docker compose ${args.join(" ")} failed: ${err.stderr || err.message}`)
    }
  }

  async up(): Promise<void> {
    await this.compose("up", "-d", "--wait")
  }

  async down(): Promise<void> {
    await this.compose("down")
  }

  async getStatus(): Promise<ContainerStatus[]> {
    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["compose", "-f", this.composePath, "ps", "--format", "json", "-a"],
        { timeout: 10_000 }
      )

      const containers = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))

      return containers.map((c: any) => {
        const name = c.Name || c.name || "unknown"
        const state = (c.State || c.state || "").toLowerCase()
        const health = (c.Health || c.health || "").toLowerCase()

        let status: ContainerStatus["state"]
        if (state === "running" && health === "healthy") status = "healthy"
        else if (state === "running") status = "up"
        else if (state === "exited" || state === "dead") status = "down"
        else status = "unknown"

        return { name, state: status }
      })
    } catch {
      return []
    }
  }

  async getLogs(service: string, lines: number = 100): Promise<string> {
    try {
      const { stdout } = await execFileAsync(
        "docker",
        ["compose", "-f", this.composePath, "logs", "--tail", String(lines), service],
        { timeout: 10_000 }
      )
      return stdout
    } catch (err: any) {
      return `Failed to get logs for ${service}: ${err.message}`
    }
  }
}
