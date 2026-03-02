import { LinearClient as SDK } from "@linear/sdk"

let client: SDK | null = null

export function getLinearClient(accessToken: string): SDK {
  if (!client) {
    client = new SDK({ accessToken })
  }
  return client
}

export type ActivityType = "thought" | "response" | "error" | "elicitation"

export async function emitActivity(
  accessToken: string,
  sessionId: string,
  type: ActivityType,
  body: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  const sdk = getLinearClient(accessToken)
  try {
    await sdk.client.rawRequest(
      `mutation AgentActivityCreate($input: AgentActivityCreateInput!) {
        agentActivityCreate(input: $input) { success }
      }`,
      {
        input: {
          agentSessionId: sessionId,
          type,
          body,
          ...(metadata && { metadata: JSON.stringify(metadata) }),
        },
      },
    )
  } catch (err) {
    console.warn(`[dev-loop-linear] Failed to emit ${type} activity:`, err instanceof Error ? err.message : err)
  }
}
