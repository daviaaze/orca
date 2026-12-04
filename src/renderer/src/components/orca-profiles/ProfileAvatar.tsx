import type { OrcaProfileSummary } from '../../../../shared/orca-profiles/orca-profiles'

export function ProfileAvatar({
  profile,
  profiles
}: {
  profile: OrcaProfileSummary
  profiles: readonly OrcaProfileSummary[]
}): React.JSX.Element {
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
  )
    length++
  const initials = letters.slice(0, Math.min(length, 3)).join('') || profile.avatar.initials
  let hash = 0
  for (const letter of profile.id) hash = (hash * 31 + letter.charCodeAt(0)) | 0
  const color = `var(--chart-${(Math.abs(hash) % 5) + 1})`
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
