import type { JsonObject, ThreadCreditUsage } from '../domain/codex'

// Project only known numeric fields. Unexpected strings/objects may contain
// credentials or message text and must never be copied into diagnostic logs.
export function threadCreditUsageDiagnostic(response: unknown, usage: ThreadCreditUsage | null): JsonObject {
  const kind = (value: unknown): string => value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  const raw = response && typeof response === 'object' ? (response as JsonObject).threadUsage : undefined
  const fields = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as JsonObject : {}
  const amount = (name: string): JsonObject => {
    const value = fields[name]
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    return { kind: kind(value), value: Number.isFinite(number) ? number : null }
  }
  const source = usage?.nativeUsdMicros != null ? 'native' : usage?.usdMicros != null ? 'estimated' : 'unavailable'
  return {
    replyShape: kind(response),
    usageShape: kind(raw),
    fields: {
      estimatedUsageCreditsMicros: amount('estimatedUsageCreditsMicros'),
      estimatedUsageUsdMicros: amount('estimatedUsageUsdMicros'),
      nativeUsageUsdMicros: amount('nativeUsageUsdMicros'),
    },
    parsed: usage !== null,
    source,
    selectedUsdMicros: usage?.nativeUsdMicros ?? usage?.usdMicros ?? null,
    reason: source !== 'unavailable' ? 'dollars_available' : usage ? 'no_dollar_amount' : raw && typeof raw === 'object' && !Array.isArray(raw) ? 'no_valid_amounts' : 'no_thread_usage',
  }
}
