import { config as loadDotenv } from "dotenv"
import { resolve } from "node:path"

export interface LinearConfig {
  clientId: string
  clientSecret: string
  webhookSecret: string
  accessToken: string
  tailscaleHostname?: string
  port: number
  host: string
  projectDir: string
}

export function loadLinearConfig(projectRoot?: string): LinearConfig {
  const root = projectRoot ?? process.cwd()
  loadDotenv({ path: resolve(root, ".env") })

  return {
    clientId: process.env.LINEAR_CLIENT_ID ?? "",
    clientSecret: process.env.LINEAR_CLIENT_SECRET ?? "",
    webhookSecret: process.env.LINEAR_WEBHOOK_SECRET ?? "",
    accessToken: process.env.LINEAR_ACCESS_TOKEN ?? "",
    tailscaleHostname: process.env.TAILSCALE_HOSTNAME,
    port: parseInt(process.env.PORT ?? "3939", 10),
    host: process.env.HOST ?? "0.0.0.0",
    projectDir: root,
  }
}

export function validateConfig(config: LinearConfig): string[] {
  const errors: string[] = []
  if (!config.clientId) errors.push("LINEAR_CLIENT_ID required")
  if (!config.clientSecret) errors.push("LINEAR_CLIENT_SECRET required")
  if (!config.webhookSecret) errors.push("LINEAR_WEBHOOK_SECRET required")
  if (!config.accessToken) errors.push("LINEAR_ACCESS_TOKEN required — run: npx @dev-loop/linear oauth")
  return errors
}

export function getWebhookUrl(config: LinearConfig): string {
  if (config.tailscaleHostname) {
    return `https://${config.tailscaleHostname}:${config.port}/webhook`
  }
  return `http://localhost:${config.port}/webhook`
}
