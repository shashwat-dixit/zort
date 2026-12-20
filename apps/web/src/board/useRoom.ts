import { useEffect, useRef, useState } from 'react'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { Board, seedBoard } from '@zort/board'
import type { Point } from '@zort/board'
import { dropSession, getSyncToken } from '../auth'
import { localStorageKey, saveLocalBoard } from './localBoards'

export type Participant = {
  id: number
  name: string
  color: string
  cursor?: Point
}
type Status = 'joining' | 'connected' | 'reconnecting' | 'unavailable' | 'local'
// A room syncs through Hocuspocus. A local board lives only in this browser (IndexedDB).
export type BoardTarget = { kind: 'room' | 'local'; id: string }
type Recovery = 'off' | 'loading' | 'ready' | 'unavailable'

const colors = ['#27836c', '#715cc7', '#b26634', '#2c79b7', '#c05179']
const nameKey = 'zort:display-name'

// Sign-in sets the name from the ID token only over an empty or default name.
export function prefillDisplayName(name: string) {
  try {
    const stored = sessionStorage.getItem(nameKey)
    if (name.trim() && (!stored || stored === 'Guest')) sessionStorage.setItem(nameKey, name.trim().slice(0, 32))
  } catch {
    // The name stays Guest.
  }
}

export function getDisplayName() {
  try {
    return sessionStorage.getItem(nameKey) || 'Guest'
  } catch {
    return 'Guest'
  }
}

