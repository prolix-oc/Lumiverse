import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LIQUID_GLASS_CONTROLS, LIQUID_GLASS_PRESETS, type LiquidGlassControls } from '@/lib/liquidGlass'

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
})
const domWindow = dom.window

Object.assign(globalThis, {
  window: domWindow,
  document: domWindow.document,
  navigator: domWindow.navigator,
  HTMLElement: domWindow.HTMLElement,
  HTMLInputElement: domWindow.HTMLInputElement,
  Event: domWindow.Event,
  MutationObserver: domWindow.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { default: LiquidGlassStudio } = await import('./LiquidGlassStudio')

let root: Root
let host: HTMLElement
let changes: Array<Partial<LiquidGlassControls>>
let resets: number

function render(controls: LiquidGlassControls = LIQUID_GLASS_CONTROLS) {
  act(() => root.render(
    <LiquidGlassStudio
      controls={controls}
      onChange={(patch) => changes.push(patch)}
      onReset={() => { resets += 1 }}
    />,
  ))
}

const nativeValue = Object.getOwnPropertyDescriptor(domWindow.HTMLInputElement.prototype, 'value')!.set!

function setRange(input: HTMLInputElement, value: string) {
  nativeValue.call(input, value)
  input.dispatchEvent(new domWindow.Event('input', { bubbles: true }))
}

beforeEach(() => {
  changes = []
  resets = 0
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('LiquidGlassStudio', () => {
  test('renders one slider for every numeric control', () => {
    render()
    expect(host.querySelectorAll('input[type="range"]').length).toBe(15)
    expect(host.querySelector('input[type="checkbox"]')).not.toBeNull()
  })

  test('applies a preset in one change', () => {
    render()
    const bold = LIQUID_GLASS_PRESETS.find((preset) => preset.id === 'bold')!
    const chip = [...host.querySelectorAll('button')].find((button) => button.textContent === 'preset.bold')!
    act(() => chip.dispatchEvent(new domWindow.Event('click', { bubbles: true })))
    expect(changes).toHaveLength(1)
    expect(changes[0]).toEqual(bold.controls)
  })

  test('resets the material', () => {
    render()
    const reset = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('reset'))!
    act(() => reset.dispatchEvent(new domWindow.Event('click', { bubbles: true })))
    expect(resets).toBe(1)
  })

  test('commits the warp toggle immediately', () => {
    render()
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    act(() => checkbox.click())
    expect(changes).toContainEqual({ warp: true })
  })

  test('coalesces slider writes and keeps the slider responsive', async () => {
    render()
    const slider = host.querySelectorAll<HTMLInputElement>('input[type="range"]')[0]
    act(() => setRange(slider, '2'))
    // The slider follows the pointer straight away, before the store write.
    expect(slider.value).toBe('2')
    expect(changes).toEqual([])
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 140)) })
    expect(changes).toContainEqual({ refraction: 2 })
  })

  test('flushes a pending write on pointer release without waiting for the timer', () => {
    render()
    const slider = host.querySelectorAll<HTMLInputElement>('input[type="range"]')[0]
    act(() => {
      setRange(slider, '1.5')
      slider.dispatchEvent(new domWindow.Event('pointerup', { bubbles: true }))
    })
    expect(changes).toContainEqual({ refraction: 1.5 })
  })

  test('adopts an external controls change', () => {
    render()
    render({ ...LIQUID_GLASS_CONTROLS, tintOpacity: 0.8 })
    const tint = host.querySelectorAll<HTMLInputElement>('input[type="range"]')[12]
    expect(Number(tint.value)).toBe(0.8)
  })
})
