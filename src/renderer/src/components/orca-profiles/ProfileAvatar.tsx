import type { OrcaProfileSummary } from '../../../../shared/orca-profiles/orca-profiles'

function profileAvatarIdentity(
  profile: OrcaProfileSummary,
  profiles: readonly OrcaProfileSummary[]
) {
  const letters = Array.from(profile.name.replace(/\s+/g, '')).map((letter) =>
    letter.toLocaleUpperCase()
  )
  let length = 1
  while (
    length < letters.length &&
    profiles.some(
      (other) =>
        other.id !== profile.id &&
        other.name
          .replace(/\s+/g, '')
          .toLocaleUpperCase()
          .startsWith(letters.slice(0, length).join(''))
    )
  ) {
    length++
  }
  let initials = letters.slice(0, Math.min(length, 3)).join('') || profile.avatar.initials
  const collisions = profiles.filter(
    (other) =>
      other.name.replace(/\s+/g, '').toLocaleUpperCase().slice(0, 3) ===
      letters.slice(0, 3).join('')
  )
  if (collisions.length > 1) {
    const position = collisions.filter((other) => other.id < profile.id).length + 1
    initials = `${letters.slice(0, 2).join('')}${position}`
  }
  let hash = 0
  for (const letter of profile.id) {
    hash = (hash * 31 + letter.charCodeAt(0)) | 0
  }
  const color = `var(--chart-${(Math.abs(hash) % 5) + 1})`
  return { initials, color }
}

export function ProfileAvatar({
  profile,
  profiles
}: {
  profile: OrcaProfileSummary
  profiles: readonly OrcaProfileSummary[]
}): React.JSX.Element {
  const { initials, color } = profileAvatarIdentity(profile, profiles)
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full border text-3xs font-semibold text-foreground"
      style={{
        borderColor: color,
        backgroundColor: `color-mix(in srgb, ${color} 24%, var(--background))`
      }}
    >
      {initials}
    </span>
  )
}
