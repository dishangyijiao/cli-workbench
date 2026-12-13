import { expect, test } from 'claude-code/testing'

import { isCasRejected, isCovered, isVersionedRead, parseEntry } from './store'

test('isCasRejected recognizes Claude Code >= 2.1.333 StoreSetResult { isSet: false, version } and ok/boolean fallbacks', () => {
  expect(isCasRejected({ isSet: false, version: 1 })).toBe(true)
  expect(isCasRejected({ isSet: true, version: 2 })).toBe(false)
  expect(isCasRejected({ ok: false })).toBe(true)
  expect(isCasRejected({ ok: true })).toBe(false)
  expect(isCasRejected(false)).toBe(true)
  expect(isCasRejected(undefined)).toBe(false)
})

test('parseEntry rejects malformed values including NaN and Infinity until', () => {
  expect(parseEntry({ state: 'blocked' })).toEqual({ state: 'blocked' })
  expect(parseEntry({ state: 'blocked', until: 90_000 })).toEqual({ state: 'blocked', until: 90_000 })
  expect(parseEntry({ state: 'blocked', until: Number.NaN })).toBeUndefined()
  expect(parseEntry({ state: 'blocked', until: Number.POSITIVE_INFINITY })).toBeUndefined()
  expect(parseEntry('bad')).toBeUndefined()
  expect(parseEntry(null)).toBeUndefined()
  expect(parseEntry({ until: 90_000 })).toBeUndefined()
})

test('isCovered enforces the exact pending lease boundary (now < until)', () => {
  const pending = { state: 'blocked', until: 90_000 }
  expect(isCovered(pending, 'blocked', 89_999)).toBe(true)
  expect(isCovered(pending, 'blocked', 90_000)).toBe(false)
  expect(isCovered({ state: 'blocked' }, 'blocked', 999_999)).toBe(true)
  expect(isCovered({ state: 'waiting' }, 'blocked', 0)).toBe(false)
})

test('isVersionedRead distinguishes versioned reads from raw entries', () => {
  expect(isVersionedRead({ value: undefined, version: 0 })).toBe(true)
  expect(isVersionedRead({ value: { state: 'blocked' }, version: 2 })).toBe(true)
  expect(isVersionedRead({ state: 'blocked', until: 90_000 })).toBe(false)
  expect(isVersionedRead(undefined)).toBe(false)
})
