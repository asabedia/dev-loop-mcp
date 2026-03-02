export interface ApprovalResult {
  approved: boolean
  feedback?: string
  extraInstructions?: string
}

const APPROVAL_PATTERNS = [
  /^approv/i,
  /^lgtm/i,
  /^ship\s*it/i,
  /^looks?\s*good/i,
  /^go\s*ahead/i,
  /^yes/i,
  /^👍/,
  /^✅/,
  /^🚀/,
]

const REJECTION_PATTERNS = [
  /^reject/i,
  /^cancel/i,
  /^stop/i,
  /^abort/i,
  /^no\b/i,
]

interface PendingApproval {
  resolve: (r: ApprovalResult) => void
  reject: (e: Error) => void
  timeoutId: ReturnType<typeof setTimeout>
}

export class ApprovalGate {
  private pending = new Map<string, PendingApproval>()

  async wait(key: string, timeoutMs = 900_000): Promise<ApprovalResult> {
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.pending.delete(key)
        reject(new Error(`Approval timed out after ${timeoutMs / 1000}s`))
      }, timeoutMs)
      this.pending.set(key, { resolve, reject, timeoutId })
    })
  }

  resolve(key: string, message: string): boolean {
    const p = this.pending.get(key)
    if (!p) return false
    clearTimeout(p.timeoutId)
    this.pending.delete(key)
    p.resolve(parseApprovalMessage(message))
    return true
  }

  cancel(key: string): boolean {
    const p = this.pending.get(key)
    if (!p) return false
    clearTimeout(p.timeoutId)
    this.pending.delete(key)
    p.reject(new Error("Cancelled"))
    return true
  }

  hasPending(key: string): boolean {
    return this.pending.has(key)
  }
}

export function parseApprovalMessage(message: string): ApprovalResult {
  const trimmed = message.trim()

  if (REJECTION_PATTERNS.some((p) => p.test(trimmed))) {
    return { approved: false, feedback: trimmed }
  }

  if (APPROVAL_PATTERNS.some((p) => p.test(trimmed))) {
    const butMatch = trimmed.match(
      /^(?:approv\w*|lgtm|ship\s*it|looks?\s*good|go\s*ahead|yes)\s+but\s+(.+)/is,
    )
    return {
      approved: true,
      extraInstructions: butMatch?.[1]?.trim() || undefined,
    }
  }

  // Anything else is revision feedback
  return { approved: false, feedback: trimmed }
}
