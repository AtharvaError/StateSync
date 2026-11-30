// One honest sentence about where your work is. Used by every screen.
import { useSyncExternalStore } from 'react'
import type { Session } from '../sync/session'
import { useSession } from './model'

export const WHERE = {
  live: 'Connected.',
  http: 'Connected over plain HTTP, because live connections are blocked on this network.',
  connecting: 'Connecting.',
  offline: 'Offline.',
  'signed-out': 'This device is signed out of the workspace.',
} as const
export const TROUBLE = {
  version: 'This page is out of date. Reload it.',
  fork: 'This browser profile looks copied. Invite it again as a new device.',
  full: 'This workspace is full.',
  ahead: 'The server is missing data this device has. Nothing was deleted here.',
  malformed: 'The server refused an edit from this device.',
  'not-yours': 'The server refused an edit from this device.',
  gap: '',
  slow: '',
  diverged: '',
} as const

export function savedText(s: Session): string {
  if (s.saving > 0) return 'Saving.'
  const [own, carried] = [s.replica?.pending.length ?? 0, s.replica?.carried.length ?? 0]
  if (!own && !carried) return s.status.behind && (s.status.link === 'live' || s.status.link === 'http') ? 'Fetching the newest changes.' : 'All changes synced.'
  return [own && `Saved on this device, ${own} waiting.`, carried && `Carrying ${carried} from your other device.`].filter(Boolean).join(' ')
}

export function useStatus() {
  const s = useSession()
  useSyncExternalStore(s.subscribe, () => s.version)
  return { text: savedText(s), where: WHERE[s.status.link], trouble: s.status.trouble ? TROUBLE[s.status.trouble] : '' }
}
