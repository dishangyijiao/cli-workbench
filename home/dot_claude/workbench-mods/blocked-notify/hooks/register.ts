import type { EngineInterface as Engine, Register } from 'claude-code'

import { isWaiting, projectDir, resetFrom, wording } from './limit'

// A session that stops on a usage limit has stopped: no hook fires in it. So this mod sits in the owner's own session and
// asks `claude agents --json` now and then. It runs from a timer, outside any hook chain, so it never holds up a turn.
const POLL_MS = 60_000
// Must exceed POLL_MS so an in-flight notification outlives at least one poll tick before its claim can expire.
const CLAIM_TTL_MS = Math.round(POLL_MS * 1.5)
const LIST_BUDGET_MS = 10_000
const TAIL_BUDGET_MS = 3_000
const TAIL_LINES = '20'
const KEY_PREFIX = 'notified:'
const LEGACY_KEY = 'notified'

type Row = { id?: unknown; kind?: unknown; state?: unknown; name?: unknown; cwd?: unknown; sessionId?: unknown }
// Stored under `notified:<id>`. A pending claim carries `until` (a timestamp from `$.clock.now()`); once the notification
// is delivered, `until` is cleared so the stop stays remembered until the session leaves that state or disappears.
type Entry = { state: string; until?: number }
type VersionedRead = { value: unknown; version: number }
type StoredRaw = { raw: unknown; version: number | undefined }
type StoredEntry = { entry: Entry | undefined; version: number | undefined }

const keyFor = (id: string): string => `${KEY_PREFIX}${id}`

const parseEntry = (raw: unknown): Entry | undefined => {
  if (raw === null || typeof raw !== 'object') return undefined
  const { state, until } = raw as { state?: unknown; until?: unknown }
  if (typeof state !== 'string') return undefined
  if (until !== undefined && (typeof until !== 'number' || !Number.isFinite(until))) return undefined
  return until === undefined ? { state } : { state, until }
}

const isVersionedRead = (raw: unknown): raw is VersionedRead =>
  raw !== null &&
  typeof raw === 'object' &&
  'version' in raw &&
  typeof (raw as { version?: unknown }).version === 'number' &&
  'value' in raw

const isCovered = (entry: Entry | undefined, state: string, now: number): boolean =>
  entry !== undefined && entry.state === state && (entry.until === undefined || now < entry.until)

// Feature-detect Claude Code >= 2.1.333 versioned store CAS (`get(key, { isVersioned: true })` -> `{ value, version }`).
// Older runtimes (<= 2.1.332) ignore the options argument and return the stored value directly, yielding `version: undefined`.
const readRaw = async ($: Engine, key: string): Promise<StoredRaw> => {
  const res: unknown = await $.store.get(key, ...([{ isVersioned: true }] as []))
  if (isVersionedRead(res)) return { raw: res.value, version: res.version }
  return { raw: res, version: undefined }
}

const readEntry = async ($: Engine, key: string): Promise<StoredEntry> => {
  const { raw, version } = await readRaw($, key)
  return { entry: parseEntry(raw), version }
}

const isCasRejected = (res: unknown): boolean =>
  res === false || (res !== null && typeof res === 'object' && (res as { ok?: unknown }).ok === false)

const setKey = async ($: Engine, key: string, value: Entry, ifVersion: number | undefined): Promise<boolean> => {
  const res: unknown =
    ifVersion !== undefined
      ? await $.store.set(key, value, ...([{ ifVersion }] as []))
      : await $.store.set(key, value)
  return !isCasRejected(res)
}

const deleteKey = async ($: Engine, key: string, ifVersion: number | undefined): Promise<void> => {
  if (ifVersion !== undefined) await $.store.delete(key, ...([{ ifVersion }] as []))
  else await $.store.delete(key)
}

// The list of background sessions, or undefined when `claude` fails or answers something else: then nothing changes.
const background = async ($: Engine): Promise<Row[] | undefined> => {
  try {
    const out = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: LIST_BUDGET_MS })
    if (out.exitCode !== 0) return undefined
    const rows: unknown = JSON.parse(out.stdout)
    if (!Array.isArray(rows)) return undefined
    return rows.filter((r): r is Row => r !== null && typeof r === 'object' && r.kind === 'background')
  } catch {
    return undefined
  }
}

