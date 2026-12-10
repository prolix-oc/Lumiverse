import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import type { ExpressionConfig, ExpressionGroups, ExpressionSlot } from '@/types/expressions'
import {
  applyBatchRenameFlat,
  applyBatchRenameGroup,
  batchDeleteFlatExpressions,
  batchDeleteGroupExpressions,
  batchMoveGroupExpressions,
  countGroupMoveCollisions,
  filterExpressionSlots,
  planBatchRename,
  pruneSelectedLabels,
  selectBatchLabelRange,
  toggleBatchLabelSelection,
  toggleSelectAllVisible,
} from './expressionBatch'

/** Minimal representative fixtures for regression and breakpoint checks. */
const FIXTURE_FLAT_CONFIG: ExpressionConfig = {
  enabled: true,
  useAsAvatar: true,
  defaultExpression: 'alice_happy',
  mappings: {
    alice_happy: 'img-1',
    alice_sad: 'img-2',
    alice_blush: 'img-3',
    neutral: 'img-4',
  },
}

const FIXTURE_SLOTS: ExpressionSlot[] = Object.entries(FIXTURE_FLAT_CONFIG.mappings).map(
  ([label, imageId]) => ({ label, imageId }),
)

const FIXTURE_GROUPS: ExpressionGroups = {
  Alice: {
    happy: 'img-a1',
    sad: 'img-a2',
    blush: 'img-a3',
  },
  Bob: {
    happy: 'img-b1',
    angry: 'img-b2',
  },
}

describe('filterExpressionSlots', () => {
  test('returns all slots when query is empty or whitespace', () => {
    expect(filterExpressionSlots(FIXTURE_SLOTS, '').map((s) => s.label)).toEqual([
      'alice_happy',
      'alice_sad',
      'alice_blush',
      'neutral',
    ])
    expect(filterExpressionSlots(FIXTURE_SLOTS, '   ').map((s) => s.label)).toHaveLength(4)
  })

  test('filters case-insensitively by label substring', () => {
    expect(filterExpressionSlots(FIXTURE_SLOTS, 'ALICE_').map((s) => s.label)).toEqual([
      'alice_happy',
      'alice_sad',
      'alice_blush',
    ])
    expect(filterExpressionSlots(FIXTURE_SLOTS, 'blush').map((s) => s.label)).toEqual(['alice_blush'])
    expect(filterExpressionSlots(FIXTURE_SLOTS, 'nonexistent')).toEqual([])
  })
})

describe('batch selection helpers', () => {
  test('toggles single labels immutably', () => {
    const first = toggleBatchLabelSelection(new Set(), 'alice_happy')
    expect([...first]).toEqual(['alice_happy'])
    const second = toggleBatchLabelSelection(first, 'alice_happy')
    expect([...second]).toEqual([])
  })

  test('selects inclusive ranges in either direction and falls back when anchor is hidden', () => {
    const visible = ['alice_happy', 'alice_sad', 'alice_blush', 'neutral']
    const forward = selectBatchLabelRange(new Set(['alice_happy']), visible, 'alice_happy', 'alice_blush')
    expect([...forward]).toEqual(['alice_happy', 'alice_sad', 'alice_blush'])

    const reverse = selectBatchLabelRange(new Set(['neutral']), visible, 'neutral', 'alice_sad')
    expect([...reverse].sort()).toEqual(['alice_blush', 'alice_sad', 'neutral'])

    const hiddenAnchor = selectBatchLabelRange(new Set(['hidden']), ['alice_happy', 'alice_sad'], 'hidden', 'alice_sad')
    expect([...hiddenAnchor].sort()).toEqual(['alice_sad', 'hidden'])
  })

  test('toggleSelectAllVisible selects and deselects visible items without dropping hidden selections', () => {
    const initial = new Set(['neutral'])
    const visible = ['alice_happy', 'alice_sad']

    const selectedAllVisible = toggleSelectAllVisible(initial, visible)
    expect([...selectedAllVisible].sort()).toEqual(['alice_happy', 'alice_sad', 'neutral'])

    const deselectedVisible = toggleSelectAllVisible(selectedAllVisible, visible)
    expect([...deselectedVisible]).toEqual(['neutral'])
  })

  test('pruneSelectedLabels removes labels no longer present in the current scope', () => {
    const pruned = pruneSelectedLabels(new Set(['alice_happy', 'stale', 'neutral']), ['alice_happy', 'alice_sad'])
    expect([...pruned]).toEqual(['alice_happy'])
  })
})

