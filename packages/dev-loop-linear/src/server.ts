import express from "express"
import type { LinearConfig } from "./config.js"
import { validateConfig, getWebhookUrl } from "./config.js"
import { verifyWebhookSignature, handleWebhookEvent } from "./webhook-handler.js"
import type { WorkflowEngine } from "@dev-loop/engine"

export function createWebhookServer(config: LinearConfig, engine: WorkflowEngine) {
  const app = express()

  // Health check
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      activeSessions: engine.listSessions().length,
      uptime: process.uptime(),
    })
  })

  // Webhook — raw body for HMAC verification, respond 200 immediately
  app.post(
    "/webhook",
    express.raw({ type: "application/json" }),
    async (req, res) => {
      const signature = req.headers["linear-signature"] as string
      const rawBody = req.body as Buffer

      if (signature && config.webhookSecret) {
        if (!verifyWebhookSignature(rawBody, signature, config.webhookSecret)) {
          console.error("[dev-loop-linear] Webhook signature verification failed")
          res.status(401).json({ error: "Invalid signature" })
          return
        }
      }

      let payload: unknown
      try {
        payload = JSON.parse(rawBody.toString())
      } catch {
        console.error("[dev-loop-linear] Failed to parse webhook payload")
        res.status(400).json({ error: "Invalid JSON" })
        return
      }

      // Respond immediately (Linear requires < 5s)
      res.status(200).json({ received: true })

      // Process async
      try {
        await handleWebhookEvent(payload as any, config, engine)
      } catch (err) {
        console.error("[dev-loop-linear] Error handling webhook:", err)
      }
    },
  )

  // Status
  app.get("/status", (_req, res) => {
    const sessions = engine.listSessions()
    res.json({
      activeSessions: sessions.map((s) => ({
        id: s.id,
        workflow: s.workflow,
        phase: s.phase,
        status: s.status,
        startedAt: s.startedAt,
      })),
      config: {
        hasAccessToken: !!config.accessToken,
        hasWebhookSecret: !!config.webhookSecret,
        webhookUrl: getWebhookUrl(config),
        port: config.port,
      },
    })
  })

  // Cancel session
  app.post("/cancel/:sessionId", (req, res) => {
    const { sessionId } = req.params
    engine.cancelSession(sessionId)
    res.json({ cancelled: true, sessionId })
  })

  return {
    app,
    start(): void {
      const errors = validateConfig(config)
      if (errors.length > 0) {
        console.error("[dev-loop-linear] Config errors:")
        errors.forEach((e) => console.error(`  - ${e}`))
        process.exit(1)
      }

      app.listen(config.port, config.host, () => {
        console.log(`[dev-loop-linear] Webhook server listening`)
        console.log(`  Webhook: http://${config.host}:${config.port}/webhook`)
        console.log(`  Health:  http://${config.host}:${config.port}/health`)
        console.log(`  Status:  http://${config.host}:${config.port}/status`)
        if (config.tailscaleHostname) {
          console.log(`  Tailscale: https://${config.tailscaleHostname}:${config.port}/webhook`)
        }
      })
    },
  }
}
