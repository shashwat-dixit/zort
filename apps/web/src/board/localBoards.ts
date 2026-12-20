// Boards kept on this device. The document is in IndexedDB (`zort:board:<id>`); this
// index in localStorage lists them, because browsers do not all list IndexedDB names.
// The landing page reads the same key (src/landing/landing.ts).
import { roomIdPattern } from '@zort/board'

export type LocalBoardEntry = { id: string; title: string; updatedAt: number; roomId?: string }

const indexKey = 'zort:boards'

export const localStorageKey = (id: string) => `zort:board:${id}`

export function readLocalBoards(): LocalBoardEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(indexKey) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is LocalBoardEntry => typeof entry?.id === 'string' && roomIdPattern.test(entry.id)
      && typeof entry.title === 'string' && Number.isFinite(entry.updatedAt)
      && (entry.roomId === undefined || (typeof entry.roomId === 'string' && roomIdPattern.test(entry.roomId))))
  } catch {
    return []
  }
}

export function findLocalBoard(id: string) {
  return readLocalBoards().find((entry) => entry.id === id)
}

export function saveLocalBoard(entry: LocalBoardEntry) {
  try {
    const others = readLocalBoards().filter(({ id }) => id !== entry.id)
    localStorage.setItem(indexKey, JSON.stringify([entry, ...others].slice(0, 100)))
  } catch {
    // Storage is blocked or full. The board still works in this tab.
  }
}

export function createLocalBoard() {
  const id = crypto.randomUUID()
  saveLocalBoard({ id, title: 'Untitled board', updatedAt: Date.now() })
  return id
}
