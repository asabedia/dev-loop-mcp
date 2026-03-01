import { spawn, type ChildProcess } from "node:child_process"
import { createWriteStream, mkdirSync, existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { ServiceConfig } from "./types.js"

interface ManagedProcess {
  child: ChildProcess
  name: string
  logFile: string
}

export class ProcessManager {
  private processes = new Map<string, ManagedProcess>()
  private logDir: string

  constructor(private projectRoot: string) {
    this.logDir = resolve(projectRoot, ".dev-loop", "logs")
    mkdirSync(this.logDir, { recursive: true })
  }

  async start(name: string, config: ServiceConfig, extraEnv?: Record<string, string>): Promise<void> {
    if (this.processes.has(name)) {
      throw new Error(`Service '${name}' is already running`)
    }

    const command = config.command!
    const parts = command.match(/^cd\s+(\S+)\s+&&\s+(.+)$/)
    let cwd: string
    let cmd: string

    if (parts) {
      cwd = resolve(this.projectRoot, parts[1])
      cmd = parts[2]
    } else {
      cwd = this.projectRoot
      cmd = command
    }

    const logFile = resolve(this.logDir, `${name}.log`)
    const logStream = createWriteStream(logFile, { flags: "a" })

    const env = {
      ...process.env,
      ...config.env,
      ...extraEnv,
    }

    const child = spawn("sh", ["-c", cmd], { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout?.pipe(logStream)
    child.stderr?.pipe(logStream)

    this.processes.set(name, { child, name, logFile })

    child.on("exit", () => {
      this.processes.delete(name)
      logStream.end()
    })
  }

  async stop(name: string): Promise<void> {
    const proc = this.processes.get(name)
    if (!proc) return

    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        proc.child.kill("SIGKILL")
        resolve()
      }, 5000)

      proc.child.on("exit", () => {
        clearTimeout(timeout)
        resolve()
      })

      proc.child.kill("SIGTERM")
    })
  }

  async stopAll(): Promise<void> {
    const names = [...this.processes.keys()]
    await Promise.all(names.map((n) => this.stop(n)))
  }

  isRunning(name: string): boolean {
    return this.processes.has(name)
  }

  getLogs(name: string, lines: number = 100): string {
    const proc = this.processes.get(name)
    const logFile = proc?.logFile ?? resolve(this.logDir, `${name}.log`)
    if (!existsSync(logFile)) return `No logs for ${name}`

    const content = readFileSync(logFile, "utf-8")
    const allLines = content.split("\n")
    return allLines.slice(-lines).join("\n")
  }

  getRunningServices(): string[] {
    return [...this.processes.keys()]
  }

  setupSignalHandlers(): void {
    const cleanup = async () => {
      await this.stopAll()
      process.exit(0)
    }
    process.on("SIGINT", cleanup)
    process.on("SIGTERM", cleanup)
  }
}
