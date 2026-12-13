import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { On } from 'claude-code'

const HOME = '/u/me'
const POLL_MS = 60_000

type Row = { id: string; kind?: string; state?: string; name?: string; cwd?: string; sessionId?: string }
type Ran = { exitCode: number; stdout?: string }

type World = {
  rows: () => Row[] | string
  claude?: () => Ran
  transcripts?: Record<string, string>
  tailFails?: boolean
  sent?: () => boolean
  store?: Record<string, unknown>
  onStoreGet?: (key: string, store: Record<string, unknown>) => void
  failStoreDelete?: () => boolean
  failStoreSet?: (key: string) => boolean
  throwOnce?: boolean // the first notification throws instead of answering
  whileSending?: () => Promise<void> // runs while a notification is being sent: another window can poll meanwhile
}

const bg = (id: string, state: string, name = `job-${id}`): Row => ({
  id,
  kind: 'background',
  state,
  name,
  cwd: '/work/proj',
  sessionId: `${id}-full`,
})

const limitLine = (text: string) => JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text }] } })

// Stands in for the engine: the environment, the store, the clock, `claude agents --json`, `tail` and the notification.
const world = (on: On, w: World) => {
  const seen = { runs: [] as (readonly string[])[], notes: [] as { text: string; title?: string }[], told: [] as string[] }
  let threw = false
  const store: Record<string, unknown> = { ...(w.store ?? {}) }
  mock.env(on, { HOME })
  if (w.onStoreGet || w.failStoreDelete || w.failStoreSet) {
    on('store.get', (_$, e) => {
      const value = Object.prototype.hasOwnProperty.call(store, e.key) ? structuredClone(store[e.key]) : undefined
      w.onStoreGet?.(e.key, store)
      return { value }
    })
    on('store.set', (_$, e) => {
      if (w.failStoreSet?.(e.key)) throw new Error('store.set failed')
      store[e.key] = structuredClone(e.value)
      return { value: undefined }
    })
    on('store.delete', (_$, e) => {
      if (w.failStoreDelete?.()) throw new Error('store.delete failed')
      delete store[e.key]
      return { value: undefined }
    })
    on('store.keys', () => ({ value: Object.keys(store) }))
  } else {
    mock.store(on, store)
  }
  const clock: MockClock = mock.clock(on)
  on('process.run', (_$, e) => {
    seen.runs.push(e.argv)
    let r: Ran = { exitCode: 0 }
    let stdout = ''
    if (e.argv[0] === 'claude') {
      r = w.claude?.() ?? { exitCode: 0 }
      const rows = w.rows()
      stdout = r.stdout ?? (typeof rows === 'string' ? rows : JSON.stringify(rows))
    } else if (e.argv[0] === 'tail') {
      if (w.tailFails) return { value: { exitCode: 1, stdout: '', stderr: 'no such file', isStdoutTruncated: false, isStderrTruncated: false } }
      stdout = w.transcripts?.[e.argv[e.argv.length - 1]] ?? ''
    }
    return { value: { exitCode: r.exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.notify', async (_$, e) => {
    seen.notes.push({ text: e.text, title: e.title })
    await w.whileSending?.()
    if (w.throwOnce && !threw) {
      threw = true
      throw new Error('the notifier broke')
    }
    seen.told.push(e.text)
    return { value: (w.sent?.() ?? true) ? { isSent: true as const, channel: 'ghostty' as const } : { isSent: false as const, reason: 'no-surface' as const } }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  return { ...seen, clock, store }
}

const start = async ($: Engine, clock: MockClock) => {
  await $.session.start({ cwd: '/work/proj', surface: 'terminal', isInteractive: true } as never)
  await clock.settle()
}

test('a blocked background session is announced once, by name, and not again on the next polls', async ($, on) => {
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'backend-fix')] })

  await start($, seen.clock)
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes.map(n => n.text)).toEqual(['backend-fix is blocked'])
})

test('needs_input and waiting are announced too, each once', async ($, on) => {
  const seen = world(on, { rows: () => [bg('a1', 'needs_input', 'one'), bg('b2', 'waiting', 'two')] })

  await start($, seen.clock)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes.map(n => n.text).sort()).toEqual(['one needs your input', 'two is waiting for you'])
})

