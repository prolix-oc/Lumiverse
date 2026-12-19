import { useCallback, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type TouchEvent } from 'react'
import { copyTextToClipboard, getSelectionTextWithin } from '@/lib/clipboard'
import { useLongPress, type LongPressPos } from './useLongPress'

function eventElements(event: MouseEvent | TouchEvent): Element[] {
  const nativeEvent = event.nativeEvent
  const path = typeof nativeEvent.composedPath === 'function' ? nativeEvent.composedPath() : [event.target]
  return path.filter((node): node is Element => node instanceof Element)
}

function isRegexAction(path: Element[]): boolean {
  return path.some((element) => element.hasAttribute('data-lumiverse-regex-action'))
}

function isMessageText(path: Element[]): boolean {
  return path.some((element) => element.matches('[data-component="MessageContent"], [data-message-reasoning-text]'))
    && !path.some((element) => element.matches('a, button, [role="button"], input, textarea, select, [contenteditable], img, svg, video, audio'))
}

export function useMessageContextMenu(cardRef: RefObject<HTMLDivElement | null>, enabled: boolean, content: string) {
  const [menu, setMenu] = useState<{ position: LongPressPos; selectedText: string } | null>(null)
  const touchOnText = useRef(false)
  const rightClickSelection = useRef<string | null>(null)

  const close = useCallback(() => setMenu(null), [])
  const copy = useCallback(() => {
    copyTextToClipboard(menu?.selectedText || content).catch(console.error)
  }, [menu, content])

  const longPress = useLongPress({
    onLongPress: (position) => {
      // The browser can collapse the selection when the menu item is pressed.
      const selectedText = rightClickSelection.current ?? getSelectionTextWithin(cardRef.current)
      rightClickSelection.current = null
      setMenu({ position, selectedText })
    },
  })

  const onPointerDown = (event: ReactPointerEvent) => {
    // WebKit can select the word under the mouse before dispatching contextmenu.
    const rightClick = event.button === 2 || (event.button === 0 && event.ctrlKey && event.pointerType === 'mouse')
    rightClickSelection.current = enabled && rightClick ? getSelectionTextWithin(cardRef.current) : null
  }

  const onContextMenu = (event: MouseEvent) => {
    if (!enabled) return
    const path = eventElements(event)
    if (isRegexAction(path)) {
      rightClickSelection.current = null
      event.preventDefault()
      return
    }

    // Some WebViews report a touch context menu as a MouseEvent.
    const pointerType = (event.nativeEvent as PointerEvent).pointerType
    const fromTouch = pointerType === 'touch' || (!pointerType && touchOnText.current && event.button !== 2 && !event.ctrlKey)
    if (fromTouch && isMessageText(path)) return
    longPress.onContextMenu(event)
  }

  const onTouchStart = (event: TouchEvent) => {
    rightClickSelection.current = null
    const path = eventElements(event)
    touchOnText.current = isMessageText(path)
    // Starting the app's long press would suppress the OS selection gesture.
    if (touchOnText.current || isRegexAction(path)) return
    longPress.onTouchStart(event)
  }

  return {
    position: menu?.position ?? null,
    close,
    copy,
    handlers: {
      onContextMenu,
      onPointerDown: enabled ? onPointerDown : undefined,
      onTouchStart: enabled ? onTouchStart : undefined,
      onTouchMove: enabled ? longPress.onTouchMove : undefined,
      onTouchEnd: enabled ? longPress.onTouchEnd : undefined,
      onTouchCancel: enabled ? longPress.onTouchCancel : undefined,
    },
  }
}
