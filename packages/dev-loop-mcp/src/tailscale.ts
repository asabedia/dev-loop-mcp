import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export class TailscaleHelper {
  private cachedIp: string | null = null

  async getIp(): Promise<string | null> {
    if (this.cachedIp) return this.cachedIp
    try {
      const { stdout } = await execFileAsync("tailscale", ["ip", "-4"], { timeout: 5000 })
      const ip = stdout.trim().split("\n")[0]
      if (ip) this.cachedIp = ip
      return ip ?? null
    } catch {
      return null
    }
  }

  url(port: number, ip?: string): string | null {
    const resolved = ip ?? this.cachedIp
    if (!resolved) return null
    return `http://${resolved}:${port}`
  }

  async buildUrls(services: Record<string, { port?: number }>): Promise<Record<string, { local: string; tailscale: string | null }>> {
    const ip = await this.getIp()
    const urls: Record<string, { local: string; tailscale: string | null }> = {}
    for (const [name, svc] of Object.entries(services)) {
      if (svc.port) {
        urls[name] = {
          local: `http://localhost:${svc.port}`,
          tailscale: ip ? `http://${ip}:${svc.port}` : null,
        }
      }
    }
    return urls
  }
}
