import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { getLinearClient, emitActivity } from "./linear-client.js"

const execFileAsync = promisify(execFile)

export async function getTailscaleIp(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("tailscale", ["ip", "-4"], { timeout: 5000 })
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function detectPrUrl(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["pr", "view", "--json", "url", "--jq", ".url"],
      { cwd, timeout: 10000 },
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function postVerificationLinks(
  accessToken: string,
  sessionId: string,
  issueId: string,
  projectDir: string,
  frontendPort?: number,
): Promise<void> {
  const [ip, prUrl] = await Promise.all([
    getTailscaleIp(),
    detectPrUrl(projectDir),
  ])

  const frontendUrl = ip ? `http://${ip}:${frontendPort ?? 3000}` : null

  if (!frontendUrl && !prUrl) {
    console.log("[dev-loop-linear] No verification links to post")
    return
  }

  const externalUrls: Array<{ label: string; url: string }> = []
  if (frontendUrl) externalUrls.push({ label: "Frontend (Tailscale)", url: frontendUrl })
  if (prUrl) externalUrls.push({ label: "Pull Request", url: prUrl })

  // Update agent session with external URLs
  const client = getLinearClient(accessToken)
  try {
    await client.client.rawRequest(
      `mutation AgentSessionUpdate($id: String!, $input: AgentSessionUpdateInput!) {
        agentSessionUpdate(id: $id, input: $input) { success }
      }`,
      { id: sessionId, input: { externalUrls } },
    )
    console.log(`[dev-loop-linear] Posted external URLs to session ${sessionId}`)
  } catch (err) {
    console.error("[dev-loop-linear] Failed to update session external URLs:", err)
  }

  // Post issue comment
  const lines = ["**Agent completed work**\n"]
  if (frontendUrl) lines.push(`**Preview:** ${frontendUrl}`)
  if (prUrl) lines.push(`**Pull Request:** ${prUrl}`)

  try {
    await client.createComment({
      issueId,
      body: lines.join("\n"),
    })
    console.log(`[dev-loop-linear] Posted verification comment on issue ${issueId}`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[dev-loop-linear] Failed to post verification comment: ${msg}`)
  }
}
