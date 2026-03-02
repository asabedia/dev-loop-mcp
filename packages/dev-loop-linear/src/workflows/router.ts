import type { Workflow } from "@dev-loop/engine"
import { FeatureRefinementWorkflow } from "./feature-refinement.js"
import { EngineeringWorkflow } from "./engineering.js"
import { LegacyWorkflow } from "./legacy.js"

export function getBuiltinWorkflows(): Workflow[] {
  return [
    new FeatureRefinementWorkflow(),
    new EngineeringWorkflow(),
    new LegacyWorkflow(),
  ]
}

export function routeByLabels(labels: string[]): string {
  if (labels.includes("feature-request")) return "feature-refinement"
  if (labels.includes("engineering")) return "engineering"
  return "legacy"
}
