/** One hydrated desktop document writes only to the Store generation it opened. */
export type ProfileSessionOwner = {
  readonly profileId: string | undefined
  readonly generation: string
}

/** Main-owned bootstrap hints travel in the existing pre-hydration ownership reply. */
export type RendererProfileSessionContext = ProfileSessionOwner & {
  readonly managedDevice: boolean
}
