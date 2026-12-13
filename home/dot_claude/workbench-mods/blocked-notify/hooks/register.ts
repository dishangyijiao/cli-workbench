import type { EngineInterface as Engine, Register } from 'claude-code'

import { isWaiting, projectDir, resetFrom, wording } from './limit'

// A session that stops on a usage limit has stopped: no hook fires in it. So this mod sits in the owner's own session and
// asks `claude agents --json` now and then. It runs from a timer, outside any hook chain, so it never holds up a turn.
const POLL_MS = 60_000
const CLAIM_TTL_MS = 90_000
const LIST_BUDGET_MS = 10_000
const TAIL_BUDGET_MS = 3_000
const TAIL_LINES = '20'
const KEY_PREFIX = 'notified:'

type Row = { id?: unknown; kind?: unknown; state?: unknown; name?: unknown; cwd?: unknown; sessionId?: unknown }
// Stored under `notified:<id>`. A pending claim carries `until` (a timestamp from `$.clock.now()`); once the notification
// is delivered, `until` is cleared so the stop stays remembered until the session leaves that state or disappears.
type Entry = { state: string; until?: number }

const keyFor = (id: string): string => `${KEY_PREFIX}${id}`

const parseEntry = (raw: unknown): Entry | undefined => {
  if (raw === null || typeof raw !== 'object') return undefined
  const { state, until } = raw as { state?: unknown; until?: unknown }
  if (typeof state !== 'string') return undefined
  if (until !== undefined && typeof until !== 'number') return undefined
  return until === undefined ? { state } : { state, until }
}

const isCovered = (entry: Entry | undefined, state: string, now: number): boolean =>
  entry !== undefined && entry.state === state && (entry.until === undefined || now < entry.until)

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

// Promote a pending claim to a confirmed record once the notification was sent. Only touches this session's own key,
// and only if the same pending claim is still in place.
const confirm = async ($: Engine, key: string, state: string, until: number): Promise<void> => {
  try {
    const current = parseEntry(await $.store.get(key))
    if (current?.state !== state || current.until !== until) return
    await $.store.set(key, { state })
  } catch {
    // The pending lease expires on its own; at worst one retry occurs.
  }
}

// Take back a pending claim that did not end in a notification. Because each session owns its own store key, deleting
// one key never overwrites another session recorded concurrently. If this store call also fails, or the window closes
// before it runs, the pending lease expires after CLAIM_TTL_MS and a later poll retries.
const giveBack = async ($: Engine, key: string, state: string, until: number): Promise<void> => {
  try {
    const current = parseEntry(await $.store.get(key))
    if (current?.state !== state || current.until !== until) return
    await $.store.delete(key)
  } catch {
    // The pending lease expires after CLAIM_TTL_MS, so a later poll retries.
  }
}

// What was announced lives in the shared `$.store`, one key per session (`notified:<id>`), so windows do not clobber
// each other's sessions and gone or active sessions are removed via `$.store.keys` / `$.store.delete`.
//
// A new stop is claimed with a short-lived pending lease (`until`) before the slow work (reading the transcript, sending
// the notification), then confirmed on delivery or given back on failure. `$.store` still has no compare-and-set, so two
// windows polling the same session in the exact same instant (between `store.get` and `store.set`) could still both
// announce that stop once.
const poll = async ($: Engine): Promise<void> => {
  try {
    const rows = await background($)
    if (rows === undefined) return
    const now = await $.clock.now()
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

    for (const key of await $.store.keys()) {
      if (!key.startsWith(KEY_PREFIX)) continue
      if (!keep.has(key.slice(KEY_PREFIX.length))) {
        try {
          await $.store.delete(key)
        } catch {
          // A failed cleanup will be retried on the next poll.
        }
      }
    }

    const fresh: { id: string; state: string; row: Row; key: string; until: number }[] = []
    for (const w of waiting) {
      const key = keyFor(w.id)
      const current = parseEntry(await $.store.get(key))
      if (isCovered(current, w.state, now)) continue
      const until = now + CLAIM_TTL_MS
      await $.store.set(key, { state: w.state, until })
      fresh.push({ ...w, key, until })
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
  }
}

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined
  on('session.start', async ($, e, next) => {
    // Hot reload and resumed sessions fire it again; one timer is enough.
    if (timer === undefined) {
      timer = $.clock.every(POLL_MS, () => void poll($))
      $.clock.after(0, () => void poll($))
    }
    return next(e)
  })
}
