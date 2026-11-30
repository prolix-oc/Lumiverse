import type { ExpressionConfig, ExpressionGroups, ExpressionSlot } from '@/types/expressions'

export interface BatchRenameOptions {
  find: string
  replace: string
  prefix: string
  suffix: string
}

export type BatchRenameEntryStatus = 'rename' | 'unchanged' | 'empty' | 'conflict'

export interface BatchRenameEntry {
  oldLabel: string
  newLabel: string
  status: BatchRenameEntryStatus
}

export interface BatchRenamePlan {
  entries: BatchRenameEntry[]
  renameCount: number
  conflictCount: number
  emptyCount: number
  canApply: boolean
}

export interface BatchMoveGroupResult {
  groups: ExpressionGroups
  movedCount: number
  overwrittenCount: number
}

/** Case-insensitive substring filter over expression slots by label. */
export function filterExpressionSlots(
  slots: readonly ExpressionSlot[],
  query: string,
): ExpressionSlot[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...slots]
  return slots.filter((slot) => slot.label.toLowerCase().includes(normalized))
}

/** Toggle a single label in the batch selection set. */
export function toggleBatchLabelSelection(
  selected: ReadonlySet<string>,
  label: string,
): Set<string> {
  const next = new Set(selected)
  if (next.has(label)) next.delete(label)
  else next.add(label)
  return next
}

/**
 * Shift-click range selection across currently visible labels.
 * Falls back to toggling `targetLabel` when either anchor or target is not visible.
 */
export function selectBatchLabelRange(
  selected: ReadonlySet<string>,
  visibleLabels: readonly string[],
  anchorLabel: string | null,
  targetLabel: string,
): Set<string> {
  if (!anchorLabel) return toggleBatchLabelSelection(selected, targetLabel)
  const anchorIndex = visibleLabels.indexOf(anchorLabel)
  const targetIndex = visibleLabels.indexOf(targetLabel)
  if (anchorIndex === -1 || targetIndex === -1) {
    return toggleBatchLabelSelection(selected, targetLabel)
  }
  const start = Math.min(anchorIndex, targetIndex)
  const end = Math.max(anchorIndex, targetIndex)
  const next = new Set(selected)
  for (let i = start; i <= end; i++) {
    next.add(visibleLabels[i]!)
  }
  return next
}

/**
 * Select all visible labels, or deselect all visible labels if every visible
 * label is already selected. Preserves selections outside the current filter.
 */
export function toggleSelectAllVisible(
  selected: ReadonlySet<string>,
  visibleLabels: readonly string[],
): Set<string> {
  const next = new Set(selected)
  if (visibleLabels.length === 0) return next
  const allVisibleSelected = visibleLabels.every((label) => next.has(label))
  if (allVisibleSelected) {
    for (const label of visibleLabels) next.delete(label)
  } else {
    for (const label of visibleLabels) next.add(label)
  }
  return next
}

/** Remove any selected labels that no longer exist in `validLabels`. */
export function pruneSelectedLabels(
  selected: ReadonlySet<string>,
  validLabels: readonly string[],
): Set<string> {
  if (selected.size === 0) return new Set()
  const validSet = new Set(validLabels)
  const next = new Set<string>()
  for (const label of selected) {
    if (validSet.has(label)) next.add(label)
  }
  return next
}

/** Remove multiple expression labels from a flat single-character config atomically. */
export function batchDeleteFlatExpressions(
  config: ExpressionConfig,
  labelsToDelete: ReadonlySet<string>,
): ExpressionConfig {
  const remaining: Record<string, string> = {}
  for (const [label, imageId] of Object.entries(config.mappings)) {
    if (!labelsToDelete.has(label)) {
      remaining[label] = imageId
    }
  }
  const nextDefault =
    config.defaultExpression && remaining[config.defaultExpression]
      ? config.defaultExpression
      : (Object.keys(remaining)[0] || '')

  return {
    ...config,
    defaultExpression: nextDefault,
    mappings: remaining,
  }
}

/**
 * Remove multiple expression labels from a group atomically.
 * Deletes the group key if no labels remain, matching backend `removeGroupLabel`.
 */
export function batchDeleteGroupExpressions(
  groups: ExpressionGroups,
  groupName: string,
  labelsToDelete: ReadonlySet<string>,
): ExpressionGroups {
  const source = groups[groupName]
  if (!source) return { ...groups }

  const remaining: Record<string, string> = {}
  for (const [label, imageId] of Object.entries(source)) {
    if (!labelsToDelete.has(label)) {
      remaining[label] = imageId
    }
  }

  const updated: ExpressionGroups = { ...groups }
  if (Object.keys(remaining).length === 0) {
    delete updated[groupName]
  } else {
    updated[groupName] = remaining
  }
  return updated
}

/**
 * Move selected labels from `sourceGroup` to `targetGroup` (existing or new).
 * Removes `sourceGroup` if all of its labels were moved.
 */
