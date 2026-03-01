import { connect, type Socket } from "node:net"
import type { HealthCheckConfig } from "./types.js"

export async function checkHealth(
  port: number,
  config?: HealthCheckConfig,
  timeoutMs: number = 3000
): Promise<boolean> {
  const type = config?.type ?? "http"
  const checkPort = config?.port ?? port

  switch (type) {
    case "http":
      return checkHttp(checkPort, config?.endpoint ?? "/", timeoutMs)
    case "tcp":
      return checkTcp(checkPort, timeoutMs)
    case "process":
      return true
    default:
      return false
  }
}

async function checkHttp(port: number, endpoint: string, timeoutMs: number): Promise<boolean> {
  try {
    const url = `http://localhost:${port}${endpoint}`
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok
  } catch {
    return false
  }
}

function checkTcp(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket: Socket = connect({ port, host: "localhost" })
    const timeout = setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, timeoutMs)

    socket.on("connect", () => {
      clearTimeout(timeout)
      socket.destroy()
      resolve(true)
    })
    socket.on("error", () => {
      clearTimeout(timeout)
      socket.destroy()
      resolve(false)
    })
  })
}

export async function waitForHealthy(
  port: number,
  config?: HealthCheckConfig,
  opts?: { timeoutMs?: number; pollMs?: number }
): Promise<boolean> {
  const timeout = opts?.timeoutMs ?? 120_000
  const poll = opts?.pollMs ?? 2000
  const start = Date.now()

  while (Date.now() - start < timeout) {
    if (await checkHealth(port, config)) return true
    await new Promise((r) => setTimeout(r, poll))
  }
  return false
}
