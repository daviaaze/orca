const HOLDS_ATTRIBUTE = 'data-orca-profile-input-holds'
const BASELINE_ATTRIBUTE = 'data-orca-profile-input-baseline'

function readHolds(root: HTMLElement): Set<string> {
  const value: unknown = JSON.parse(root.getAttribute(HOLDS_ATTRIBUTE) ?? '[]')
  return new Set(
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  )
}

/** Preload and React have separate worlds; DOM ownership prevents either from releasing the other's fence. */
export function holdProfileInput(owner: string): (() => void) | undefined {
  const root = globalThis.document?.getElementById('root')
  if (!root) {
    return undefined
  }
  if (!root.hasAttribute(HOLDS_ATTRIBUTE)) {
    root.setAttribute(BASELINE_ATTRIBUTE, root.inert ? '1' : '0')
  }
  const holds = readHolds(root)
  holds.add(owner)
  root.setAttribute(HOLDS_ATTRIBUTE, JSON.stringify([...holds]))
  root.inert = true
  return () => {
    const remaining = readHolds(root)
    remaining.delete(owner)
    if (remaining.size) {
      root.setAttribute(HOLDS_ATTRIBUTE, JSON.stringify([...remaining]))
      return
    }
    root.inert = root.getAttribute(BASELINE_ATTRIBUTE) === '1'
    root.removeAttribute(HOLDS_ATTRIBUTE)
    root.removeAttribute(BASELINE_ATTRIBUTE)
  }
}
