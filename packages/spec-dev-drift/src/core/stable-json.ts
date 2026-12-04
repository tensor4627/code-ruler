/**
 * Deterministic JSON serialization with lexicographically sorted object keys,
 * `.toJSON()` support, strict valid-JSON output, and circular / unsupported-type guards.
 */
function serializeValue(value: unknown, seen: Set<object>, key: string): string | undefined {
  let current = value
  if (
    current !== null &&
    typeof current === 'object' &&
    'toJSON' in current &&
    typeof (current as { toJSON?: unknown }).toJSON === 'function'
  ) {
    current = (current as { toJSON: (k: string) => unknown }).toJSON(key)
  }

  if (current === undefined || typeof current === 'function' || typeof current === 'symbol') {
    return undefined
  }
  if (typeof current === 'bigint') {
    throw new TypeError('Cannot serialize BigInt in stableStringify.')
  }
  if (current === null || typeof current !== 'object') {
    return JSON.stringify(current)
  }

  if (
    current instanceof Number ||
    current instanceof String ||
    current instanceof Boolean
  ) {
    return JSON.stringify(current.valueOf())
  }

  if (seen.has(current)) {
    throw new TypeError('Cannot serialize circular object structure in stableStringify.')
  }

  seen.add(current)
  try {
    if (Array.isArray(current)) {
      const items: string[] = new Array(current.length)
      for (let i = 0; i < current.length; i += 1) {
        const rendered = serializeValue(current[i], seen, String(i))
        items[i] = rendered === undefined ? 'null' : rendered
      }
      return `[${items.join(',')}]`
    }

    const obj = current as Record<string, unknown>
    const keys = Object.keys(obj).sort()
    const parts: string[] = []
    for (const k of keys) {
      const rendered = serializeValue(obj[k], seen, k)
      if (rendered !== undefined) {
        parts.push(`${JSON.stringify(k)}:${rendered}`)
      }
    }
    return `{${parts.join(',')}}`
  } finally {
    seen.delete(current)
  }
}

export function stableStringify(value: unknown): string {
  const result = serializeValue(value, new Set<object>(), '')
  if (result === undefined) {
    throw new TypeError('Top-level value cannot be undefined, function, or symbol in stableStringify.')
  }
  return result
}
