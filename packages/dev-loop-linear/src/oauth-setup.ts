import express from "express"
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"

const REDIRECT_PORT = 3940
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth/callback`
const SCOPES = "app:assignable,app:mentionable,read,write,issues:create,comments:create"

function updateEnvFile(envPath: string, key: string, value: string): void {
  let content = ""
  if (existsSync(envPath)) {
    content = readFileSync(envPath, "utf-8")
  }

  const regex = new RegExp(`^${key}=.*$`, "m")
  if (regex.test(content)) {
    content = content.replace(regex, `${key}=${value}`)
  } else {
    content += `\n${key}=${value}\n`
  }

  writeFileSync(envPath, content)
}

async function clientCredentialsFlow(
  clientId: string,
  clientSecret: string,
  envPath: string,
): Promise<void> {
  console.log("[dev-loop-linear] Using client credentials flow...")

  const tokenResponse = await fetch("https://api.linear.app/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: SCOPES,
      actor: "app",
    }),
  })

  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text()
    throw new Error(`Token request failed: ${tokenResponse.status} ${errorText}`)
  }

  const tokenData = (await tokenResponse.json()) as {
    access_token: string
    token_type: string
    expires_in?: number
  }

  updateEnvFile(envPath, "LINEAR_ACCESS_TOKEN", tokenData.access_token)

  console.log("[dev-loop-linear] Access token saved to .env")
  console.log(`  Token type: ${tokenData.token_type}`)
  if (tokenData.expires_in) {
    console.log(`  Expires in: ${Math.round(tokenData.expires_in / 3600)} hours`)
  }
}

async function authorizationCodeFlow(
  clientId: string,
  clientSecret: string,
  envPath: string,
): Promise<void> {
  console.log("[dev-loop-linear] Starting authorization code flow...")

  const state = Math.random().toString(36).substring(7)

  const authUrl = new URL("https://linear.app/oauth/authorize")
  authUrl.searchParams.set("client_id", clientId)
  authUrl.searchParams.set("response_type", "code")
  authUrl.searchParams.set("scope", SCOPES)
  authUrl.searchParams.set("actor", "app")
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI)
  authUrl.searchParams.set("state", state)

  const app = express()

  const server = app.listen(REDIRECT_PORT, () => {
    console.log(`[dev-loop-linear] OAuth callback on port ${REDIRECT_PORT}`)
  })

  // Open browser
  try {
    const open = (await import("open")).default
    await open(authUrl.toString())
    console.log("[dev-loop-linear] Browser opened for authorization")
  } catch {
    console.log(`\nOpen this URL in your browser:\n  ${authUrl.toString()}\n`)
  }

  return new Promise<void>((resolvePromise, rejectPromise) => {
    app.get("/oauth/callback", async (req, res) => {
      const { code, error } = req.query

      if (error) {
        res.send("<h1>OAuth Error</h1><p>Authorization denied.</p>")
        server.close()
        rejectPromise(new Error(`OAuth error: ${error}`))
        return
      }

      if (!code) {
        res.send("<h1>Error</h1><p>No authorization code received.</p>")
        return
      }

      try {
        const tokenResponse = await fetch("https://api.linear.app/oauth/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: code as string,
            redirect_uri: REDIRECT_URI,
            client_id: clientId,
            client_secret: clientSecret,
          }),
        })

        if (!tokenResponse.ok) {
          const errorText = await tokenResponse.text()
          throw new Error(`Token exchange failed: ${tokenResponse.status} ${errorText}`)
        }

        const tokenData = (await tokenResponse.json()) as {
          access_token: string
          token_type: string
          expires_in?: number
        }

        updateEnvFile(envPath, "LINEAR_ACCESS_TOKEN", tokenData.access_token)

        console.log("[dev-loop-linear] Access token saved to .env")

        res.send(`
          <html>
            <body style="font-family: system-ui; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #0a0a0a; color: #fff;">
              <div style="text-align: center;">
                <h1>Authorized</h1>
                <p>Access token saved. You can close this window.</p>
              </div>
            </body>
          </html>
        `)

        setTimeout(() => {
          server.close()
          resolvePromise()
        }, 1000)
      } catch (err) {
        res.send("<h1>Error</h1><p>Failed to exchange authorization code.</p>")
        server.close()
        rejectPromise(err)
      }
    })
  })
}

export async function runOAuthSetup(
  browserMode: boolean,
  projectRoot?: string,
): Promise<void> {
  const root = projectRoot ?? process.cwd()
  const envPath = resolve(root, ".env")

  // Load existing .env to get client credentials
  const { config: loadDotenv } = await import("dotenv")
  loadDotenv({ path: envPath })

  const clientId = process.env.LINEAR_CLIENT_ID ?? ""
  const clientSecret = process.env.LINEAR_CLIENT_SECRET ?? ""

  if (!clientId || !clientSecret) {
    console.error(`
[dev-loop-linear] OAuth setup requires LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET in .env

  1. Go to https://linear.app/settings/api/applications
  2. Create an OAuth application
  3. Enable "Client credentials" and "Webhooks"
  4. Set redirect URI to: http://localhost:${REDIRECT_PORT}/oauth/callback
  5. Add to .env:
     LINEAR_CLIENT_ID=your_client_id
     LINEAR_CLIENT_SECRET=your_client_secret
     LINEAR_WEBHOOK_SECRET=your_webhook_signing_secret
`)
    throw new Error("Missing LINEAR_CLIENT_ID or LINEAR_CLIENT_SECRET")
  }

  if (browserMode) {
    await authorizationCodeFlow(clientId, clientSecret, envPath)
  } else {
    await clientCredentialsFlow(clientId, clientSecret, envPath)
  }
}
