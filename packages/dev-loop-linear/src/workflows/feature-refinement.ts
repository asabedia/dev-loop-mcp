import type {
  Workflow,
  PhaseConfig,
  PhaseResult,
  PhaseOutput,
  WorkflowContext,
} from "@dev-loop/engine"

export class FeatureRefinementWorkflow implements Workflow {
  name = "feature-refinement"
  description =
    "Explore a feature request, refine into an implementation plan, and create engineering tickets"

  getPhases(): PhaseConfig[] {
    return [
      { name: "explore", mode: "readonly", requiresApproval: true },
      { name: "refine", mode: "readonly", requiresApproval: true },
      { name: "create_ticket", mode: "readonly", requiresApproval: true },
    ]
  }

  buildPrompt(
    phase: string,
    context: WorkflowContext,
    feedback?: string,
  ): string {
    switch (phase) {
      case "explore":
        return buildExplorePrompt(context)
      case "refine":
        return buildRefinePrompt(context, feedback || "")
      case "create_ticket":
        return buildCreateTicketPrompt(context)
      default:
        return ""
    }
  }

  handlePhaseComplete(
    phase: string,
    output: PhaseOutput,
    _context: WorkflowContext,
  ): PhaseResult {
    switch (phase) {
      case "explore":
        return { next: "refine", output: output.text }
      case "refine":
        return { next: "create_ticket", output: output.text }
      case "create_ticket":
        return { next: null, output: output.text }
      default:
        return { next: null }
    }
  }
}

function issueField(context: WorkflowContext, field: string): string {
  const issue = context.metadata.issue as Record<string, unknown> | undefined
  return (issue?.[field] as string) ?? ""
}

function extractMockupUrl(description: string): string | null {
  const s3Pattern =
    /https?:\/\/[^\s)\]<>]+\.s3[^\s)\]<>]*\.amazonaws\.com[^\s)\]<>]*/i
  const match = description.match(s3Pattern)
  if (match) return match[0]

  const htmlPattern = /https?:\/\/[^\s)\]<>]+\.html/i
  const htmlMatch = description.match(htmlPattern)
  return htmlMatch ? htmlMatch[0] : null
}

function buildExplorePrompt(ctx: WorkflowContext): string {
  const mockupUrl = extractMockupUrl(ctx.task)
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")

  return [
    `You are R2D2, an AI agent working on the Wrapped project.`,
    `You have been assigned a **Feature Request** to refine. Your job is to understand the feature deeply before planning implementation.`,
    ``,
    `**DO NOT make any changes to files. DO NOT write, edit, or execute any code.**`,
    ``,
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
    `## Description`,
    ctx.task,
    ``,
    `## Your Task: Explore & Understand`,
    ``,
    `Follow these steps in order:`,
    ``,
    `### 0. Get workspace status`,
    `Call \`mcp__r2d2__get_workspace_status\` to understand the current state of the workspace.`,
    ``,
    `### 1. Start the local dev environment`,
    `Use the dev MCP tools:`,
    `- Call \`mcp__dev__start\` to start the full stack`,
    `- Call \`mcp__dev__get_test_credentials\` to get login credentials`,
    `- Call \`mcp__dev__get_test_token\` to get a session token`,
    `- Call \`mcp__dev__get_urls\` to get the app URLs`,
    ``,
    `### 2. Explore the current UI`,
    `Use Playwright (mcp__playwright__*) to:`,
    `- Navigate to the running app`,
    `- Log in with the test credentials`,
    `- Browse the pages/features relevant to this feature request`,
    `- Take screenshots of the current state`,
    ``,
    ...(mockupUrl
      ? [
          `### 3. Analyze the mockup`,
          `The feature request includes an HTML mockup:`,
          `**Mockup URL:** ${mockupUrl}`,
          ``,
          `Use Playwright to:`,
          `- Navigate to the mockup URL`,
          `- Take screenshots`,
          `- Compare the mockup to the current UI — identify what's new/changed`,
          ``,
        ]
      : [
          `### 3. No mockup found`,
          `No HTML mockup URL was found in the ticket description.`,
          `Note this in your questions — ask the user for a mockup if it would help.`,
          ``,
        ]),
    `### 4. Search the codebase`,
    `Read relevant code:`,
    `- Frontend components that will be affected`,
    `- Backend endpoints and use cases involved`,
    `- Database models/entities that may change`,
    `- Existing patterns similar to what's needed`,
    ``,
    `### 5. Submit your questions`,
    `Call \`mcp__r2d2__submit_explore_questions\` with:`,
    `- sessionId: "${ctx.sessionId}"`,
    `- summary: Brief summary of what you found during exploration`,
    `- questions: Array of { category, items } grouping your questions by topic. Categories might include "Requirements", "UX/Design", "Technical", "Acceptance Criteria", etc.`,
    `- priorityQuestions: Global question numbers (1-indexed across all categories) that are most critical for implementation`,
    ``,
    `**You MUST call this tool. Do NOT just print questions as text.**`,
  ].join("\n")
}

