export const PROFILE_ARRIVAL_KEY = 'orca-profile-arrival'

// Capture once for this renderer document: the arrival surface consumes storage after restoration,
// but delayed startup education still needs to distinguish this warm switch from a cold app open.
export const initialProfileSwitchArrival = window.sessionStorage.getItem(PROFILE_ARRIVAL_KEY)
