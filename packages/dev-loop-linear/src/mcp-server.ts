import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import type { LinearConfig } from "./config.js"
import { getLinearClient } from "./linear-client.js"
import { mkdirSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join } from "node:path"

export function createLinearMcpServer(config: LinearConfig): Server {
  const server = new Server(
    { name: "dev-loop-linear", version: "1.0.0" },
    { capabilities: { tools: {} } }
  )

  const sessionsDir = join(config.projectDir, ".dev-loop", "sessions")

  // Helper: resolve project directory for git commands
  function getProjectDir(): string {
    return config.projectDir
  }

  function execGit(...gitArgs: string[]): string {
    return execFileSync("git", gitArgs, {
      cwd: getProjectDir(),
      timeout: 15_000,
      encoding: "utf-8",
    }).trim()
  }

  async function getWorkspaceStatus(): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = {
      branch: null,
      diffFromMain: null,
      pr: null,
      devServer: { backend: null, frontend: null },
    }

    try {
      result.branch = execGit("branch", "--show-current")
    } catch { /* ignore */ }

    try {
      result.diffFromMain = execGit("diff", "origin/main...HEAD", "--stat")
    } catch { /* ignore */ }

    try {
      const branch = result.branch as string
      if (branch) {
        const prJson = execFileSync(
          "gh",
          ["pr", "list", "--head", branch, "--json", "number,title,url,state", "--limit", "1"],
          { cwd: getProjectDir(), timeout: 15_000, encoding: "utf-8" },
        ).trim()
        const prs = JSON.parse(prJson)
        result.pr = prs.length > 0 ? prs[0] : null
      }
    } catch { /* ignore */ }

    const devServer: Record<string, string> = { backend: "unreachable", frontend: "unreachable" }
    for (const [name, port] of [["backend", 8080], ["frontend", 3000]] as const) {
      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 3000)
        const resp = await fetch(`http://localhost:${port}/health`, { signal: controller.signal })
        clearTimeout(timeout)
        devServer[name] = resp.ok ? "healthy" : `unhealthy (${resp.status})`
      } catch { /* ignore */ }
    }
    result.devServer = devServer

    return result
  }

  // Helper response builders
  const json = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  })
  const errorResponse = (msg: string) => ({
    content: [{ type: "text" as const, text: msg }],
    isError: true,
  })

  // Resolve issue by ID or identifier (e.g. WRA-23)
  async function resolveIssue(issueId: string) {
    const client = getLinearClient(config.accessToken)
    let issue
    try {
      issue = await client.issue(issueId)
    } catch {
      const issues = await client.issues({
        filter: { identifier: { eq: issueId } } as any,
      })
      const nodes = await issues.nodes
      if (nodes.length > 0) {
        issue = nodes[0]
      }
    }
    return issue
  }

  // Register tool list
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "emit_agent_activity",
        description:
          "Emit an agent activity to a Linear agent session. Use this to communicate progress, thoughts, actions, or responses back to Linear.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentSessionId: {
              type: "string",
              description: "The Linear agent session ID",
            },
            type: {
              type: "string",
              enum: ["thought", "response", "error", "elicitation"],
              description:
                "Activity type: thought (thinking/planning), response (final answer), error (something went wrong), elicitation (asking for input)",
            },
            body: {
              type: "string",
              description: "The markdown content of the activity",
            },
          },
          required: ["agentSessionId", "type", "body"],
        },
      },
      {
        name: "update_agent_session",
        description:
          "Update a Linear agent session's plan or external URLs. Use this to show a step-by-step plan in the Linear UI.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentSessionId: {
              type: "string",
              description: "The Linear agent session ID",
            },
            plan: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  content: { type: "string", description: "Step description" },
                  status: {
                    type: "string",
                    enum: ["pending", "active", "complete", "error"],
                    description: "Step status",
                  },
                },
                required: ["content", "status"],
              },
              description: "Plan steps to display in Linear",
            },
            externalUrls: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  label: { type: "string" },
                  url: { type: "string" },
                },
                required: ["label", "url"],
              },
              description: "External URLs to display on the session",
            },
          },
          required: ["agentSessionId"],
        },
      },
      {
        name: "list_active_sessions",
        description:
          "List agent sessions that are currently active.",
        inputSchema: {
          type: "object" as const,
          properties: {},
        },
      },
      {
        name: "get_issue_details",
        description:
          "Get detailed information about a Linear issue including its description, status, labels, and comments.",
        inputSchema: {
          type: "object" as const,
          properties: {
            issueId: {
              type: "string",
              description: "The Linear issue ID or identifier (e.g., WRA-23)",
            },
          },
          required: ["issueId"],
        },
      },
      {
        name: "post_issue_comment",
        description:
          "Post a comment on a Linear issue. Use this to leave permanent notes or responses on issues.",
        inputSchema: {
          type: "object" as const,
          properties: {
            issueId: {
              type: "string",
              description: "The Linear issue ID (UUID format)",
            },
            body: {
              type: "string",
              description: "The markdown comment body",
            },
          },
          required: ["issueId", "body"],
        },
      },
      {
        name: "get_issue_labels",
        description:
          "Get the labels attached to a Linear issue.",
        inputSchema: {
          type: "object" as const,
          properties: {
            issueId: {
              type: "string",
              description: "The Linear issue ID or identifier (e.g., WRA-23)",
            },
          },
          required: ["issueId"],
        },
      },
      {
        name: "update_issue_status",
        description:
          "Update a Linear issue's status by name (e.g., 'In Progress', 'Done').",
        inputSchema: {
          type: "object" as const,
          properties: {
            issueId: {
              type: "string",
              description: "The Linear issue ID or identifier (e.g., WRA-23)",
            },
            statusName: {
              type: "string",
              description: "Target status name (case-insensitive)",
            },
          },
          required: ["issueId", "statusName"],
        },
      },
      {
        name: "create_issue",
        description:
          "Create a new Linear issue. Optionally attach labels by name and specify a team.",
        inputSchema: {
          type: "object" as const,
          properties: {
            title: {
              type: "string",
              description: "Issue title",
            },
            description: {
              type: "string",
              description: "Issue description (markdown)",
            },
            labels: {
              type: "array",
              items: { type: "string" },
              description: "Label names to attach to the issue",
            },
            teamId: {
              type: "string",
              description: "Team ID. If omitted, uses the first team.",
            },
            selfDelegate: {
              type: "boolean",
              description: "Delegate issue to the current Linear API user",
            },
          },
          required: ["title", "description"],
        },
      },
      {
        name: "create_sub_issue",
        description:
          "Create a sub-issue under an existing Linear issue.",
        inputSchema: {
          type: "object" as const,
          properties: {
            parentIssueId: {
              type: "string",
              description: "The parent issue ID (UUID)",
            },
            title: {
              type: "string",
              description: "Sub-issue title",
            },
            description: {
              type: "string",
              description: "Sub-issue description (markdown)",
            },
          },
          required: ["parentIssueId", "title"],
        },
      },
      {
        name: "link_issues",
        description:
          "Create a relation between two Linear issues (related, blocks, or duplicate).",
        inputSchema: {
          type: "object" as const,
          properties: {
            issueId: {
              type: "string",
              description: "The source issue ID (UUID)",
            },
            relatedIssueId: {
              type: "string",
              description: "The target issue ID (UUID)",
            },
            type: {
              type: "string",
              enum: ["related", "blocks", "duplicate"],
              description: "Relation type (default: related)",
            },
          },
          required: ["issueId", "relatedIssueId"],
        },
      },
      {
        name: "submit_explore_questions",
        description:
          "Submit structured clarifying questions for the explore phase. You MUST call this tool at the end of the explore phase.",
        inputSchema: {
          type: "object" as const,
          properties: {
            sessionId: { type: "string", description: "The session ID" },
            summary: { type: "string", description: "Brief summary of exploration findings" },
            questions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  category: { type: "string" },
                  items: { type: "array", items: { type: "string" } },
                },
                required: ["category", "items"],
              },
              description: "Questions grouped by category",
            },
            priorityQuestions: {
              type: "array",
              items: { type: "number" },
              description: "1-indexed global question numbers that are most critical",
            },
          },
          required: ["sessionId", "questions"],
        },
      },
      {
        name: "submit_implementation_plan",
        description:
          "Submit structured implementation plan for the refine phase. You MUST call this tool at the end of the refine phase.",
        inputSchema: {
          type: "object" as const,
          properties: {
            sessionId: { type: "string", description: "The session ID" },
            summary: { type: "string", description: "One-line summary of the feature" },
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  files: { type: "array", items: { type: "string" } },
                  description: { type: "string" },
                  parallelSafe: { type: "boolean" },
                },
                required: ["title", "description"],
              },
              description: "Implementation steps in order",
            },
            testingStrategy: { type: "string", description: "How to test the implementation" },
            riskAssessment: { type: "string", description: "What could go wrong" },
          },
          required: ["sessionId", "steps"],
        },
      },
      {
        name: "get_workspace_status",
        description:
          "Get the current workspace status: git branch, diff from main, open PR, and dev server health.",
        inputSchema: {
          type: "object" as const,
          properties: {},
        },
      },
    ],
  }))

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    const client = getLinearClient(config.accessToken)

    try {
      switch (name) {
        case "emit_agent_activity": {
          const { agentSessionId, type, body } = args as {
            agentSessionId: string
            type: string
            body: string
          }

          const result = await client.client.rawRequest(
            `mutation AgentActivityCreate($input: AgentActivityCreateInput!) {
              agentActivityCreate(input: $input) {
                success
                agentActivity {
                  id
                  createdAt
                }
              }
            }`,
            {
              input: {
                agentSessionId,
                content: { type, body },
              },
            },
          )

          return json(result)
        }

        case "update_agent_session": {
          const { agentSessionId, plan, externalUrls } = args as {
            agentSessionId: string
            plan?: Array<{ content: string; status: string }>
            externalUrls?: Array<{ label: string; url: string }>
          }

          const input: Record<string, unknown> = {}
          if (plan) input.plan = plan
          if (externalUrls) input.externalUrls = externalUrls

          const result = await client.client.rawRequest(
            `mutation AgentSessionUpdate($id: String!, $input: AgentSessionUpdateInput!) {
              agentSessionUpdate(id: $id, input: $input) {
                success
              }
            }`,
            { id: agentSessionId, input },
          )

          return json(result)
        }

        case "list_active_sessions": {
          const result = await client.client.rawRequest(
            `query {
              agentSessions(first: 10, orderBy: createdAt) {
                nodes {
                  id
                  state
                  createdAt
                  updatedAt
                }
              }
            }`,
          )

          return json(result)
        }

        case "get_issue_details": {
          const { issueId } = args as { issueId: string }

          const issue = await resolveIssue(issueId)
          if (!issue) {
            return errorResponse(`Issue ${issueId} not found`)
          }

          const state = await issue.state
          const assignee = await issue.assignee
          const labels = await issue.labels()
          const comments = await issue.comments()

          const details = {
            id: issue.id,
            identifier: issue.identifier,
            title: issue.title,
            description: issue.description,
            status: state?.name,
            priority: issue.priority,
            assignee: assignee?.name,
            labels: (await labels.nodes).map((l) => l.name),
            url: issue.url,
            commentCount: (await comments.nodes).length,
          }

          return json(details)
        }

        case "post_issue_comment": {
          const { issueId, body } = args as { issueId: string; body: string }
          const comment = await client.createComment({ issueId, body })

          return {
            content: [
              {
                type: "text" as const,
                text: `Comment posted successfully. ID: ${comment.comment?.then((c) => c.id)}`,
              },
            ],
          }
        }

        case "get_issue_labels": {
          const { issueId } = args as { issueId: string }

          const issue = await resolveIssue(issueId)
          if (!issue) {
            return errorResponse(`Issue ${issueId} not found`)
          }

          const issueLabels = await issue.labels()
          const labelNodes = await issueLabels.nodes
          const labelData = labelNodes.map((l) => ({
            id: l.id,
            name: l.name,
            color: l.color,
          }))

          return json(labelData)
        }

        case "update_issue_status": {
          const { issueId, statusName } = args as {
            issueId: string
            statusName: string
          }

          const issue = await resolveIssue(issueId)
          if (!issue) {
            return errorResponse(`Issue ${issueId} not found`)
          }

          const team = await issue.team
          if (!team) {
            return errorResponse("Could not resolve issue's team")
          }

          const states = await team.states()
          const stateNodes = await states.nodes
          const targetState = stateNodes.find(
            (s) => s.name.toLowerCase() === statusName.toLowerCase(),
          )

          if (!targetState) {
            const available = stateNodes.map((s) => s.name).join(", ")
            return errorResponse(`Status "${statusName}" not found. Available: ${available}`)
          }

          await client.updateIssue(issue.id, { stateId: targetState.id })

          return json({ issueId: issue.id, newStatus: targetState.name })
        }

        case "create_issue": {
          const { title, description, labels, teamId, selfDelegate } = args as {
            title: string
            description: string
            labels?: string[]
            teamId?: string
            selfDelegate?: boolean
          }

          let resolvedTeamId = teamId
          if (!resolvedTeamId) {
            const teams = await client.teams()
            const firstTeam = (await teams.nodes)[0]
            if (!firstTeam) {
              return errorResponse("No teams found")
            }
            resolvedTeamId = firstTeam.id
          }

          let labelIds: string[] | undefined
          if (labels && labels.length > 0) {
            const allLabels = await client.issueLabels()
            const allLabelNodes = await allLabels.nodes
            labelIds = labels
              .map((labelName) => {
                const found = allLabelNodes.find(
                  (l) => l.name.toLowerCase() === labelName.toLowerCase(),
                )
                return found?.id
              })
              .filter((id): id is string => !!id)
          }

          const createInput: Record<string, unknown> = {
            teamId: resolvedTeamId,
            title,
            description,
          }
          if (labelIds && labelIds.length > 0) {
            createInput.labelIds = labelIds
          }
          if (selfDelegate) {
            const viewer = await client.viewer
            createInput.delegateId = viewer.id
          }

          const createResult = await client.createIssue(createInput as any)
          const created = await createResult.issue

          return json({
            id: created?.id,
            identifier: created?.identifier,
            title: created?.title,
            url: created?.url,
          })
        }

        case "create_sub_issue": {
          const { parentIssueId, title, description } = args as {
            parentIssueId: string
            title: string
            description?: string
          }

          const parent = await client.issue(parentIssueId)
          const parentTeam = await parent.team
          if (!parentTeam) {
            return errorResponse("Could not resolve parent issue's team")
          }

          const subInput: Record<string, unknown> = {
            teamId: parentTeam.id,
            title,
            parentId: parentIssueId,
          }
          if (description) subInput.description = description

          const subResult = await client.createIssue(subInput as any)
          const sub = await subResult.issue

          return json({
            id: sub?.id,
            identifier: sub?.identifier,
            title: sub?.title,
            url: sub?.url,
            parentId: parentIssueId,
          })
        }

        case "link_issues": {
          const { issueId, relatedIssueId, type: relationType } = args as {
            issueId: string
            relatedIssueId: string
            type?: string
          }

          const linkType = relationType || "related"
          await client.createIssueRelation({
            issueId,
            relatedIssueId,
            type: linkType as any,
          })

          return json({ success: true, type: linkType })
        }

        case "submit_explore_questions": {
          const { sessionId, summary, questions, priorityQuestions } = args as {
            sessionId: string
            summary?: string
            questions: Array<{ category: string; items: string[] }>
            priorityQuestions?: number[]
          }

          mkdirSync(sessionsDir, { recursive: true })
          writeFileSync(
            join(sessionsDir, `${sessionId}-questions.json`),
            JSON.stringify({ summary, questions, priorityQuestions }, null, 2),
          )

          return {
            content: [{ type: "text" as const, text: "Questions submitted successfully." }],
          }
        }

        case "submit_implementation_plan": {
          const { sessionId, summary, steps, testingStrategy, riskAssessment } = args as {
            sessionId: string
            summary?: string
            steps: Array<{ title: string; files?: string[]; description: string; parallelSafe?: boolean }>
            testingStrategy?: string
            riskAssessment?: string
          }

          mkdirSync(sessionsDir, { recursive: true })
          writeFileSync(
            join(sessionsDir, `${sessionId}-plan.json`),
            JSON.stringify({ summary, steps, testingStrategy, riskAssessment }, null, 2),
          )

          return {
            content: [{ type: "text" as const, text: "Implementation plan submitted successfully." }],
          }
        }

        case "get_workspace_status": {
          const status = await getWorkspaceStatus()
          return json(status)
        }

        default:
          return errorResponse(`Unknown tool: ${name}`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        content: [{ type: "text" as const, text: `Error: ${message}` }],
        isError: true,
      }
    }
  })

  return server
}
