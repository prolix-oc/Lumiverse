import { describe, expect, test } from 'bun:test'
import {
  areReasoningSettingsEqual,
  captureReasoningBindings,
  getEffortOptions,
  isToggleOnlyProvider,
  normalizeReasoningSettingsForProvider,
} from './reasoning-binding'
import type { ReasoningSettings } from '@/types/store'

const currentSettings: ReasoningSettings = {
  prefix: '<think>\n',
  suffix: '\n</think>',
  autoParse: true,
  apiReasoning: true,
  reasoningEffort: 'medium',
  keepInHistory: -1,
  thinkingDisplay: 'auto',
  clearThinking: false,
  streamToolCalls: true,
  replayThoughtSignatures: true,
  customBody: { enabled: true, rawJson: '{"temperature":0.7}' },
}

describe('captureReasoningBindings', () => {
  test('captures every current reasoning option and normalizes it for the bound connection', () => {
    const captured = captureReasoningBindings(currentSettings, 'Continue directly.', 'zai', 'glm-5.3')

    expect(captured).toEqual({
      settings: {
        ...currentSettings,
        // GLM 5.3 exposes low, high, and max — medium maps to the nearest tier.
        reasoningEffort: 'high',
      },
      promptBias: 'Continue directly.',
    })
    expect(captured.settings).not.toBe(currentSettings)
    expect(
      areReasoningSettingsEqual(
        captured.settings,
        normalizeReasoningSettingsForProvider(currentSettings, 'zai', 'glm-5.3'),
      ),
    ).toBe(true)
  })

  test('treats null values from older snapshots as unset instead of dirty changes', () => {
    const legacySnapshot = {
      ...currentSettings,
      clearThinking: null,
      streamToolCalls: null,
      replayThoughtSignatures: null,
    } as unknown as ReasoningSettings
    const expectedCurrentSettings = { ...currentSettings }
    delete expectedCurrentSettings.clearThinking
    delete expectedCurrentSettings.streamToolCalls
    delete expectedCurrentSettings.replayThoughtSignatures

    expect(
      normalizeReasoningSettingsForProvider(legacySnapshot, 'google', 'gemini-2.5-pro'),
    ).toEqual(expectedCurrentSettings)
    expect(areReasoningSettingsEqual(legacySnapshot, expectedCurrentSettings)).toBe(true)
  })

  test('detects a change to tool streaming on a saved Z.ai connection', () => {
    const binding = captureReasoningBindings(currentSettings, '', 'zai', 'glm-5.4')
    expect(binding.settings.streamToolCalls).toBe(true)
    expect(areReasoningSettingsEqual(binding.settings, { ...binding.settings, streamToolCalls: false })).toBe(false)
  })

  test('exposes the reasoning effort picker for GLM 5.3 Flash and GLM 5.4', () => {
    for (const model of ['glm-5.3-flash', 'glm-5.4']) {
      expect(isToggleOnlyProvider('zai', model)).toBe(false)
      expect(getEffortOptions('zai', model).map(({ value }) => value)).toEqual([
        'auto', 'low', 'high', 'max',
      ])
    }
  })
})

describe('getEffortOptions', () => {
  for (const provider of ['google', 'google_vertex']) {
    test(`exposes the documented Hydrogen and Neon levels for ${provider}`, () => {
      for (const model of [
        'gemini-4-hydrogen',
        'gemini-4-neon',
        'models/gemini-4-hydrogen',
        'google/gemini-4-neon',
        'publishers/google/models/gemini-4-neon',
        'projects/test/locations/global/publishers/google/models/gemini-4-hydrogen',
        'gemini-4-hydrogen-preview',
        ' GEMINI-4-NEON ',
      ]) {
        expect(getEffortOptions(provider, model).map(({ value }) => value)).toEqual([
          'auto', 'low', 'medium', 'high', 'xhigh',
        ])
        expect(captureReasoningBindings(
          { ...currentSettings, reasoningEffort: 'xhigh' }, '', provider, model,
        ).settings.reasoningEffort).toBe('xhigh')
        expect(normalizeReasoningSettingsForProvider(
          { ...currentSettings, reasoningEffort: 'minimal' }, provider, model,
        ).reasoningEffort).toBe('low')
      }
    })

    test(`exposes all five documented Helium levels for ${provider}`, () => {
      for (const model of [
        'gemini-helium',
        'models/gemini-helium',
        'google/gemini-helium',
        'publishers/google/models/gemini-helium',
        'gemini-helium-preview',
        ' GEMINI-HELIUM ',
      ]) {
        expect(getEffortOptions(provider, model).map(({ value }) => value)).toEqual([
          'auto', 'minimal', 'low', 'medium', 'high', 'xhigh',
        ])
        expect(captureReasoningBindings(
          { ...currentSettings, reasoningEffort: 'minimal' }, '', provider, model,
        ).settings.reasoningEffort).toBe('minimal')
        expect(normalizeReasoningSettingsForProvider(
          { ...currentSettings, reasoningEffort: 'xhigh' }, provider, model,
        ).reasoningEffort).toBe('xhigh')
      }
    })

    test(`keeps existing levels for other ${provider} models`, () => {
      for (const model of [
        'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-2.5-pro',
        'not-gemini-4-neon', 'gemini-4-neonish', 'gemini-heliumish', 'not-gemini-helium', undefined,
      ]) {
        expect(getEffortOptions(provider, model).map(({ value }) => value)).toEqual([
          'auto', 'minimal', 'low', 'medium', 'high',
        ])
        expect(normalizeReasoningSettingsForProvider(
          { ...currentSettings, reasoningEffort: 'xhigh' }, provider, model,
        ).reasoningEffort).toBe('high')
      }
    })
  }

  test('exposes XHigh for Opus 4.7 and version-matched Opus 4.8+ models', () => {
    for (const model of ['claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5']) {
      expect(getEffortOptions('anthropic', model).map(({ value }) => value)).toContain('xhigh')
    }
  })

  test('does not expose XHigh for older Opus or other Claude families', () => {
    for (const model of ['claude-opus-4-6', 'claude-sonnet-5-5']) {
      expect(getEffortOptions('anthropic', model).map(({ value }) => value)).not.toContain('xhigh')
    }
  })
})
