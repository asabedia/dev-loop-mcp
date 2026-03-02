import crypto from "node:crypto"
import type { LinearConfig } from "./config.js"
import { getLinearClient, emitActivity } from "./linear-client.js"
import type { WorkflowEngine, WorkflowContext } from "@dev-loop/engine"

// --- Payload types ---

export interface AgentSessionPayload {
  action: "created" | "prompted"
  type: string
  createdAt: string
  organizationId: string
  webhookTimestamp: number
  data?: {
    id?: string
    agentSession?: {
      id: string
      state?: string
      promptContext?: string
      issue?: IssueData
      comment?: { id: string; body?: string }
    }
    issue?: IssueData
    comment?: { id: string; body?: string }
  }
  agentSession?: {
    id: string
    state?: string
    promptContext?: string
    issue?: IssueData
    comment?: { id: string; body?: string }
  }
  issue?: IssueData
  url?: string
  promptContext?: string
  agentActivity?: {
    content?: { body?: string }
  }
}

interface IssueData {
  id: string
  identifier: string
  title: string
  description?: string
  url: string
  gitBranchName?: string
  labels?: { nodes?: { name: string }[] }
}

// --- HMAC signature verification ---

export function verifyWebhookSignature(
  rawBody: Buffer,
  signature: string,
  secret: string,
): boolean {
  if (!secret) {
    console.warn("[dev-loop-linear] No webhook secret, skipping verification")
    return true
  }

  try {
    const hmac = crypto.createHmac("sha256", secret)
    hmac.update(rawBody)
    const expectedSignature = hmac.digest("hex")

    const sigBuf = Buffer.from(signature)
    const expectedBuf = Buffer.from(expectedSignature)

    if (sigBuf.length !== expectedBuf.length) {
      console.error("[dev-loop-linear] Signature length mismatch")
      return false
    }

    return crypto.timingSafeEqual(sigBuf, expectedBuf)
  } catch (err) {
    console.error("[dev-loop-linear] Signature verification error:", err)
    return false
  }
}

// --- Label fetching ---

async function fetchIssueLabels(
  issue: { id: string; labels?: { nodes?: { name: string }[] } },
  accessToken: string,
): Promise<string[]> {
  if (issue.labels?.nodes) {
    return issue.labels.nodes.map((n) => n.name)
  }
  try {
    const client = getLinearClient(accessToken)
    const issueObj = await client.issue(issue.id)
    const labels = await issueObj.labels()
    return labels.nodes.map((l: { name: string }) => l.name)
  } catch (err) {
    console.warn("[dev-loop-linear] Could not fetch issue labels:", err)
    return []
  }
}

// --- Issue fetching from agent session ---

const AGENT_SESSION_ISSUE_QUERY = `query AgentSession($id: String!) {
  agentSession(id: $id) {
    id
    status
    issue {
      id
      identifier
      title
      description
      url
      gitBranchName
      labels { nodes { name } }
    }
  }
}`

async function fetchSessionIssue(
  sessionId: string,
  accessToken: string,
): Promise<IssueData | undefined> {
  const client = getLinearClient(accessToken)
  const result = (await client.client.rawRequest(AGENT_SESSION_ISSUE_QUERY, {
    id: sessionId,
  })) as {
    data?: { agentSession?: { issue?: IssueData } }
  }
  return result.data?.agentSession?.issue ?? undefined
}

// --- Workflow routing ---

function routeWorkflow(labels: string[]): string {
  const lower = labels.map((l) => l.toLowerCase())
  if (lower.includes("feature-request")) return "feature-refinement"
  if (lower.includes("engineering")) return "engineering"
  return "legacy"
}

// --- Main handler ---

export async function handleWebhookEvent(
  payload: AgentSessionPayload,
  config: LinearConfig,
  engine: WorkflowEngine,
): Promise<void> {
  const { action, type } = payload

  console.log(`[dev-loop-linear] Webhook: type=${type}, action=${action}`)

  if (type !== "AgentSessionEvent") {
    console.log(`[dev-loop-linear] Ignoring non-agent-session event: ${type}`)
    return
  }

  // Normalize session data — Linear nests inconsistently
  const sessionData = payload.data?.agentSession ?? payload.agentSession

  // Issue can be at multiple locations
  const issueData =
    payload.data?.issue ??
    payload.issue ??
    payload.agentSession?.issue ??
    payload.data?.agentSession?.issue

  if (!sessionData?.id) {
    console.error("[dev-loop-linear] No agent session ID in payload")
    console.log("[dev-loop-linear] Payload:", JSON.stringify(payload, null, 2))
    return
  }

  const sessionId = sessionData.id

  if (action === "created") {
    await handleCreated(sessionId, sessionData, issueData, payload, config, engine)
  } else if (action === "prompted") {
    await handlePrompted(sessionId, sessionData, issueData, payload, config, engine)
  } else {
    console.log(`[dev-loop-linear] Unknown action: ${action}`)
  }
}

// --- Created handler ---

