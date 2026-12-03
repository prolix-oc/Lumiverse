import { afterAll, afterEach, beforeEach, expect, jest, mock, test } from 'bun:test'

const originalSelf = Reflect.get(globalThis, 'self')
const postMessage = mock((_message: unknown) => {})
const worker = { postMessage, onmessage: null as ((event: MessageEvent) => void) | null }
Reflect.set(globalThis, 'self', worker)
await import('./heartbeat.worker')

const send = (data: unknown) => worker.onmessage!({ data } as MessageEvent)
beforeEach(() => { jest.useFakeTimers(); postMessage.mockClear() })
afterEach(() => { send({ type: 'stop', generation: 99 }); jest.useRealTimers() })
afterAll(() => {
  if (originalSelf === undefined) Reflect.deleteProperty(globalThis, 'self')
  else Reflect.set(globalThis, 'self', originalSelf)
})

test('a timeout identifies its probe and keeps scheduling if the page discards it as stale', () => {
  send({ type: 'start', generation: 1, intervalMs: 30_000, timeoutMs: 15_000 })
  send({ type: 'arm', generation: 1, timeoutMs: 15_000, probeId: 7 })
  jest.advanceTimersByTime(15_000)
  expect(postMessage.mock.calls).toEqual([[{ type: 'timeout', generation: 1, probeId: 7 }]])
  // The page may have processed a healthy pong before the queued timeout.
  send({ type: 'ack', generation: 1 })
  jest.advanceTimersByTime(15_000)
  expect(postMessage.mock.calls.at(-1)).toEqual([{ type: 'ping', generation: 1, timeoutMs: 15_000, resumeProof: false }])
  send({ type: 'stop', generation: 2 })
  jest.advanceTimersByTime(60_000)
  expect(postMessage).toHaveBeenCalledTimes(2)
})

test('acknowledging a probe cancels its deadline', () => {
  send({ type: 'start', generation: 1, intervalMs: 30_000, timeoutMs: 15_000 })
  send({ type: 'arm', generation: 1, timeoutMs: 15_000, probeId: 1 })
  send({ type: 'ack', generation: 1 })
  jest.advanceTimersByTime(15_000)
  expect(postMessage).not.toHaveBeenCalled()
})

test('replacing a deadline reports only the current probe', () => {
  send({ type: 'start', generation: 1, intervalMs: 30_000, timeoutMs: 15_000 })
  send({ type: 'arm', generation: 1, timeoutMs: 1000, probeId: 1 })
  send({ type: 'arm', generation: 1, timeoutMs: 2000, probeId: 2 })
  jest.advanceTimersByTime(2000)
  expect(postMessage.mock.calls).toEqual([[{ type: 'timeout', generation: 1, probeId: 2 }]])
})