export function useRoom(target: BoardTarget, displayName: string) {
  const roomId = target.id
  const isLocal = target.kind === 'local'
  const [board, setBoard] = useState<Board | null>(null)
  const [diagram, setDiagram] = useState<ReturnType<Board['read']> | null>(null)
  const [status, setStatus] = useState<Status>('joining')
  const [recovery, setRecovery] = useState<Recovery>('off')
  const [participants, setParticipants] = useState<Participant[]>([])
  const [hasUnsyncedChanges, setHasUnsyncedChanges] = useState(false)
  const [hasSynced, setHasSynced] = useState(false)
  // Set by the server: a board above the size cap, or a server low on disk (hosted pilot D7).
  const [readOnly, setReadOnly] = useState<null | 'board-full' | 'disk-full'>(null)
  const [unavailableReason, setUnavailableReason] = useState<null | 'room-full'>(null)
  const providerRef = useRef<HocuspocusProvider | null>(null)
  const setRecoveryRef = useRef<(enabled: boolean) => void>(() => {})
  const clearLocalRef = useRef<() => Promise<void>>(async () => {})
  const nameRef = useRef(displayName)
  nameRef.current = displayName

  useEffect(() => {
    const doc = new Y.Doc()
    const roomBoard = new Board(doc)
    const storageKey = isLocal ? localStorageKey(roomId) : `zort:local:${roomId}`
    const preferenceKey = `zort:recovery:${roomId}`
    const refresh = () => setDiagram(roomBoard.read())
    const updateParticipants = () => {
      const states = providerRef.current?.awareness?.getStates() ?? new Map()
      const peers: Participant[] = []
      for (const [id, state] of states) {
        if (id === doc.clientID || typeof state.name !== 'string') continue
        const cursor = Number.isFinite(state.cursor?.x) && Number.isFinite(state.cursor?.y) ? state.cursor : undefined
        peers.push({ id, name: state.name.slice(0, 32), color: colors[id % colors.length], cursor })
      }
      setParticipants(peers)
    }
    let disposed = false
    let cache: IndexeddbPersistence | undefined
    let cacheChange = Promise.resolve()

    function setPreference(enabled: boolean) {
      try {
        if (enabled) localStorage.setItem(preferenceKey, 'on')
        else localStorage.removeItem(preferenceKey)
      } catch {
        // The current tab can still edit if browser storage is blocked.
      }
    }

    function attachCache() {
      setRecovery('loading')
      return new Promise<void>((resolve) => {
        let timeout: number | undefined
        try {
          const adapter = new IndexeddbPersistence(storageKey, doc)
          cache = adapter
          timeout = window.setTimeout(() => {
            if (!disposed && cache === adapter) setRecovery('unavailable')
            resolve()
          }, 2500)
          adapter.whenSynced.then(() => {
            window.clearTimeout(timeout)
            if (!disposed && cache === adapter) {
              setRecovery('ready')
              adapter.db?.addEventListener('error', () => {
                if (!disposed && cache === adapter) setRecovery('unavailable')
              })
            }
            resolve()
          })
        } catch {
          if (!disposed) setRecovery('unavailable')
          resolve()
        }
      })
    }

    let restore = isLocal
    try {
      restore ||= localStorage.getItem(preferenceKey) === 'on'
    } catch {
      // The cache preference is optional.
    }
    clearLocalRef.current = async () => {
      const previous = cache
      cache = undefined
      await previous?.clearData()
    }
    setRecovery(restore ? 'loading' : 'off')
    setRecoveryRef.current = (enabled) => {
      cacheChange = cacheChange.then(async () => {
        if (disposed) return
        setPreference(enabled)
        if (enabled) {
          if (!cache) await attachCache()
          return
        }
        const previous = cache
        cache = undefined
        try {
          await previous?.clearData()
          if (!disposed) setRecovery('off')
        } catch {
          if (!disposed) setRecovery('unavailable')
        }
      })
    }

    doc.on('update', refresh)
    roomBoard.undo.on('stack-item-added', refresh)
    roomBoard.undo.on('stack-item-popped', refresh)
    setStatus('joining')
    setHasSynced(false)
    setReadOnly(null)
    setUnavailableReason(null)
    if (restore) cacheChange = attachCache()

    void cacheChange.then(() => {
      if (disposed) return
      if (isLocal) {
        // A new local board gets the blank template once. An existing one loads from IndexedDB.
        if (!roomBoard.meta.get('title')) seedBoard(doc, 'blank')
        let saveTimer: number | undefined
        doc.on('update', () => {
          window.clearTimeout(saveTimer)
          saveTimer = window.setTimeout(() => {
            if (!disposed) saveLocalBoard({ id: roomId, title: roomBoard.meta.get('title') ?? 'Untitled board', updatedAt: Date.now() })
          }, 400)
        })
        setBoard(roomBoard)
        refresh()
        setStatus('local')
        setHasSynced(true)
        return
      }
      setBoard(roomBoard)
      refresh()
      let guestRetry = false
      let retryDelay = 1000
      let retryTimer: number | undefined
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const provider = new HocuspocusProvider({
        url: `${protocol}//${location.host}/sync`,
        name: roomId,
        document: doc,
        // '' joins as a guest. A signed-in host sends the access token (refreshed first).
        token: getSyncToken,
        onStatus: ({ status }) => {
          if (!disposed && status === 'disconnected') {
            setStatus((previous) => previous === 'unavailable' ? previous : 'reconnecting')
            setParticipants([])
          }
        },
        onSynced: ({ state }) => {
          if (!disposed && state) {
            retryDelay = 1000
            setStatus('connected')
            setHasSynced(true)
          }
        },
        onAuthenticated: ({ scope }) => {
          if (!disposed && scope === 'readonly') setReadOnly((current) => current ?? 'board-full')
        },
        onStateless: ({ payload }) => {
          try {
            const message = JSON.parse(payload) as { readOnly?: unknown }
            if (!disposed && (message.readOnly === 'board-full' || message.readOnly === 'disk-full')) setReadOnly(message.readOnly)
          } catch {
            // Not a Zort message.
          }
        },
        onAuthenticationFailed: ({ reason }) => {
          if (disposed) return
          if (reason === 'room-full') {
            // 12 people are in the room. Do not retry.
            setUnavailableReason('room-full')
            setStatus('unavailable')
            providerRef.current?.disconnect()
          } else if (reason === 'room-unavailable') {
            setStatus('unavailable')
          } else if (reason === 'session-expired' && !guestRetry) {
            // The server refused the token. Continue as a guest one time.
            guestRetry = true
            void dropSession().then(() => providerRef.current?.authenticate())
          } else {
            // auth-unavailable, server-busy, or the token could not be read: keep the session and retry.
            setStatus('reconnecting')
            window.clearTimeout(retryTimer)
            retryTimer = window.setTimeout(() => void providerRef.current?.authenticate(), retryDelay)
            retryDelay = Math.min(retryDelay * 2, 30_000)
          }
        },
        onUnsyncedChanges: ({ number }) => {
          if (!disposed) setHasUnsyncedChanges(number > 0)
        },
        onAwarenessChange: updateParticipants,
      })
      providerRef.current = provider
      provider.setAwarenessField('name', nameRef.current)
      provider.on('destroy', () => window.clearTimeout(retryTimer))
    })

    return () => {
      disposed = true
      setRecoveryRef.current = () => {}
      const provider = providerRef.current
      providerRef.current = null
      provider?.destroy()
      doc.destroy()
    }
  }, [roomId, isLocal])

  useEffect(() => {
    try {
      sessionStorage.setItem(nameKey, displayName)
    } catch {
      // The current tab can still set its awareness name.
    }
    providerRef.current?.setAwarenessField('name', displayName)
  }, [displayName])

  return {
    board,
    diagram,
    status,
    recovery,
    participants,
    hasUnsyncedChanges,
    hasSynced,
    readOnly,
    unavailableReason,
    hasPendingEdits: () => providerRef.current?.hasUnsyncedChanges ?? false,
    color: board ? colors[board.doc.clientID % colors.length] : colors[0],
    setCursor: (cursor: Point | null) => providerRef.current?.setAwarenessField('cursor', cursor),
    setRecovery: (enabled: boolean) => setRecoveryRef.current(enabled),
    // After a local board moves to the server, remove its IndexedDB copy.
    clearLocal: () => clearLocalRef.current(),
  }
}
