import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { stringify as yamlStringify } from "yaml"
import { buildDbMcpEntry } from "./db-mcp.js"
import type { DevLoopConfig, ServiceConfig } from "./types.js"

interface DetectedService {
  name: string
  config: ServiceConfig
}

export async function runInit(projectRoot: string): Promise<void> {
  console.log(`Initializing dev-loop-mcp in ${projectRoot}...\n`)

  const projectName = projectRoot.split("/").pop() ?? "project"
  const detected: DetectedService[] = []
  let dbType: "postgres" | "mongo" | null = null
  let dbUri: string | null = null
  let hasDockerCompose = false

  // Detect docker-compose
  const composePath = resolve(projectRoot, "docker-compose.yml")
  if (existsSync(composePath)) {
    hasDockerCompose = true
    const compose = readFileSync(composePath, "utf-8")
    console.log("  Detected: docker-compose.yml")

    if (compose.includes("mongo")) {
      dbType = "mongo"
      const mongoPort = compose.match(/(\d+):27017/)?.[1] ?? "27017"
      dbUri = `mongodb://localhost:${mongoPort}/${projectName}`
      detected.push({
        name: "mongo",
        config: {
          type: "docker",
          container: "mongo",
          health: { type: "tcp", port: parseInt(mongoPort) },
        },
      })
      console.log(`  Detected: MongoDB (port ${mongoPort})`)
    }
    if (compose.includes("postgres")) {
      dbType = "postgres"
      const pgPort = compose.match(/(\d+):5432/)?.[1] ?? "5432"
      dbUri = `postgresql://localhost:${pgPort}/${projectName}`
      detected.push({
        name: "postgres",
        config: {
          type: "docker",
          container: "postgres",
          health: { type: "tcp", port: parseInt(pgPort) },
        },
      })
      console.log(`  Detected: PostgreSQL (port ${pgPort})`)
    }
  }

  // Detect backend
  const requirementsTxt = resolve(projectRoot, "api/requirements.txt")
  const requirementsRoot = resolve(projectRoot, "requirements.txt")
  const gradleBuild = resolve(projectRoot, "backend/build.gradle.kts")
  const gradleRoot = resolve(projectRoot, "build.gradle.kts")

  if (existsSync(requirementsTxt)) {
    const reqs = readFileSync(requirementsTxt, "utf-8")
    if (reqs.includes("fastapi")) {
      detected.push({
        name: "api",
        config: {
          command: "cd api && uvicorn main:app --reload --host 0.0.0.0",
          port: 8000,
          health: { endpoint: "/docs" },
        },
      })
      console.log("  Detected: FastAPI backend (api/)")
    }
  } else if (existsSync(requirementsRoot)) {
    const reqs = readFileSync(requirementsRoot, "utf-8")
    if (reqs.includes("fastapi")) {
      detected.push({
        name: "api",
        config: {
          command: "uvicorn main:app --reload --host 0.0.0.0",
          port: 8000,
          health: { endpoint: "/docs" },
        },
      })
      console.log("  Detected: FastAPI backend")
    }
  } else if (existsSync(gradleBuild)) {
    detected.push({
      name: "backend",
      config: {
        command: "cd backend && ./gradlew bootRun",
        port: 8080,
        health: { endpoint: "/actuator/health" },
        env: { SERVER_ADDRESS: "0.0.0.0" },
      },
    })
    console.log("  Detected: Spring Boot backend (backend/)")
  } else if (existsSync(gradleRoot)) {
    detected.push({
      name: "backend",
      config: {
        command: "./gradlew bootRun",
        port: 8080,
        health: { endpoint: "/actuator/health" },
        env: { SERVER_ADDRESS: "0.0.0.0" },
      },
    })
    console.log("  Detected: Spring Boot backend")
  }

  // Detect frontend
  const pkgJsonPath = resolve(projectRoot, "package.json")
  const frontendPkgJson = resolve(projectRoot, "frontend/package.json")

  if (existsSync(frontendPkgJson)) {
    const pkg = JSON.parse(readFileSync(frontendPkgJson, "utf-8"))
    if (pkg.dependencies?.next) {
      detected.push({
        name: "frontend",
        config: {
          command: "cd frontend && npm run dev -- --hostname 0.0.0.0",
          port: 3000,
          health: { endpoint: "/" },
        },
      })
      console.log("  Detected: Next.js frontend (frontend/)")
    }
  } else if (existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf-8"))
    if (pkg.dependencies?.next) {
      detected.push({
        name: "web",
        config: {
          command: "npm run dev -- --hostname 0.0.0.0",
          port: 3000,
          health: { endpoint: "/" },
        },
      })
      console.log("  Detected: Next.js frontend")
    }
  }

  if (detected.length === 0) {
    console.log("  No services detected. Creating minimal config template.")
  }

  // Build config
  const services: Record<string, ServiceConfig> = {}
  for (const svc of detected) {
    services[svc.name] = svc.config
  }

  const config: DevLoopConfig = {
    name: projectName,
    services,
    ...(hasDockerCompose && {
      docker: { compose: "./docker-compose.yml" },
    }),
    ...(dbType && dbUri && {
      database: { type: dbType, uri: dbUri },
    }),
    tailscale: { enabled: true },
  }

  // Write config
  const configPath = resolve(projectRoot, "dev-loop.config.yaml")
  writeFileSync(configPath, yamlStringify(config))
  console.log(`\n  Created: dev-loop.config.yaml`)

  // Update .mcp.json
  const mcpPath = resolve(projectRoot, ".mcp.json")
  let mcpConfig: any = {}
  if (existsSync(mcpPath)) {
    mcpConfig = JSON.parse(readFileSync(mcpPath, "utf-8"))
  }
  if (!mcpConfig.mcpServers) mcpConfig.mcpServers = {}

  mcpConfig.mcpServers.dev = {
    command: "npx",
    args: ["dev-loop-mcp"],
  }

  if (dbType && dbUri) {
    const dbEntry = buildDbMcpEntry({ type: dbType, uri: dbUri })
    if (dbEntry) {
      mcpConfig.mcpServers[dbType] = dbEntry
    }
  }

  writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2) + "\n")
  console.log(`  Updated: .mcp.json`)

  // Add .dev-loop/ to .gitignore if not already there
  const gitignorePath = resolve(projectRoot, ".gitignore")
  if (existsSync(gitignorePath)) {
    const gitignore = readFileSync(gitignorePath, "utf-8")
    if (!gitignore.includes(".dev-loop/")) {
      writeFileSync(gitignorePath, gitignore.trimEnd() + "\n.dev-loop/\n")
      console.log(`  Updated: .gitignore (added .dev-loop/)`)
    }
  }

  console.log(`\nDone! Open Claude Code in this project to use dev-loop-mcp.`)
  console.log(`Edit dev-loop.config.yaml to customize services, ports, and health checks.`)
}
