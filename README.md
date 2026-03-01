# dev-loop-mcp

Config-driven MCP server for managing local dev environments. Start/stop services, health checks, Tailscale remote preview, auto-configured database MCP — all from Claude Code.

## Quick Start

```bash
cd your-project
npx dev-loop-mcp init
```

This detects your stack (Next.js, FastAPI, Spring Boot, Docker, Postgres, MongoDB) and generates:
- `dev-loop.config.yaml` — service definitions
- `.mcp.json` — MCP server config for Claude Code

Then open Claude Code and use the `start`, `stop`, `get_status`, `get_urls`, `get_logs` tools.

## Config Example

```yaml
name: my-project

services:
  api:
    command: "cd api && uvicorn main:app --reload --host 0.0.0.0"
    port: 8000
    health:
      endpoint: /health

  web:
    command: "npm run dev -- --hostname 0.0.0.0"
    port: 3000
    health:
      endpoint: /

  db:
    type: docker
    container: postgres
    health:
      type: tcp
      port: 5432

docker:
  compose: ./docker-compose.yml

database:
  type: postgres
  uri: "postgresql://readonly:password@localhost:5432/mydb"

tailscale:
  enabled: true
```

## Custom Tools (Adapter)

For project-specific tools (auth tokens, DB seeding, etc.), create an adapter:

```typescript
// dev-loop.adapter.ts
import { defineAdapter } from 'dev-loop-mcp'

export default defineAdapter({
  tools: {
    get_test_token: {
      description: "Get a JWT for testing",
      requiredEnv: ["TEST_PASSWORD"],
      execute: async ({ services, env }) => {
        const res = await fetch(`${services.api.url}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "test@test.com", password: env.TEST_PASSWORD }),
        })
        return (await res.json()).token
      },
    },
  },
})
```

Add to config: `adapter: ./dev-loop.adapter.ts`

## Tools Provided

| Tool | Description |
|------|-------------|
| `start` | Start all or specific service |
| `stop` | Stop all services |
| `restart` | Restart specific service, infra, or all |
| `get_status` | Health status of all services |
| `get_urls` | Local + Tailscale URLs |
| `get_logs` | Recent logs for a service |
| Custom | Any tools defined in adapter |

## Health Check Types

- `http` (default) — GET request, expects 2xx
- `tcp` — TCP connection check
- `process` — alive if process is running

## Remote Preview (Tailscale)

With `tailscale.enabled: true`, `get_urls` returns Tailscale URLs accessible from any device on your network. Services must bind to `0.0.0.0`.

## Connectors

Connectors extend dev-loop-mcp with issue tracker integrations:
- `dev-loop-linear` — Linear agent workflows (coming soon)

## License

MIT
