import { createNonSecureContextUuid } from '../identifiers/non-secure-context-uuid'

const HOLDS_ATTRIBUTE = 'data-orca-profile-input-holds'
const BASELINE_ATTRIBUTE = 'data-orca-profile-input-baseline'
const FOCUS_ATTRIBUTE = 'data-orca-profile-input-focus'
const SURFACE_SELECTOR = '[data-orca-profile-switch-surface]'

function readHolds(root: HTMLElement | null): Set<string> {
  const value: unknown = JSON.parse(root?.getAttribute(HOLDS_ATTRIBUTE) ?? '[]')
  return new Set(
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  )
}

function restoreInert(element: Element): void {
  const baseline = element.getAttribute(BASELINE_ATTRIBUTE)
  if (baseline === null) {
    return
  }
  if (baseline === '1') {
    element.setAttribute('inert', '')
  } else {
    element.removeAttribute('inert')
  }
  element.removeAttribute(BASELINE_ATTRIBUTE)
}

export function readProfileInputFocus(): HTMLElement | null {
  return globalThis.document?.querySelector<HTMLElement>(`[${FOCUS_ATTRIBUTE}]`) ?? null
}

/** DOM leases span isolated worlds and cover all ordinary portals, including ones mounted later. */
export function holdProfileInput(owner: string): (() => void) | undefined {
  const document = globalThis.document
  if (!document) {
    return undefined
  }
  const token = `${owner}:${createNonSecureContextUuid()}`
  const tracked = new Set<Element>()
  let released = false
  const synchronize = (): void => {
    if (released) {
      return
    }
    const root = document.documentElement
    if (root) {
      const holds = readHolds(root)
      if (!holds.has(token)) {
        if (
          !holds.size &&
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          !document.activeElement.closest(SURFACE_SELECTOR)
        ) {
          document.activeElement.setAttribute(FOCUS_ATTRIBUTE, '')
        }
        holds.add(token)
        root.setAttribute(HOLDS_ATTRIBUTE, JSON.stringify([...holds]))
      }
    }
    for (const element of tracked) {
      if (!element.isConnected) {
        restoreInert(element)
        tracked.delete(element)
      }
    }
    for (const element of document.body?.children ?? []) {
      if (element.matches(SURFACE_SELECTOR)) {
        restoreInert(element)
        // A subsequently mounted ordinary modal may try to hide this essential live surface.
        element.removeAttribute('aria-hidden')
        continue
      }
      if (!element.hasAttribute(BASELINE_ATTRIBUTE)) {
        element.setAttribute(BASELINE_ATTRIBUTE, element.hasAttribute('inert') ? '1' : '0')
      }
      tracked.add(element)
      element.setAttribute('inert', '')
    }
  }
  const guard = (event: Event): void => {
    const surface = event.target instanceof Element ? event.target.closest(SURFACE_SELECTOR) : null
    const critical =
      surface instanceof HTMLElement && surface.parentElement === document.body ? surface : null
    if (event.type === 'focusout') {
      event.stopImmediatePropagation()
      return
    }
    if (critical) {
      if (event.type === 'focusin' || event.type === 'pointerdown' || event.type === 'mousedown') {
        // A later Radix layer must not trap this focus or dismiss a preserved draft on Cancel's press.
        event.stopImmediatePropagation()
        return
      }
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault()
          event.stopImmediatePropagation()
          ;(critical.querySelector<HTMLElement>('button:not(:disabled)') ?? critical).focus()
          return
        }
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          (event.key !== 'Enter' && event.key !== ' ')
        ) {
          event.preventDefault()
          event.stopImmediatePropagation()
          return
        }
      }
      return
    }
    if (event.cancelable) {
      event.preventDefault()
    }
    event.stopImmediatePropagation()
    if (event.type === 'focusin') {
      const surface = document.querySelector<HTMLElement>(SURFACE_SELECTOR)
      ;(surface?.querySelector<HTMLElement>('button:not(:disabled)') ?? surface)?.focus()
    }
  }
  const events = [
    'pointerdown',
    'mousedown',
    'click',
    'dblclick',
    'contextmenu',
    'keydown',
    'keyup',
    'keypress',
    'beforeinput',
    'input',
    'change',
    'submit',
    'focusin',
    'focusout'
  ]
  const target: EventTarget = document.defaultView ?? document
  for (const event of events) {
    target.addEventListener(event, guard, { capture: true, passive: false })
  }
  const observer = new MutationObserver(synchronize)
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-hidden', 'data-orca-profile-switch-surface']
  })
  synchronize()
  return () => {
    if (released) {
      return
    }
    released = true
    observer.disconnect()
    for (const event of events) {
      target.removeEventListener(event, guard, true)
    }
    for (const element of tracked) {
      if (!element.isConnected) {
        restoreInert(element)
      }
    }
    const root = document.documentElement
    const remaining = readHolds(root)
    remaining.delete(token)
    if (remaining.size) {
      root?.setAttribute(HOLDS_ATTRIBUTE, JSON.stringify([...remaining]))
      return
    }
    for (const element of document.querySelectorAll(`[${BASELINE_ATTRIBUTE}]`)) {
      restoreInert(element)
    }
    root?.removeAttribute(HOLDS_ATTRIBUTE)
    const focus = readProfileInputFocus()
    focus?.removeAttribute(FOCUS_ATTRIBUTE)
    if (!document.querySelector(SURFACE_SELECTOR)) {
      focus?.focus()
    }
  }
}