export function batchMoveGroupExpressions(
  groups: ExpressionGroups,
  sourceGroup: string,
  targetGroup: string,
  labelsToMove: ReadonlySet<string>,
): BatchMoveGroupResult {
  const trimmedTarget = targetGroup.trim()
  const source = groups[sourceGroup]
  if (!source || !trimmedTarget || trimmedTarget === sourceGroup) {
    return { groups: { ...groups }, movedCount: 0, overwrittenCount: 0 }
  }

  const remainingSource: Record<string, string> = {}
  const nextTarget: Record<string, string> = { ...(groups[trimmedTarget] ?? {}) }
  let movedCount = 0
  let overwrittenCount = 0

  for (const [label, imageId] of Object.entries(source)) {
    if (labelsToMove.has(label)) {
      if (Object.prototype.hasOwnProperty.call(nextTarget, label)) {
        overwrittenCount++
      }
      nextTarget[label] = imageId
      movedCount++
    } else {
      remainingSource[label] = imageId
    }
  }

  if (movedCount === 0) {
    return { groups: { ...groups }, movedCount: 0, overwrittenCount: 0 }
  }

  const updated: ExpressionGroups = { ...groups, [trimmedTarget]: nextTarget }
  if (Object.keys(remainingSource).length === 0) {
    delete updated[sourceGroup]
  } else {
    updated[sourceGroup] = remainingSource
  }

  return { groups: updated, movedCount, overwrittenCount }
}

/** Count how many selected labels already exist in a target group. */
export function countGroupMoveCollisions(
  groups: ExpressionGroups,
  targetGroup: string,
  selectedLabels: ReadonlySet<string>,
): number {
  const target = groups[targetGroup.trim()]
  if (!target) return 0
  let collisions = 0
  for (const label of selectedLabels) {
    if (Object.prototype.hasOwnProperty.call(target, label)) collisions++
  }
  return collisions
}

/** Compute a validated preview plan for batch renaming selected expression labels. */
export function planBatchRename(
  allMappings: Record<string, string>,
  selectedLabels: ReadonlySet<string>,
  options: BatchRenameOptions,
): BatchRenamePlan {
  const { find, replace, prefix, suffix } = options
  const unselectedLabels = new Set<string>()
  const orderedSelected: string[] = []

  for (const label of Object.keys(allMappings)) {
    if (selectedLabels.has(label)) orderedSelected.push(label)
    else unselectedLabels.add(label)
  }

  const rawProposed = orderedSelected.map((oldLabel) => {
    const replaced = find ? oldLabel.split(find).join(replace) : oldLabel
    const newLabel = `${prefix}${replaced}${suffix}`.trim()
    return { oldLabel, newLabel }
  })

  const targetCounts = new Map<string, number>()
  for (const { newLabel } of rawProposed) {
    if (newLabel) {
      targetCounts.set(newLabel, (targetCounts.get(newLabel) ?? 0) + 1)
    }
  }

  let renameCount = 0
  let conflictCount = 0
  let emptyCount = 0

  const entries: BatchRenameEntry[] = rawProposed.map(({ oldLabel, newLabel }) => {
    if (!newLabel) {
      emptyCount++
      return { oldLabel, newLabel, status: 'empty' }
    }
    const hitsUnselected = unselectedLabels.has(newLabel)
    const hitsSelectedDuplicate = (targetCounts.get(newLabel) ?? 0) > 1
    if (hitsUnselected || hitsSelectedDuplicate) {
      conflictCount++
      return { oldLabel, newLabel, status: 'conflict' }
    }
    if (newLabel === oldLabel) {
      return { oldLabel, newLabel, status: 'unchanged' }
    }
    renameCount++
    return { oldLabel, newLabel, status: 'rename' }
  })

  return {
    entries,
    renameCount,
    conflictCount,
    emptyCount,
    canApply: renameCount > 0 && conflictCount === 0 && emptyCount === 0,
  }
}

/** Apply a validated rename plan to a mappings record while preserving entry order. */
function applyRenamePlanToMappings(
  mappings: Record<string, string>,
  plan: BatchRenamePlan,
): { mappings: Record<string, string>; renamedMap: Map<string, string> } {
  const renamedMap = new Map<string, string>()
  for (const entry of plan.entries) {
    if (entry.status === 'rename') {
      renamedMap.set(entry.oldLabel, entry.newLabel)
    }
  }

  const next: Record<string, string> = {}
  for (const [label, imageId] of Object.entries(mappings)) {
    const targetLabel = renamedMap.get(label) ?? label
    next[targetLabel] = imageId
  }
  return { mappings: next, renamedMap }
}

/** Apply a validated batch rename plan to a flat single-character expression config. */
export function applyBatchRenameFlat(
  config: ExpressionConfig,
  plan: BatchRenamePlan,
): { config: ExpressionConfig; renamedMap: Map<string, string> } {
  if (!plan.canApply) {
    return { config, renamedMap: new Map() }
  }
  const { mappings, renamedMap } = applyRenamePlanToMappings(config.mappings, plan)
  const nextDefault =
    config.defaultExpression && renamedMap.has(config.defaultExpression)
      ? renamedMap.get(config.defaultExpression)!
      : config.defaultExpression

  return {
    config: {
      ...config,
      defaultExpression: nextDefault,
      mappings,
    },
    renamedMap,
  }
}

/** Apply a validated batch rename plan to a single group in multi-character expression groups. */
export function applyBatchRenameGroup(
  groups: ExpressionGroups,
  groupName: string,
  plan: BatchRenamePlan,
): { groups: ExpressionGroups; renamedMap: Map<string, string> } {
  const source = groups[groupName]
  if (!plan.canApply || !source) {
    return { groups, renamedMap: new Map() }
  }
  const { mappings, renamedMap } = applyRenamePlanToMappings(source, plan)
  return {
    groups: {
      ...groups,
      [groupName]: mappings,
    },
    renamedMap,
  }
}
