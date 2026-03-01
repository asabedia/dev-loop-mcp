import { readFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"
import { parse as parseYaml } from "yaml"
import { config as loadDotenv } from "dotenv"
import type { DevLoopConfig } from "./types.js"

const CONFIG_FILENAMES = ["dev-loop.config.yaml", "dev-loop.config.yml"]

export function loadConfig(projectRoot?: string): { config: DevLoopConfig; projectRoot: string } {
  const root = projectRoot ?? process.cwd()
  loadDotenv({ path: resolve(root, ".env") })

  let configPath: string | null = null
  for (const name of CONFIG_FILENAMES) {
    const candidate = resolve(root, name)
    if (existsSync(candidate)) {
      configPath = candidate
      break
    }
  }

  if (!configPath) {
    throw new Error(`No dev-loop config found in ${root}. Run 'npx dev-loop-mcp init' to create one.`)
  }

  const raw = readFileSync(configPath, "utf-8")
  const resolved = resolveEnvVars(raw)
  const config = parseYaml(resolved) as DevLoopConfig

  validate(config)

  return { config, projectRoot: root }
}

function resolveEnvVars(content: string): string {
  return content.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? "")
}

function validate(config: DevLoopConfig): void {
  if (!config.name) throw new Error("Config missing 'name'")
  if (!config.services || Object.keys(config.services).length === 0) {
    throw new Error("Config must declare at least one service")
  }
  for (const [name, svc] of Object.entries(config.services)) {
    if (svc.type !== "docker" && !svc.command) {
      throw new Error(`Service '${name}' is native but missing 'command'`)
    }
    if (svc.type === "docker" && !svc.container) {
      throw new Error(`Service '${name}' is docker but missing 'container'`)
    }
  }
}
