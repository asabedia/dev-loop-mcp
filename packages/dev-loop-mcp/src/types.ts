export interface DevLoopConfig {
  name: string
  services: Record<string, ServiceConfig>
  docker?: DockerConfig
  database?: DatabaseConfig
  tailscale?: TailscaleConfig
  env?: Record<string, string>
  adapter?: string
}

export interface ServiceConfig {
  type?: "native" | "docker"
  command?: string
  port?: number
  container?: string
  health?: HealthCheckConfig
  env?: Record<string, string>
}

export interface HealthCheckConfig {
  type?: "http" | "tcp" | "process"
  endpoint?: string
  port?: number
}

export interface DockerConfig {
  compose?: string
  prefix?: string
}

export interface DatabaseConfig {
  type: "postgres" | "mongo"
  uri: string
}

export interface TailscaleConfig {
  enabled: boolean
}

export interface AdapterToolDefinition {
  description: string
  requiredEnv?: string[]
  execute: (ctx: ToolContext) => Promise<unknown>
}

export interface ToolContext {
  services: Record<string, { port: number; url: string; tailscaleUrl: string | null }>
  env: Record<string, string>
  exec: (command: string) => Promise<string>
}

export interface AdapterDefinition {
  tools?: Record<string, AdapterToolDefinition>
  hooks?: {
    afterStart?: (ctx: ToolContext) => Promise<void>
    beforeStop?: (ctx: ToolContext) => Promise<void>
  }
}