describe('batch delete helpers', () => {
  test('keeps the explicit None default when deleting a different expression', () => {
    const config = { enabled: true, defaultExpression: '', mappings: { happy: 'one', sad: 'two' } }
    expect(batchDeleteFlatExpressions(config, new Set(['happy']))).toEqual({
      ...config,
      mappings: { sad: 'two' },
    })
  })

  test('batchDeleteFlatExpressions deletes selected labels and updates defaultExpression when removed', () => {
    const updated = batchDeleteFlatExpressions(
      FIXTURE_FLAT_CONFIG,
      new Set(['alice_happy', 'alice_sad']),
    )
    expect(updated.enabled).toBe(true)
    expect(updated.useAsAvatar).toBe(true)
    expect(updated.mappings).toEqual({
      alice_blush: 'img-3',
      neutral: 'img-4',
    })
    expect(updated.defaultExpression).toBe('alice_blush')
  })

  test('batchDeleteFlatExpressions clears defaultExpression when all expressions are removed', () => {
    const updated = batchDeleteFlatExpressions(
      FIXTURE_FLAT_CONFIG,
      new Set(Object.keys(FIXTURE_FLAT_CONFIG.mappings)),
    )
    expect(updated.mappings).toEqual({})
    expect(updated.defaultExpression).toBe('')
  })

  test('batchDeleteGroupExpressions removes labels and deletes group when emptied', () => {
    const partial = batchDeleteGroupExpressions(FIXTURE_GROUPS, 'Alice', new Set(['sad', 'blush']))
    expect(partial.Alice).toEqual({ happy: 'img-a1' })
    expect(partial.Bob).toEqual(FIXTURE_GROUPS.Bob)

    const emptied = batchDeleteGroupExpressions(FIXTURE_GROUPS, 'Bob', new Set(['happy', 'angry']))
    expect(emptied.Bob).toBeUndefined()
    expect(emptied.Alice).toEqual(FIXTURE_GROUPS.Alice)
  })
})

describe('batch move between groups', () => {
  test('moves selected labels into an existing group, tracks overwrites, and removes empty source group', () => {
    expect(countGroupMoveCollisions(FIXTURE_GROUPS, 'Bob', new Set(['happy', 'sad']))).toBe(1)

    const result = batchMoveGroupExpressions(FIXTURE_GROUPS, 'Alice', 'Bob', new Set(['happy', 'sad']))
    expect(result.movedCount).toBe(2)
    expect(result.groups.Alice).toEqual({ blush: 'img-a3' })
    expect(result.groups.Bob).toEqual({ happy: 'img-a1', angry: 'img-b2', sad: 'img-a2' })

    const emptySource = batchMoveGroupExpressions(FIXTURE_GROUPS, 'Bob', 'NewChar', new Set(['happy', 'angry']))
    expect(emptySource.movedCount).toBe(2)
    expect(emptySource.groups.Bob).toBeUndefined()
    expect(emptySource.groups.NewChar).toEqual({ happy: 'img-b1', angry: 'img-b2' })
  })

  test('ignores moves to the same group or blank target name', () => {
    const same = batchMoveGroupExpressions(FIXTURE_GROUPS, 'Alice', 'Alice', new Set(['happy']))
    expect(same.movedCount).toBe(0)
    expect(same.groups).toEqual(FIXTURE_GROUPS)

    const blank = batchMoveGroupExpressions(FIXTURE_GROUPS, 'Alice', '   ', new Set(['happy']))
    expect(blank.movedCount).toBe(0)
  })
})

