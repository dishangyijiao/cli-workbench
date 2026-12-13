// Pure helpers for `blocked-notify`'s per-session `$.store` records and Claude Code >= 2.1.333 versioned CAS results.

export type Entry = { state: string; until?: number }
export type VersionedRead = { value: unknown; version: number }

export const parseEntry = (raw: unknown): Entry | undefined => {
  if (raw === null || typeof raw !== 'object') return undefined
  const { state, until } = raw as { state?: unknown; until?: unknown }
  if (typeof state !== 'string') return undefined
  if (until !== undefined && (typeof until !== 'number' || !Number.isFinite(until))) return undefined
  return until === undefined ? { state } : { state, until }
}

export const isVersionedRead = (raw: unknown): raw is VersionedRead =>
  raw !== null &&
  typeof raw === 'object' &&
  'version' in raw &&
  typeof (raw as { version?: unknown }).version === 'number' &&
  'value' in raw

export const isCovered = (entry: Entry | undefined, state: string, now: number): boolean =>
  entry !== undefined && entry.state === state && (entry.until === undefined || now < entry.until)

// Claude Code >= 2.1.333 `$.store.set(..., { ifVersion })` returns `{ isSet: boolean, version: number }` without throwing.
export const isCasRejected = (res: unknown): boolean =>
  res === false ||
  (res !== null &&
    typeof res === 'object' &&
    ((res as { isSet?: unknown }).isSet === false || (res as { ok?: unknown }).ok === false))