function buildRefinePrompt(
  ctx: WorkflowContext,
  userAnswers: string,
): string {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")
  const previousQuestions = ctx.previousOutputs["explore"]?.text || ""

  return [
    `You are R2D2, an AI agent refining a Feature Request for the Wrapped project.`,
    ``,
    `**DO NOT make any changes to files.**`,
    ``,
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
    `## Description`,
    ctx.task,
    ``,
    `## Questions You Asked`,
    previousQuestions,
    ``,
    `## User's Answers`,
    userAnswers,
    ``,
    `## Your Task: Create Implementation Plan`,
    ``,
    `Based on the user's answers and your earlier exploration, produce a detailed implementation plan.`,
    ``,
    `Structure the plan following the project's architectural layering:`,
    `1. DB migrations (if needed)`,
    `2. Domain models`,
    `3. Domain ports`,
    `4. Persistence adapters`,
    `5. External service adapters/clients`,
    `6. Use cases + config wiring`,
    `7. API/DTOs`,
    `8. Frontend components/pages`,
    `9. Tests`,
    ``,
    `After creating your plan, call \`mcp__r2d2__submit_implementation_plan\` with:`,
    `- sessionId: "${ctx.sessionId}"`,
    `- summary: One-line summary of the feature`,
    `- steps: Array of { title, files, description, parallelSafe } per implementation step`,
    `  - title: concise step name`,
    `  - files: array of specific file paths to create or modify`,
    `  - description: what changes are needed`,
    `  - parallelSafe: true if this step can be done in parallel with others`,
    `- testingStrategy: How to test the implementation`,
    `- riskAssessment: What could go wrong`,
    ``,
    `**You MUST call this tool. Do NOT just print the plan as text.**`,
  ].join("\n")
}

function buildCreateTicketPrompt(ctx: WorkflowContext): string {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const issueId = issueField(ctx, "id")
  const approvedPlan = ctx.previousOutputs["refine"]?.text || ""

  return [
    `You are R2D2, an AI agent creating an engineering ticket from an approved feature plan.`,
    ``,
    `## Original Feature Request: ${identifier} - ${title}`,
    `**Feature Request ID:** ${issueId}`,
    ``,
    `## Approved Plan`,
    approvedPlan,
    ``,
    `## Your Task: Create Engineering Ticket`,
    ``,
    `Use the R2D2 MCP tools to create a Linear engineering ticket:`,
    ``,
    `### 1. Create the main engineering ticket`,
    `Call \`mcp__r2d2__create_issue\` with:`,
    `- title: "[ENG] ${title}"`,
    `- description: The full implementation plan formatted as markdown`,
    `- labels: ["engineering"]`,
    `- selfDelegate: true`,
    ``,
    `### 2. Create sub-issues for each subtask`,
    `For each step in the plan, call \`mcp__r2d2__create_sub_issue\` with:`,
    `- parentIssueId: The ID of the engineering ticket you just created`,
    `- title: A concise title for the subtask`,
    `- description: The specific implementation details for that step`,
    ``,
    `### 3. Link the tickets`,
    `Call \`mcp__r2d2__link_issues\` to create a "related" relation between:`,
    `- The engineering ticket (issueId)`,
    `- The feature request (relatedIssueId: ${issueId})`,
    ``,
    `### 4. Post a comment on the feature request`,
    `Call \`mcp__r2d2__post_issue_comment\` on the feature request (${issueId}) with:`,
    `- A comment linking to the new engineering ticket`,
    ``,
    `**Output the engineering ticket identifier when done.**`,
  ].join("\n")
}
