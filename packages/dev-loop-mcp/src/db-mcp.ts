import type { DatabaseConfig } from "./types.js"

interface McpEntry {
  command: string
  args: string[]
}

export function buildDbMcpEntry(db: DatabaseConfig): McpEntry | null {
  switch (db.type) {
    case "postgres":
      return {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres", db.uri],
      }
    case "mongo":
      return {
        command: "npx",
        args: ["-y", "mcp-mongo-server", db.uri],
      }
    default:
      return null
  }
}
