import { useEffect, useRef, useState } from 'react'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { Board } from '@zort/board'
import type { Point } from '@zort/board'

export type Participant = {
  id: number
  name: string
  color: string
  cursor?: Point
}
type Status = 'joining' | 'connected' | 'reconnecting' | 'unavailable'
type Recovery = 'off' | 'loading' | 'ready' | 'unavailable'

const colors = ['#27836c', '#715cc7', '#b26634', '#2c79b7', '#c05179']
const nameKey = 'zort:display-name'

export function getDisplayName() {
  try {
    return sessionStorage.getItem(nameKey) || 'Guest'
  } catch {
    return 'Guest'
  }
}

export function useRoom(roomId: string, displayName: string) {
  const [board, setBoard] = useState<Board | null>(null)
  const [diagram, setDiagram] = useState<ReturnType<Board['read']> | null>(null)
  const [status, setStatus] = useState<Status>('joining')
  const [recovery, setRecovery] = useState<Recovery>('off')
  const [participants, setParticipants] = useState<Participant[]>([])
  const [hasUnsyncedChanges, setHasUnsyncedChanges] = useState(false)
  const [hasSynced, setHasSynced] = useState(false)
  const providerRef = useRef<HocuspocusProvider | null>(null)
  const setRecoveryRef = useRef<(enabled: boolean) => void>(() => {})
  const nameRef = useRef(displayName)
  nameRef.current = displayName

  useEffect(() => {
    const doc = new Y.Doc()
    const roomBoard = new Board(doc)
    const storageKey = `zort:local:${roomId}`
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

    let restore = false
    try {
      restore = localStorage.getItem(preferenceKey) === 'on'
    } catch {
      // The cache preference is optional.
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
    if (restore) cacheChange = attachCache()

    void cacheChange.then(() => {
      if (disposed) return
      setBoard(roomBoard)
      refresh()
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const provider = new HocuspocusProvider({
        url: `${protocol}//${location.host}/sync`,
        name: roomId,
        document: doc,
        onStatus: ({ status }) => {
          if (!disposed && status === 'disconnected') {
            setStatus((previous) => previous === 'unavailable' ? previous : 'reconnecting')
            setParticipants([])
          }
        },
        onSynced: ({ state }) => {
          if (!disposed && state) {
            setStatus('connected')
            setHasSynced(true)
          }
        },
        onAuthenticationFailed: () => {
          if (!disposed) setStatus('unavailable')
        },
        onUnsyncedChanges: ({ number }) => {
          if (!disposed) setHasUnsyncedChanges(number > 0)
        },
        onAwarenessChange: updateParticipants,
      })
      providerRef.current = provider
      provider.setAwarenessField('name', nameRef.current)
    })

    return () => {
      disposed = true
      setRecoveryRef.current = () => {}
      const provider = providerRef.current
      providerRef.current = null
      provider?.destroy()
      doc.destroy()
    }
  }, [roomId])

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
    hasPendingEdits: () => providerRef.current?.hasUnsyncedChanges ?? false,
    color: board ? colors[board.doc.clientID % colors.length] : colors[0],
    setCursor: (cursor: Point | null) => providerRef.current?.setAwarenessField('cursor', cursor),
    setRecovery: (enabled: boolean) => setRecoveryRef.current(enabled),
  }
}
