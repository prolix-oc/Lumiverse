export interface MessageListScrollAdjustmentInput {
  delta: number
  itemStart: number
  itemEnd: number
  scrollOffset: number
  scrollDirection: 'forward' | 'backward' | null
  hasMeasuredSize: boolean
  isPinned: boolean
  isStreamingTail: boolean
  isSwipeVariantChange?: boolean
  isFocusedEditableRow?: boolean
  isUserToggledCollapsibleRow?: boolean
  isProgrammaticContentReflow?: boolean
  isWarmDisplayReflow?: boolean
  isAboveVisibleAnchor?: boolean
  hasReadingAnchor?: boolean
}

export function shouldAdjustMessageListScrollOnResize({
  itemStart,
  itemEnd,
  scrollOffset,
  scrollDirection,
  hasMeasuredSize,
  isPinned,
  isStreamingTail,
  isSwipeVariantChange,
  isFocusedEditableRow,
  isUserToggledCollapsibleRow,
  isProgrammaticContentReflow,
  isWarmDisplayReflow,
  isAboveVisibleAnchor,
  hasReadingAnchor,
}: MessageListScrollAdjustmentInput) {
  const overlapsViewportTop = itemStart < scrollOffset && itemEnd > scrollOffset

  // The block observer has already applied the within-row part of the
  // change. Large insertions can put the new offset past the OLD item end.
  if (!isPinned && hasReadingAnchor) return false

  // Regeneration first replaces the existing body with a much shorter stream,
  // then grows it again as tokens arrive. Once the user has manually unpinned,
  // compensating scrollTop for either half of that resize makes the whole list
  // jump even though the reader did not move it.
  if (!isPinned && isStreamingTail && overlapsViewportTop) {
    return false
  }

  // An existing-swipe navigation is replacement content, not a layout change
  // within the content the reader was looking at. Keep the same physical
  // scroll offset when the replaced row crosses the viewport top. Rows wholly
  // above the viewport retain normal compensation so unrelated visible
  // messages remain anchored.
  if (!isPinned && isSwipeVariantChange && overlapsViewportTop) {
    return false
  }

  // While the user types into a message-edit textarea, the browser performs
  // its own caret-reveal scrolling as the field grows and later starts
  // scrolling internally at max-height. Preserving the row's pre-growth
  // offset here fights that native behavior and causes the visible flash.
  // Keep first-measure compensation intact when the edit mode mounts, then
  // leave subsequent growth/shrink of the focused row to the browser.
  if (hasMeasuredSize && isFocusedEditableRow && overlapsViewportTop) {
    return false
  }

  // User-driven collapses/expands inside the viewport should feel local to the
  // row. Compensating scrollTop while the row animates makes the whole chat
  // appear to lurch even though only a collapsible section changed.
  if (hasMeasuredSize && isUserToggledCollapsibleRow && overlapsViewportTop) {
    return false
  }

  // A completed row that straddles the viewport is not wholly above it.
  // Its total height delta may be caused by media below the reader. Never
  // translate the entire delta into scroll movement for a warm replacement.
  // Cold completions still use their explicit visible-row anchor below.
  if (!isPinned && hasMeasuredSize && isWarmDisplayReflow && overlapsViewportTop) {
    return false
  }

  // Cold rows can finish inside the viewport after a fast scroll. Preserve
  // already visible, finished text below them while replacing placeholders.
  if (isAboveVisibleAnchor) return true

  // A regex result, message-tag interceptor, or extension widget may replace
  // an already measured row asynchronously. The virtualizer's scrollDirection
  // can still say "backward" long after the gesture that set it, which would
  // otherwise suppress compensation and visibly move the viewport. This flag
  // is scoped to explicit programmatic layout notifications, so ordinary row
  // mounting while the user scrolls upward keeps the default behavior.
  if (isProgrammaticContentReflow && itemStart < scrollOffset) {
    return true
  }

  // A late media load isn't necessarily accompanied by a layout event. Its
  // total delta says nothing about which side of the reader changed.
  if (!isPinned && hasMeasuredSize && overlapsViewportTop) return false
  return itemStart < scrollOffset && (!hasMeasuredSize || scrollDirection !== 'backward')
}
