import type {
  Workflow,
  PhaseConfig,
  PhaseResult,
  PhaseOutput,
  WorkflowContext,
} from "@dev-loop/engine"

export class EngineeringWorkflow implements Workflow {
  name = "engineering"
  description =
    "Review an engineering plan, execute implementation, then verify and create a PR"

  getPhases(): PhaseConfig[] {
    return [
      { name: "plan_review", mode: "readonly", requiresApproval: true },
      { name: "execute", mode: "full", requiresApproval: false },
      { name: "verify", mode: "full", requiresApproval: false },
    ]
  }

  buildPrompt(
    phase: string,
    context: WorkflowContext,
    feedback?: string,
  ): string {
    switch (phase) {
      case "plan_review":
        return buildPlanReviewPrompt(context)
      case "execute":
        return buildExecutePrompt(context, feedback)
      case "verify":
        return buildVerifyPrompt(context)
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
      case "plan_review":
        return { next: "execute", output: output.text }
      case "execute":
        return { next: "verify", autoAdvance: true, output: output.text }
      case "verify":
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

function buildPlanReviewPrompt(ctx: WorkflowContext): string {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")

  return [
    `You are R2D2, an AI agent implementing an engineering ticket for the Wrapped project.`,
    `You have been assigned an engineering ticket. Your job right now is to review and validate the plan.`,
    ``,
    `**DO NOT make any changes to files. DO NOT write, edit, or execute any code.**`,
    `You may only READ files to understand the codebase.`,
    ``,
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
    `## Description`,
    ctx.task,
    ``,
    `## Your Task: Review & Validate the Plan`,
    ``,
    `### 0. Get workspace status`,
    `Call \`mcp__r2d2__get_workspace_status\` to understand the current state of the workspace.`,
    ``,
    `1. Read the implementation plan in the ticket description`,
    `2. Read any sub-issues linked to this ticket (use mcp__r2d2__get_issue_details)`,
    `3. Verify the plan is still accurate against the current codebase:`,
    `   - Do the referenced files still exist?`,
    `   - Have there been changes that affect the plan?`,
    `   - Are the architectural assumptions still valid?`,
    `4. Identify which subtasks can be parallelized vs must be sequential`,
    `5. Produce an execution plan:`,
    `   - Ordered list of subtasks with dependencies`,
    `   - Mark parallelizable subtasks as [PARALLEL]`,
    `   - Note any drift or needed adjustments from the original plan`,
    ``,
    `Format as a numbered execution plan. Keep it actionable.`,
  ].join("\n")
}

function buildExecutePrompt(
  ctx: WorkflowContext,
  extra?: string,
): string {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")
  const plan = ctx.previousOutputs["plan_review"]?.text || ""

  const parts = [
    `You are R2D2, an AI agent implementing an engineering ticket for the Wrapped project.`,
    `Your execution plan has been APPROVED. Now implement it.`,
    ``,
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
    `## Description`,
    ctx.task,
    ``,
    `## Approved Execution Plan`,
    plan,
    ``,
  ]

  if (extra) {
    parts.push(`## Additional Instructions`, extra, ``)
  }

  parts.push(
    `## Instructions`,
    ``,
    `Execute the plan step by step:`,
    ``,
    `1. For each subtask:`,
    `   - Implement the changes`,
    `   - Run relevant tests (\`./gradlew test\` for backend, \`npm test\` for frontend)`,
    `   - Make an atomic commit with a descriptive message`,
    `   - Update the Linear sub-issue status via \`mcp__r2d2__update_issue_status\``,
    ``,
    `2. For subtasks marked [PARALLEL]:`,
    `   - Use the \`superpowers:subagent-driven-development\` skill to dispatch parallel agents`,
    `   - Each agent works in its own worktree`,
    ``,
    `3. Follow the project's commit ordering convention:`,
    `   DB migration \u2192 models \u2192 ports \u2192 adapters \u2192 use cases \u2192 API \u2192 frontend \u2192 tests`,
    ``,
    `When done, provide a summary of all changes and commits made.`,
  )

  return parts.join("\n")
}

function buildVerifyPrompt(ctx: WorkflowContext): string {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")

  return [
    `You are R2D2, an AI agent verifying the implementation of an engineering ticket.`,
    `All implementation is complete. Now verify and create the PR.`,
    ``,
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
    `## Your Task: Verify, PR & Post Results`,
    ``,
    `### 1. Run the full test suite`,
    `\`\`\`bash`,
    `cd backend && ./gradlew test`,
    `\`\`\``,
    `If tests fail, fix them before proceeding.`,
    ``,
    `### 2. Start the app and take screenshots`,
    `- Call \`mcp__dev__start\` to start the full stack`,
    `- Call \`mcp__dev__get_urls\` to get the Tailscale URL`,
    `- Call \`mcp__dev__get_test_credentials\` for login credentials`,
    `- Use Playwright to:`,
    `  - Navigate to the app`,
    `  - Log in`,
    `  - Visit the pages affected by this change`,
    `  - Take screenshots of the implemented feature`,
    ``,
    `### 3. Create a GitHub PR`,
    `\`\`\`bash`,
    `git push -u origin HEAD`,
    `gh pr create --title "${identifier}: ${title}" --body "$(cat <<'PREOF'`,
    `## Summary`,
    `Implementation of ${identifier} - ${title}`,
    ``,
    `## Changes`,
    `[List the key changes]`,
    ``,
    `## Screenshots`,
    `[Paste screenshot URLs]`,
    ``,
    `## Testing`,
    `- [ ] Backend tests pass`,
    `- [ ] Visual verification via screenshots`,
    ``,
    `## Links`,
    `- Linear: ${url}`,
    `- App: [Tailscale URL from mcp__dev__get_urls]`,
    `PREOF`,
    `)"`,
    `\`\`\``,
    ``,
    `### 4. Post results to Linear`,
    `- Call \`mcp__r2d2__post_issue_comment\` on the issue with:`,
    `  - PR URL`,
    `  - Tailscale app URL (from mcp__dev__get_urls)`,
    `  - Screenshot descriptions`,
    `- Call \`mcp__r2d2__update_issue_status\` to mark the ticket as "In Review"`,
    ``,
    `**Output the PR URL when done.**`,
  ].join("\n")
}
