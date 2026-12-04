export type ProfileCheckpointPurpose = 'profile-switch' | 'profile-transfer'
export const PROFILE_CHECKPOINT_PURPOSE_ATTRIBUTE = 'data-orca-profile-checkpoint-purpose'
const active = new Map<string, { requestId: string; purpose: ProfileCheckpointPurpose }>()

function publishPurpose(): void {
  const root = globalThis.document?.documentElement
  if (!root) {
    return
  }
  let latest: { requestId: string; purpose: ProfileCheckpointPurpose } | undefined
  for (const marker of active.values()) {
    latest = marker
  }
  if (latest) {
    root.setAttribute(PROFILE_CHECKPOINT_PURPOSE_ATTRIBUTE, JSON.stringify(latest))
  } else {
    root.removeAttribute(PROFILE_CHECKPOINT_PURPOSE_ATTRIBUTE)
  }
}

/** Concurrent checkpoints may finish out of order; releasing one must never revive its marker. */
export function holdProfileCheckpointPurpose(
  requestId: string,
  purpose: ProfileCheckpointPurpose
): () => void {
  active.set(requestId, { requestId, purpose })
  publishPurpose()
  return () => {
    active.delete(requestId)
    publishPurpose()
  }
}

export function readProfileCheckpointPurpose(): ProfileCheckpointPurpose | null {
  const raw = globalThis.document?.documentElement?.getAttribute(
    PROFILE_CHECKPOINT_PURPOSE_ATTRIBUTE
  )
  if (!raw) {
    return null
  }
  try {
    const marker: unknown = JSON.parse(raw)
    if (
      marker &&
      typeof marker === 'object' &&
      'requestId' in marker &&
      typeof marker.requestId === 'string' &&
      'purpose' in marker &&
      (marker.purpose === 'profile-switch' || marker.purpose === 'profile-transfer')
    ) {
      return marker.purpose
    }
  } catch (error) {
    console.warn('[profiles] Could not read checkpoint purpose:', error)
  }
  return null
}
