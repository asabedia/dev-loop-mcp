import type {
  Workflow,
  PhaseConfig,
  PhaseResult,
  PhaseOutput,
  WorkflowContext,
} from "@dev-loop/engine"

export class LegacyWorkflow implements Workflow {
  name = "legacy"
  description = "Simple two-phase workflow: plan then execute"

  getPhases(): PhaseConfig[] {
    return [
      { name: "plan", mode: "readonly", requiresApproval: true },
      { name: "execute", mode: "full", requiresApproval: false },
    ]
  }

  buildPrompt(
    phase: string,
    context: WorkflowContext,
    feedback?: string,
  ): string {
    if (phase === "plan") {
      const previousPlan = context.previousOutputs["plan"]?.text
      if (previousPlan && feedback) {
        return buildRevisionPrompt(context, previousPlan, feedback)
      }
      return buildPlanPrompt(context)
    }
    return buildExecutePrompt(context, feedback)
  }

  handlePhaseComplete(
    phase: string,
    output: PhaseOutput,
    _context: WorkflowContext,
  ): PhaseResult {
    if (phase === "plan") {
      return { next: "execute", output: output.text }
    }
    return { next: null, output: output.text }
  }
}

function issueField(context: WorkflowContext, field: string): string {
  const issue = context.metadata.issue as Record<string, unknown> | undefined
  return (issue?.[field] as string) ?? ""
}

function buildIssueContext(ctx: WorkflowContext): string[] {
  const identifier = issueField(ctx, "identifier")
  const title = issueField(ctx, "title")
  const url = issueField(ctx, "url")

  const parts = [
    `## Issue: ${identifier} - ${title}`,
    `**URL:** ${url}`,
    ``,
  ]
  if (ctx.task) {
    parts.push(`## Description`, ctx.task, ``)
  }
  const additionalContext = (ctx.metadata as Record<string, unknown>)
    .additionalContext as string | undefined
  if (additionalContext) {
    parts.push(`## Additional Context`, additionalContext, ``)
  }
  return parts
}

function buildPlanPrompt(ctx: WorkflowContext): string {
  return [
    `You are R2D2, an AI agent working on the Wrapped project.`,
    `You have been assigned a Linear issue. Your job right now is ONLY to create a plan.`,
    ``,
    `**DO NOT make any changes to files. DO NOT write, edit, or execute any code.**`,
    `You may only READ files to understand the codebase.`,
    ``,
    ...buildIssueContext(ctx),
    `## Your Task: Create a Plan`,
    ``,
    `Analyze the issue and the relevant codebase, then produce a clear, actionable plan:`,
    ``,
    `1. **Understand** the requirements from the issue`,
    `2. **Explore** relevant files and code (read-only)`,
    `3. **Identify** what files need to change and what new files are needed`,
    `4. **Outline** the specific steps you will take, in order`,
    `5. **Flag** any risks, questions, or decisions that need user input`,
    ``,
    `Format your plan as a numbered list of concrete steps. For each step, mention which files are affected.`,
    `Keep it concise but specific enough that the user can evaluate whether the approach is correct.`,
  ].join("\n")
}

function buildExecutePrompt(
  ctx: WorkflowContext,
  extra?: string,
): string {
  const plan = ctx.previousOutputs["plan"]?.text || ""

  const parts = [
    `You are R2D2, an AI agent working on the Wrapped project.`,
    `Your plan has been APPROVED by the user. Now execute it.`,
    ``,
    ...buildIssueContext(ctx),
    `## Approved Plan`,
    ``,
    plan,
    ``,
  ]
  if (extra) {
    parts.push(`## Additional Instructions from User`, ``, extra, ``)
  }
  parts.push(
    `## Instructions`,
    ``,
    `Execute the approved plan step by step. Follow it closely.`,
    `If you encounter something unexpected, note it but continue with the plan.`,
    `When done, provide a clear summary of all changes made.`,
  )
  return parts.join("\n")
}

function buildRevisionPrompt(
  ctx: WorkflowContext,
  previousPlan: string,
  feedback: string,
): string {
  return [
    `You are R2D2, an AI agent working on the Wrapped project.`,
    `You proposed a plan but the user wants changes. Revise it based on their feedback.`,
    ``,
    `**DO NOT make any changes to files. DO NOT write, edit, or execute any code.**`,
    `You may only READ files to understand the codebase.`,
    ``,
    ...buildIssueContext(ctx),
    `## Previous Plan`,
    ``,
    previousPlan,
    ``,
    `## User Feedback`,
    ``,
    feedback,
    ``,
    `## Your Task: Revise the Plan`,
    ``,
    `Update your plan based on the user's feedback. Produce a complete revised plan (not just the changes).`,
    `Format as a numbered list of concrete steps, mentioning affected files.`,
  ].join("\n")
}