test('working sessions, idle ones and interactive ones are never announced', async ($, on) => {
  const seen = world(on, {
    rows: () => [bg('a1', 'working'), bg('b2', 'idle'), { id: 'c3', kind: 'interactive', state: 'blocked', name: 'mine' }],
  })

  await start($, seen.clock)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toEqual([])
})

test('a session that is active again and blocks again is announced again', async ($, on) => {
  let state = 'blocked'
  const seen = world(on, { rows: () => [bg('a1', state, 'job')] })

  await start($, seen.clock)
  state = 'working'
  await seen.clock.advance(POLL_MS)
  state = 'blocked'
  await seen.clock.advance(POLL_MS)

  expect(seen.notes.map(n => n.text)).toEqual(['job is blocked', 'job is blocked'])
})

test('a change from one waiting state to another is a new state and is announced', async ($, on) => {
  let state = 'blocked'
  const seen = world(on, { rows: () => [bg('a1', state, 'job')] })

  await start($, seen.clock)
  state = 'needs_input'
  await seen.clock.advance(POLL_MS)

  expect(seen.notes.map(n => n.text)).toEqual(['job is blocked', 'job needs your input'])
})

test('a usage limit hit adds the reset time read from the end of the transcript', async ($, on) => {
  const path = `${HOME}/.claude/projects/-work-proj/a1-full.jsonl`
  const seen = world(on, {
    rows: () => [bg('a1', 'blocked', 'job')],
    transcripts: { [path]: limitLine("You've hit your session limit · resets 8:20pm (Asia/Tokyo)") },
  })

  await start($, seen.clock)

  expect(seen.notes.map(n => n.text)).toEqual(['job hit the session limit, resets 8:20pm (Asia/Tokyo)'])
  const tail = seen.runs.find(argv => argv[0] === 'tail')
  expect(tail?.[tail.length - 1]).toBe(path)
})

test('a transcript that cannot be read still gets the plain notification', async ($, on) => {
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'job')], tailFails: true })

  await start($, seen.clock)

  expect(seen.notes.map(n => n.text)).toEqual(['job is blocked'])
})

test('a failing `claude agents`, bad JSON or a non-list leaves everything quiet', async ($, on) => {
  let mode = 0
  const seen = world(on, {
    rows: () => [bg('a1', 'blocked')],
    claude: () => (mode === 0 ? { exitCode: 1, stdout: JSON.stringify([bg('a1', 'blocked')]) } : mode === 1 ? { exitCode: 0, stdout: 'oops' } : { exitCode: 0, stdout: '{"a":1}' }),
  })

  await start($, seen.clock)
  mode = 1
  await seen.clock.advance(POLL_MS)
  mode = 2
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toEqual([])
})

test('a failure between two good polls forgets nothing: the session is not announced twice', async ($, on) => {
  let fail = false
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'job')], claude: () => (fail ? { exitCode: 1, stdout: '' } : { exitCode: 0 }) })

  await start($, seen.clock)
  fail = true
  await seen.clock.advance(POLL_MS)
  fail = false
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toHaveLength(1)
})

test('with nobody to tell, nothing is remembered: the next poll tries again', async ($, on) => {
  let attached = false
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'job')], sent: () => attached })

  await start($, seen.clock)
  attached = true
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toHaveLength(2)
})

test('a session another window already announced is not announced again', async ($, on) => {
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'job')], store: { 'notified:a1': { state: 'blocked' } } })

  await start($, seen.clock)
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toEqual([])
})

test('a session gone from the list is forgotten, so a new one with the same id is announced', async ($, on) => {
  let rows: Row[] = [bg('a1', 'blocked', 'job')]
  const seen = world(on, { rows: () => rows })

  await start($, seen.clock)
  rows = []
  await seen.clock.advance(POLL_MS)
  rows = [bg('a1', 'blocked', 'job')]
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toHaveLength(2)
})

test('the poll runs `claude agents --json` as an argv with a time limit, and a second session.start does not start a second timer', async ($, on) => {
  const seen = world(on, { rows: () => [] })

  await start($, seen.clock)
  await start($, seen.clock)
  const before = seen.runs.filter(a => a[0] === 'claude').length
  await seen.clock.advance(POLL_MS)

  expect(seen.runs.find(a => a[0] === 'claude')).toEqual(['claude', 'agents', '--json'])
  expect(seen.runs.filter(a => a[0] === 'claude').length - before).toBe(1)
})

