import { resolve } from "node:path"
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import type { AdapterDefinition } from "./types.js"

export function defineAdapter(def: AdapterDefinition): AdapterDefinition {
  return def
}

export async function loadAdapter(
  projectRoot: string,
  adapterPath?: string
): Promise<AdapterDefinition | null> {
  if (!adapterPath) return null

  const fullPath = resolve(projectRoot, adapterPath)
  if (!existsSync(fullPath)) {
    console.warn(`Adapter file not found: ${fullPath}`)
    return null
  }

  const mod = await import(pathToFileURL(fullPath).href)
  return mod.default as AdapterDefinition
}

export function validateAdapterEnv(adapter: AdapterDefinition, env: Record<string, string>): void {
  if (!adapter.tools) return
  for (const [name, tool] of Object.entries(adapter.tools)) {
    if (tool.requiredEnv) {
      for (const envVar of tool.requiredEnv) {
        if (!env[envVar]) {
          throw new Error(`Adapter tool '${name}' requires env var '${envVar}' but it's not set`)
        }
      }
    }
  }
}