async function handleCreated(
  sessionId: string,
  session: NonNullable<AgentSessionPayload["agentSession"]>,
  issue: IssueData | undefined,
  payload: AgentSessionPayload,
  config: LinearConfig,
  engine: WorkflowEngine,
): Promise<void> {
  console.log(`[dev-loop-linear] New session: ${sessionId}`)

  // If no issue data in webhook, fetch from Linear API
  if (!issue) {
    console.log("[dev-loop-linear] No issue in payload, fetching from session...")
    await emitActivity(config.accessToken, sessionId, "thought", "Received task. Fetching issue details...")

    try {
      issue = await fetchSessionIssue(sessionId, config.accessToken)
    } catch (err) {
      console.error("[dev-loop-linear] Failed to fetch session issue:", err)
      await emitActivity(config.accessToken, sessionId, "error", "Failed to fetch issue details.")
      return
    }

    if (!issue) {
      await emitActivity(config.accessToken, sessionId, "thought", "No issue linked to this session yet.")
      return
    }
  }

  console.log(`[dev-loop-linear] Issue: ${issue.identifier} - ${issue.title}`)

  const issueLabels = await fetchIssueLabels(issue, config.accessToken)
  console.log(`[dev-loop-linear] Labels: ${issueLabels.join(", ") || "(none)"}`)

  // Extract prompt — promptContext nests inconsistently
  const promptContext = payload.promptContext ?? session.promptContext ?? ""
  const prompt = promptContext || issue.description || ""
  const commentBody =
    payload.data?.comment?.body ?? session.comment?.body ?? ""

  const workflowName = routeWorkflow(issueLabels)
  console.log(`[dev-loop-linear] Routing to workflow: ${workflowName}`)

  const context: WorkflowContext = {
    sessionId,
    task: commentBody || prompt,
    projectRoot: config.projectDir,
    previousOutputs: {},
    metadata: {
      issueId: issue.id,
      issueIdentifier: issue.identifier,
      issueTitle: issue.title,
      issueDescription: issue.description ?? "",
      issueUrl: issue.url ?? payload.url ?? "",
      gitBranchName: issue.gitBranchName,
      issueLabels,
      linearAccessToken: config.accessToken,
    },
  }

  try {
    engine.startSession(sessionId, workflowName, context)
  } catch (err) {
    console.error(`[dev-loop-linear] Failed to start session ${sessionId}:`, err)
    await emitActivity(
      config.accessToken,
      sessionId,
      "error",
      `Failed to start workflow: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

// --- Prompted handler ---

async function handlePrompted(
  sessionId: string,
  session: NonNullable<AgentSessionPayload["agentSession"]>,
  issue: IssueData | undefined,
  payload: AgentSessionPayload,
  config: LinearConfig,
  engine: WorkflowEngine,
): Promise<void> {
  console.log(`[dev-loop-linear] Session prompted: ${sessionId}`)

  // Extract user message — Linear puts reply in agentActivity.content.body
  const commentBody =
    payload.data?.comment?.body ?? session.comment?.body ?? ""
  const promptContext = payload.promptContext ?? session.promptContext ?? ""
  const activityBody = payload.agentActivity?.content?.body ?? ""

  const userMessage = activityBody || commentBody || promptContext
  console.log(`[dev-loop-linear] User message: "${userMessage}"`)

  // Try to resolve a pending approval/permission on the engine
  const existingSession = engine.getSession(sessionId)

  if (existingSession) {
    const status = existingSession.status

    if (status === "awaiting_approval" || status === "awaiting_permission") {
      console.log(`[dev-loop-linear] Resolving pending ${status}`)

      if (status === "awaiting_approval") {
        engine.resolveApproval(sessionId, userMessage)
      } else {
        // Permission: interpret as approve/reject
        const approved = !/^(no|reject|deny|stop)/i.test(userMessage.trim())
        // We don't know the exact tool name, but approval gate key includes it.
        // The engine's resolvePermission needs the tool name. Since the webhook
        // doesn't carry it, resolve approval which uses the session-level key.
        engine.resolveApproval(sessionId, userMessage)
      }
      return
    }

    if (status === "running") {
      console.log(`[dev-loop-linear] Session ${sessionId} is running, ignoring duplicate prompt`)
      await emitActivity(
        config.accessToken,
        sessionId,
        "thought",
        `Currently working (${existingSession.phase} phase). Please wait.`,
      )
      return
    }
  }

  // No active session — fetch issue if missing and start new invocation
  if (!issue) {
    console.log("[dev-loop-linear] No issue in prompted event, fetching...")
    try {
      issue = await fetchSessionIssue(sessionId, config.accessToken)
    } catch (err) {
      console.error("[dev-loop-linear] Failed to fetch session issue:", err)
    }

    if (!issue) {
      await emitActivity(
        config.accessToken,
        sessionId,
        "thought",
        "Received follow-up prompt but no issue context available.",
      )
      return
    }
  }

  const issueLabels = await fetchIssueLabels(issue, config.accessToken)
  const workflowName = routeWorkflow(issueLabels)
  console.log(`[dev-loop-linear] Starting new invocation, workflow: ${workflowName}`)

  const context: WorkflowContext = {
    sessionId,
    task: userMessage || issue.description || "",
    projectRoot: config.projectDir,
    previousOutputs: {},
    metadata: {
      issueId: issue.id,
      issueIdentifier: issue.identifier,
      issueTitle: issue.title,
      issueDescription: issue.description ?? "",
      issueUrl: issue.url ?? payload.url ?? "",
      gitBranchName: issue.gitBranchName,
      issueLabels,
      linearAccessToken: config.accessToken,
    },
  }

  try {
    engine.startSession(sessionId, workflowName, context)
  } catch (err) {
    console.error(`[dev-loop-linear] Failed to start prompted session ${sessionId}:`, err)
    await emitActivity(
      config.accessToken,
      sessionId,
      "error",
      `Failed to start workflow: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}