// The end of the session's transcript, or '' when it cannot be read: the notification then lacks the reset time, no more.
const transcriptTail = async ($: Engine, row: Row): Promise<string> => {
  try {
    if (typeof row.cwd !== 'string' || typeof row.sessionId !== 'string') return ''
    const root = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${await $.env.get('HOME')}/.claude`
    const path = `${root}/projects/${projectDir(row.cwd)}/${row.sessionId}.jsonl`
    const out = await $.process.run(['tail', '-n', TAIL_LINES, path], { timeoutMs: TAIL_BUDGET_MS })
    return out.exitCode === 0 ? out.stdout : ''
  } catch {
    return ''
  }
}

// Migrate the legacy aggregate `notified` map into per-session keys so already-waiting sessions are not re-announced
// on upgrade, then delete the legacy key so it is never orphaned.
const migrateLegacy = async ($: Engine, keep: Set<string>): Promise<void> => {
  try {
    const { raw, version } = await readRaw($, LEGACY_KEY)
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [id, state] of Object.entries(raw as Record<string, unknown>)) {
        if (!keep.has(id) || typeof state !== 'string') continue
        const key = keyFor(id)
        try {
          const existing = await readEntry($, key)
          if (existing.entry === undefined) await setKey($, key, { state }, existing.version)
        } catch {
          // Another window may have raced to seed this key; ignore and continue.
        }
      }
    }
    await deleteKey($, LEGACY_KEY, version)
  } catch {
    // Migration will be retried on the next poll if the store failed.
  }
}

// Promote a pending claim to a confirmed record once the notification was sent. Only touches this session's own key,
// and only if the same pending claim is still in place (guarded by `ifVersion` when the runtime supports store CAS).
const confirm = async ($: Engine, key: string, state: string, until: number): Promise<void> => {
  try {
    const { entry: current, version } = await readEntry($, key)
    if (current?.state !== state || current.until !== until) return
    await setKey($, key, { state }, version)
  } catch {
    // The pending lease expires on its own; at worst one retry occurs (at-least-once delivery).
  }
}

// Take back a pending claim that did not end in a notification. Because each session owns its own store key, deleting
// one key never overwrites another session recorded concurrently. When the runtime supports store CAS, `ifVersion` also
// prevents deleting a newer claim for the same session. If this store call fails, or the window closes before it runs,
// the pending lease expires after CLAIM_TTL_MS and a later poll retries.
const giveBack = async ($: Engine, key: string, state: string, until: number): Promise<void> => {
  try {
    const { entry: current, version } = await readEntry($, key)
    if (current?.state !== state || current.until !== until) return
    await deleteKey($, key, version)
  } catch {
    // The pending lease expires after CLAIM_TTL_MS, so a later poll retries.
  }
}

// What was announced lives in the shared `$.store`, one key per session (`notified:<id>`), so windows do not clobber
// each other's sessions and gone or active sessions are removed via `$.store.keys` / `$.store.delete`.
//
// A new stop is claimed with a short-lived pending lease (`until`) before the slow work (reading the transcript, sending
// the notification), then confirmed on delivery or given back on failure. On Claude Code >= 2.1.333, versioned CAS
// (`isVersioned` / `ifVersion`) makes claim, confirm, give-back and cleanup atomic per key; on <= 2.1.332 it falls back
// cleanly to unversioned per-key operations with the same pending lease.
const poll = async ($: Engine, guard: { active: boolean }): Promise<void> => {
  if (guard.active) return
  guard.active = true
  try {
    const rows = await background($)
    if (rows === undefined) return
    const keep = new Set<string>()
    const waiting: { id: string; state: string; row: Row }[] = []

    for (const row of rows) {
      if (typeof row.id !== 'string') continue
      // A row we cannot read the state of says nothing: keep what we knew about it, so it is not announced again later.
      if (typeof row.state !== 'string') {
        keep.add(row.id)
        continue
      }
      if (!isWaiting(row.state)) continue
      keep.add(row.id)
      waiting.push({ id: row.id, state: row.state, row })
    }

    const keys = await $.store.keys()
    if (keys.includes(LEGACY_KEY)) await migrateLegacy($, keep)

    for (const key of keys) {
      if (!key.startsWith(KEY_PREFIX)) continue
      if (!keep.has(key.slice(KEY_PREFIX.length))) {
        try {
          const { version } = await readRaw($, key)
          await deleteKey($, key, version)
        } catch {
          // A failed cleanup (or CAS mismatch against a concurrent claim) will be revisited on the next poll.
        }
      }
    }

    const fresh: { id: string; state: string; row: Row; key: string; until: number }[] = []
    for (const w of waiting) {
      const key = keyFor(w.id)
      try {
        const now = await $.clock.now()
        const { entry: current, version } = await readEntry($, key)
        if (isCovered(current, w.state, now)) continue
        const until = now + CLAIM_TTL_MS
        if (await setKey($, key, { state: w.state, until }, version)) {
          fresh.push({ ...w, key, until })
        }
      } catch {
        // A store error or CAS conflict on one session must not drop notifications for sessions already claimed.
      }
    }

    for (const f of fresh) {
      let sent = false
      try {
        const name = typeof f.row.name === 'string' && f.row.name !== '' ? f.row.name : f.id
        const text = wording(name, f.state, resetFrom(await transcriptTail($, f.row)))
        sent = (await $.ui.notify(text, { title: 'Claude Code' })).isSent
      } catch {
        // A notifier that throws is the same as nobody to tell, and must not hold up the sessions after this one.
      }
      // Nobody to tell (no terminal, notifications off, a failure): give the claim back, so the next poll tries again.
      if (sent) await confirm($, f.key, f.state, f.until)
      else await giveBack($, f.key, f.state, f.until)
    }
  } catch {
    // A failed poll costs one minute: the next one looks again.
  } finally {
    guard.active = false
  }
}

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined
  const guard = { active: false }
  on('session.start', async ($, e, next) => {
    // Hot reload and resumed sessions fire it again; one timer is enough.
    if (timer === undefined) {
      timer = $.clock.every(POLL_MS, () => void poll($, guard))
      $.clock.after(0, () => void poll($, guard))
    }
    return next(e)
  })
}
