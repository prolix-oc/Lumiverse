import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { act, useLayoutEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import type { Character, Message } from '@/types/api'

const character = { id: 'speaker', first_mes: 'Opening', alternate_greetings: ['', '', 'Repeated', 'Repeated'], extensions: {} } as Character
const state = {
  activeCharacterId: character.id,
  isGroupChat: false,
  groupCharacterIds: [],
  totalChatLength: 1,
  characters: [character],
  updateCharacter: (_id: string, loaded: Character) => { state.characters = [loaded, ...state.characters] },
}
mock.module('@/store', () => ({ useStore: (select: (s: typeof state) => unknown) => select(state) }))
mock.module('react-router', () => ({ useNavigate: () => () => {} }))
mock.module('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, values?: { number?: number }) => values?.number ? `${key}:${values.number}` : key,
}) }))
mock.module('@/components/shared/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
const { default: GreetingNav } = await import('./GreetingNav')
const { charactersApi } = await import('@/api/characters')
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  state.activeCharacterId = character.id
  state.isGroupChat = false
  state.characters = [character]
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function openingMessage(content: string, index?: unknown): Message {
  return {
    id: 'opening', chat_id: 'chat', index_in_chat: 0, is_user: false, name: 'Speaker', content,
    send_date: 0, swipe_id: 0, swipes: [content], swipe_dates: [0], parent_message_id: null, branch_id: null, created_at: 0,
    extra: { greeting: true, greeting_character_id: character.id, greeting_index: index },
  }
}

async function activeGreeting(content: string, index?: unknown, group = false) {
  state.isGroupChat = group
  if (group) state.activeCharacterId = 'different-speaker'
  const message = openingMessage(content, index)
  await act(async () => { root.render(<GreetingNav message={message} chatId="chat" />) })
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click() })
  return Array.from(host.querySelectorAll('button'))
    .filter((button) => button.textContent?.includes('greetingPicker.active'))
    .map((button) => button.textContent!.match(/greetingPicker\.(?:greetingNumber:\d+|defaultGreeting)/)![0])
}

test('identifies the selected empty duplicate', async () => {
  expect(await activeGreeting('', 2)).toEqual(['greetingPicker.greetingNumber:3'])
})
test('identifies the selected nonempty duplicate', async () => {
  expect(await activeGreeting('Repeated', 4)).toEqual(['greetingPicker.greetingNumber:5'])
})
test('uses the opening message identity for a group member', async () => {
  expect(await activeGreeting('', 2, true)).toEqual(['greetingPicker.greetingNumber:3'])
})
test('retains the default greeting identity', async () => {
  expect(await activeGreeting('Opening', 0)).toEqual(['greetingPicker.defaultGreeting'])
})
test.each([undefined, -1, 99, 1.5, '2', null])('retains content matching without a valid identity: %s', async (index) => {
  expect(await activeGreeting('Repeated', index)).toEqual(['greetingPicker.greetingNumber:4'])
})
test('does not mark an edited or removed source as active', async () => {
  expect(await activeGreeting('Edited opening', 2)).toEqual([])
})
test('matches current content if greeting order or source changed', async () => {
  expect(await activeGreeting('Repeated', 2)).toEqual(['greetingPicker.greetingNumber:4'])
})

// Layout effects run in the commit itself, before the passive effects and the
// paint: what stands here is the height the virtual list measures first.
async function mountRow() {
  let first: string | null | undefined
  function Row() {
    useLayoutEffect(() => { first = host.querySelector('button')?.textContent ?? null }, [])
    return <GreetingNav message={openingMessage('Opening', 0)} chatId="chat" />
  }
  await act(async () => { root.render(<Row />) })
  return first
}
async function remountRow() {
  act(() => root.unmount())
  root = createRoot(host)
  return mountRow()
}

test('has the button in the first commit of every mount', async () => {
  expect(await mountRow()).toBe('greetingNav.label5')
  expect(await remountRow()).toBe('greetingNav.label5')
})
test('keeps a fetched character for the next mount', async () => {
  state.characters = []
  const get = spyOn(charactersApi, 'get').mockResolvedValue(character)
  try {
    expect(await mountRow()).toBeNull()
    expect(await remountRow()).toBe('greetingNav.label5')
    expect(get).toHaveBeenCalledTimes(1)
  } finally {
    get.mockRestore()
  }
})
test('a mounted button follows an edited character', async () => {
  const render = () => act(async () => {
    root.render(<GreetingNav message={openingMessage('Opening', 0)} chatId="chat" />)
  })
  await render()
  const button = host.querySelector('button')
  expect(button?.textContent).toBe('greetingNav.label5')
  state.characters = [{ ...character, alternate_greetings: ['New'] }]
  await render()
  expect(host.querySelector('button')).toBe(button)
  expect(button?.textContent).toBe('greetingNav.label2')
})