describe('batch rename planning and application', () => {
  test('strips prefix via find/replace, applies suffix, preserves order, and updates defaultExpression', () => {
    const plan = planBatchRename(
      FIXTURE_FLAT_CONFIG.mappings,
      new Set(['alice_happy', 'alice_sad']),
      { find: 'alice_', replace: '', prefix: '', suffix: '_v2' },
    )
    expect(plan.canApply).toBe(true)
    expect(plan.renameCount).toBe(2)
    expect(plan.conflictCount).toBe(0)
    expect(plan.emptyCount).toBe(0)

    const { config, renamedMap } = applyBatchRenameFlat(FIXTURE_FLAT_CONFIG, plan)
    expect(Object.keys(config.mappings)).toEqual(['happy_v2', 'sad_v2', 'alice_blush', 'neutral'])
    expect(config.defaultExpression).toBe('happy_v2')
    expect(renamedMap.get('alice_happy')).toBe('happy_v2')
  })

  test('blocks renames that collide with unselected labels, duplicate targets, or empty results', () => {
    const hitsExisting = planBatchRename(
      FIXTURE_FLAT_CONFIG.mappings,
      new Set(['alice_happy']),
      { find: 'alice_happy', replace: 'neutral', prefix: '', suffix: '' },
    )
    expect(hitsExisting.canApply).toBe(false)
    expect(hitsExisting.conflictCount).toBe(1)

    const duplicateTarget = planBatchRename(
      FIXTURE_FLAT_CONFIG.mappings,
      new Set(['alice_happy', 'alice_sad']),
      { find: 'happy', replace: 'sad', prefix: '', suffix: '' },
    )
    expect(duplicateTarget.canApply).toBe(false)
    expect(duplicateTarget.conflictCount).toBe(2)

    const emptyLabel = planBatchRename(
      FIXTURE_FLAT_CONFIG.mappings,
      new Set(['neutral']),
      { find: 'neutral', replace: '   ', prefix: '', suffix: '' },
    )
    expect(emptyLabel.canApply).toBe(false)
    expect(emptyLabel.emptyCount).toBe(1)
  })

  test('applyBatchRenameGroup renames labels inside the targeted group only', () => {
    const plan = planBatchRename(
      FIXTURE_GROUPS.Alice,
      new Set(['happy', 'blush']),
      { find: '', replace: '', prefix: 'casual_', suffix: '' },
    )
    expect(plan.canApply).toBe(true)

    const { groups } = applyBatchRenameGroup(FIXTURE_GROUPS, 'Alice', plan)
    expect(Object.keys(groups.Alice)).toEqual(['casual_happy', 'sad', 'casual_blush'])
    expect(groups.Bob).toEqual(FIXTURE_GROUPS.Bob)
  })
})

describe('expression search & batch i18n coverage', () => {
  const BATCH_KEYS = [
    'selectSlotAria',
    'searchPlaceholder',
    'showingMatches',
    'noMatchesTitle',
    'clearSearch',
    'batchSelect',
    'batchDone',
    'exitBatchMode',
    'batchSelected',
    'batchSelectedFiltered',
    'batchSelectedWithHidden',
    'batchSelectAll',
    'batchDeselectAll',
    'batchSelectMatching',
    'batchDeselectMatching',
    'batchClearSelection',
    'batchRename',
    'batchRenameTitle',
    'batchRenameFind',
    'batchRenameFindPlaceholder',
    'batchRenameReplace',
    'batchRenameReplacePlaceholder',
    'batchRenamePrefix',
    'batchRenamePrefixPlaceholder',
    'batchRenameSuffix',
    'batchRenameSuffixPlaceholder',
    'batchRenameNoChanges',
    'batchRenameEmptyLabel',
    'batchRenameConflictTag',
    'batchRenamePreviewMore',
    'batchRenameConflictError',
    'batchRenameEmptyError',
    'batchRenameApply',
    'batchRenameSuccess',
    'batchMoveToGroup',
    'batchMoveTitle',
    'batchMoveDestination',
    'batchMoveNewGroupOption',
    'batchMoveNewGroupLabel',
    'batchMoveSameGroupError',
    'batchMoveOverwriteWarning',
    'batchMoveApply',
    'batchMoveSuccess',
    'batchDeleteConfirmTitle',
    'batchDeleteConfirmMessage',
    'batchDeleteSuccess',
    'batchActionFailed',
    'batchEditConflict',
  ] as const

  test('every supported locale translates all expression search and batch keys with matching variables', () => {
    const localesRoot = join(import.meta.dir, '../../../i18n/locales')
    const locales = readdirSync(localesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()

    const loadSection = (lng: string) => {
      const parsed = JSON.parse(readFileSync(join(localesRoot, lng, 'panels.json'), 'utf8')) as {
        characterEditor: { expressionEditor: Record<string, string> }
      }
      return parsed.characterEditor.expressionEditor
    }

    const variables = (value: string) =>
      [...value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]).sort()

    const enSection = loadSection('en')
    expect(locales.length).toBeGreaterThanOrEqual(8)

    for (const lng of locales) {
      const section = loadSection(lng)
      for (const key of BATCH_KEYS) {
        const translation = section[key]
        expect(typeof translation, `${lng}.${key}`).toBe('string')
        expect(translation.trim(), `${lng}.${key} empty`).not.toBe('')
        expect(variables(translation), `${lng}.${key} variables`).toEqual(variables(enSection[key]))
      }
    }
  })
})
