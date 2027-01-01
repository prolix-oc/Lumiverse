import { afterEach, beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { act } from 'react'
import i18next from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { JSDOM } from 'jsdom'
import { makeReviewDemo } from './year-in-review/demo'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const i18n = i18next.createInstance()
await i18n.init({ lng: 'en', resources: {} })
const get = mock(async (year: number, _timeZone: string, _signal: AbortSignal) => makeReviewDemo(year))
mock.module('@/api/year-in-review', () => ({ yearInReviewApi: { get }, formatReviewUsd: () => '$148.60' }))
const { createRoot } = await import('react-dom/client')
const { default: YearInReviewSettings } = await import('./YearInReviewSettings')

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  setSystemTime(new Date('2027-01-01T12:00:00Z'))
  get.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setSystemTime()
})

async function mount(availableYears: number[]) {
  get.mockImplementation(async year => {
    const report = { ...makeReviewDemo(year), availableYears }
    if (!availableYears.includes(year)) {
      return { ...report, messages: 0, modelReplies: 0, unknownModelReplies: 0 }
    }
    return report
  })
  await act(async () => root.render(<I18nextProvider i18n={i18n}><YearInReviewSettings /></I18nextProvider>))
}

const picker = () => host.querySelector('select')!
const requestedYears = () => get.mock.calls.map(([year]) => year)
const unwrapButton = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Unwrap my year'))

test('opens the 2026 recap in 2027 and keeps the year-to-date and older recaps selectable', async () => {
  await mount([2027, 2026, 2025])

  expect(requestedYears()).toEqual([2026])
  expect(picker().value).toBe('2026')
  expect(Array.from(picker().options, option => option.value)).toEqual(['2027', '2026', '2025'])
  expect(unwrapButton()?.disabled).toBe(false)

  await act(async () => {
    picker().value = '2027'
    picker().dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  expect(requestedYears()).toEqual([2026, 2027])
  expect(picker().value).toBe('2027')
  expect(unwrapButton()?.disabled).toBe(false)
})

test('defaults to an older completed recap when the previous year has no saved activity', async () => {
  await mount([2027, 2024])

  expect(requestedYears()).toEqual([2026, 2024])
  expect(picker().value).toBe('2024')
  expect(unwrapButton()?.disabled).toBe(false)
})

test('defaults to the current year when there is no saved activity in completed years', async () => {
  await mount([2027])

  expect(requestedYears()).toEqual([2026, 2027])
  expect(picker().value).toBe('2027')
  expect(unwrapButton()?.disabled).toBe(false)
})
