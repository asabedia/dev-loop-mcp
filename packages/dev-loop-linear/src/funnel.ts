import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export async function startFunnel(port: number): Promise<string | null> {
  try {
    await execFileAsync("tailscale", ["funnel", "--bg", String(port)], {
      timeout: 15000,
    })
  } catch (err) {
    console.warn("[dev-loop-linear] Failed to start Tailscale Funnel:", err)
    return null
  }

  // Try to extract HTTPS URL from funnel status
  try {
    const { stdout } = await execFileAsync("tailscale", ["funnel", "status"], {
      timeout: 5000,
    })
    const match = stdout.match(/https:\/\/[^\s]+/)
    if (match) return match[0]
  } catch {
    // ignore — funnel may be running but status not parseable
  }

  return null
}

export async function stopFunnel(port: number): Promise<void> {
  try {
    await execFileAsync(
      "tailscale",
      ["funnel", "--bg", "--remove", String(port)],
      { timeout: 10000 },
    )
    console.log(`[dev-loop-linear] Stopped Tailscale Funnel on port ${port}`)
  } catch (err) {
    console.warn("[dev-loop-linear] Failed to stop Tailscale Funnel:", err)
  }
}