test('a window that polls while another one is still sending does not announce the same stop twice', async ($, on) => {
  let clock: MockClock | undefined
  let nested = false
  const seen = world(on, {
    rows: () => [bg('a1', 'blocked', 'job')],
    whileSending: async () => {
      if (nested) return
      nested = true
      await clock?.advance(POLL_MS)
    },
  })
  clock = seen.clock

  await start($, seen.clock)

  expect(seen.notes.map(n => n.text)).toEqual(['job is blocked'])
})

test('a row with the right kind but no readable state forgets nothing: the session is not announced twice', async ($, on) => {
  let broken = false
  const seen = world(on, { rows: () => (broken ? [{ id: 'a1', kind: 'background' }] : [bg('a1', 'blocked', 'job')]) })

  await start($, seen.clock)
  broken = true
  await seen.clock.advance(POLL_MS)
  broken = false
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toHaveLength(1)
})

test('a notification that throws gives its session back and does not hold up the others in the same poll', async ($, on) => {
  const seen = world(on, { rows: () => [bg('a1', 'blocked', 'one'), bg('b2', 'blocked', 'two')], throwOnce: true })

  await start($, seen.clock)
  expect(seen.told).toEqual(['two is blocked'])
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)

  expect(seen.told).toEqual(['two is blocked', 'one is blocked'])
})

test('giving back a failed claim does not overwrite another session recorded concurrently', async ($, on) => {
  let rows: Row[] = [bg('a1', 'blocked', 'one')]
  let sent = false
  let injected = false
  const seen = world(on, {
    rows: () => rows,
    sent: () => sent,
    onStoreGet: (key, store) => {
      // Simulate another window recording b2 right between giveBack's read and write for a1.
      if (!injected && seen.notes.length === 1 && (key === 'notified' || key === 'notified:a1')) {
        injected = true
        if (key === 'notified') {
          const cur = (store.notified as Record<string, string> | undefined) ?? {}
          store.notified = { ...cur, b2: 'blocked' }
        } else {
          store['notified:b2'] = { state: 'blocked' }
        }
      }
    },
  })

  await start($, seen.clock)
  rows = [bg('a1', 'blocked', 'one'), bg('b2', 'blocked', 'two')]
  sent = true
  await seen.clock.advance(POLL_MS)

  expect(seen.told).toEqual(['one is blocked', 'one is blocked'])
})

test('a claim whose give-back also fails expires and is retried on a later poll', async ($, on) => {
  let failWrite = false
  let sent = false
  const seen = world(on, {
    rows: () => [bg('a1', 'blocked', 'job')],
    sent: () => sent,
    whileSending: async () => {
      if (!sent) failWrite = true
    },
    failStoreDelete: () => failWrite,
    failStoreSet: () => failWrite,
  })

  await start($, seen.clock)
  expect(seen.told).toEqual(['job is blocked'])
  // The store recovers and a terminal attaches; once the pending lease expires, the stop is retried.
  failWrite = false
  sent = true
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)

  expect(seen.notes).toHaveLength(2)
  // Once confirmed, later polls stay quiet.
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)
  expect(seen.notes).toHaveLength(2)
})

test('a pending claim left behind by a closed window expires and is retried', async ($, on) => {
  const seen = world(on, {
    rows: () => [bg('a1', 'blocked', 'job')],
    store: { 'notified:a1': { state: 'blocked', until: 90_000 } },
  })

  // Still inside the lease window: another window is assumed to be sending.
  await start($, seen.clock)
  expect(seen.notes).toEqual([])

  // Past the lease window: the abandoned claim expires and this poll announces it once.
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)
  expect(seen.notes.map(n => n.text)).toEqual(['job is blocked'])

  // After confirmation, further polls do not announce again.
  await seen.clock.advance(POLL_MS)
  await seen.clock.advance(POLL_MS)
  expect(seen.notes).toHaveLength(1)
})

test('gone sessions delete their own store keys without touching unrelated keys', async ($, on) => {
  let rows: Row[] = [bg('a1', 'blocked', 'job')]
  const seen = world(on, {
    rows: () => rows,
    store: { other: 'keep' },
    onStoreGet: () => {},
  })

  await start($, seen.clock)
  expect(seen.store['notified:a1']).toEqual({ state: 'blocked' })

  rows = []
  await seen.clock.advance(POLL_MS)
  expect(seen.store['notified:a1']).toBeUndefined()
  expect(seen.store.other).toBe('keep')
})
