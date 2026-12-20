import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ReactFlowProvider, useReactFlow } from '@xyflow/react'
import {
  ChevronRight, Clipboard, HardDrive, Link2, LogIn, LogOut, PanelRightClose, PanelRightOpen,
  Network, Plus, Shapes, Trash2, Users, Wifi, WifiOff, X,
} from 'lucide-react'
import * as Y from 'yjs'
import { roomIdPattern } from '@zort/board'
import type { NodeKind } from '@zort/board'
import { BoardCounts, Diagram } from './board/Diagram'
import { Palette } from './board/Palette'
import { useDisplay } from './board/display'
import { componentFor } from './board/components'
import { getDisplayName, useRoom } from './board/useRoom'
import type { BoardTarget } from './board/useRoom'
import { createLocalBoard, findLocalBoard, saveLocalBoard } from './board/localBoards'
import {
  authEnabled, dropSession, getAccessToken, signIn, signOut, takeIntent, takeSignInError, useAccount,
} from './auth'

const roomPath = location.pathname.match(/^\/r\/([^/]+)\/?$/)?.[1]
const localPath = location.pathname.match(/^\/b\/([^/]+)\/?$/)?.[1]

// Send a board to the server as a room the signed-in host owns. With no body the server
// creates a blank board (D13). With a body it moves a local board (D12).
async function createRoom(body?: Uint8Array) {
  const token = await getAccessToken()
  if (!token) return { ok: false as const, status: 401 }
  const response = await fetch('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
    body: body && new Blob([body as Uint8Array<ArrayBuffer>]),
  })
  if (!response.ok) return { ok: false as const, status: response.status }
  const { roomId } = await response.json() as { roomId?: unknown }
  if (typeof roomId !== 'string' || !roomIdPattern.test(roomId)) return { ok: false as const, status: 502 }
  return { ok: true as const, roomId }
}
function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const modal = ref.current
    const opener = document.activeElement
    if (!modal) return
    modal.showModal()
    return () => {
      if (modal.open) modal.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="modal-title">
      <div className="modal-head">
        <h2 id="modal-title">{title}</h2>
        <button className="icon-button" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} /></button>
      </div>
      {children}
    </dialog>
  )
}

function CommitField({ value, label, multiline, disabled, onCommit }: {
  value: string; label: string; multiline?: boolean; disabled?: boolean; onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  function commit() {
    if (draft !== null) onCommit(draft)
    setDraft(null)
  }
  if (multiline) {
    return <textarea aria-label={label} disabled={disabled} value={draft ?? value} maxLength={1200} rows={6} onChange={(event) => setDraft(event.target.value)} onBlur={commit} placeholder="Add a prompt for this board…" />
  }
  return <input aria-label={label} disabled={disabled} value={draft ?? value} maxLength={100} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => {
    if (event.key === 'Enter') event.currentTarget.blur()
  }} />
}

function Workspace({ target }: { target: BoardTarget }) {
  const isLocal = target.kind === 'local'
  const account = useAccount()
  const display = useDisplay()
  const [displayName, setDisplayName] = useState(getDisplayName)
  const [selection, setSelection] = useState({ nodes: [] as string[], edges: [] as string[] })
  const [dialog, setDialog] = useState<'share' | 'name' | 'components' | null>(() => {
    if (isLocal || new URLSearchParams(location.search).get('share') !== '1') return null
    history.replaceState(null, '', location.pathname)
    return 'share'
  })
  const [moving, setMoving] = useState(false)
  const [panelOpen, setPanelOpen] = useState(() => !matchMedia('(max-width: 760px)').matches)
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState(() => takeSignInError() ? 'Sign-in failed. Try again.' : '')
  const [newBoardPath, setNewBoardPath] = useState('')
  const room = useRoom(target, displayName)
  const flow = useReactFlow()
  const { board, diagram, status, recovery, participants } = room
  const readOnly = room.readOnly !== null

  useEffect(() => {
    if (!board) return
    function onKeyDown(event: KeyboardEvent) {
      if (readOnly || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
      if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      if (event.shiftKey) board?.undo.redo()
      else board?.undo.undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [board, readOnly])

  // After sign-in from Share on this local board, move it once (D11). The intent is
  // removed first, so a failure or a reload does not loop.
  const intentHandled = useRef(false)
  useEffect(() => {
    if (!isLocal || !board || status !== 'local' || intentHandled.current) return
    intentHandled.current = true
    const intent = takeIntent()
    if (intent?.localId === target.id && account) void moveToServer()
  }, [board, status, account])

  function leaveWithEdits() {
    if (!isLocal && room.hasPendingEdits()) {
      setCreateError('Wait for your edits to sync, then try again.')
      return false
    }
    return true
  }

  async function startSignIn(intent?: { type: 'share'; localId: string }) {
    if (!leaveWithEdits()) return
    try {
      await signIn({ returnTo: location.pathname, intent })
    } catch {
      setCreateError('Sign-in is unavailable. Try again.')
    }
  }

  async function moveToServer() {
    if (!board || moving) return
    setMoving(true)
    setMessage('')
    try {
      const result = await createRoom(Y.encodeStateAsUpdate(board.doc))
      if (!result.ok) {
        if (result.status === 401) await dropSession()
        setMessage({
          401: 'Sign in again to share this board.',
          413: 'This board is too large to share.',
          429: 'You created many boards today. Try again tomorrow.',
          507: 'Zort is out of space. Try again later.',
        }[result.status as 401 | 413 | 429 | 507] ?? 'Could not make a share link. Try again.')
        setDialog('share')
        setMoving(false)
        return
      }
      saveLocalBoard({ id: target.id, title: diagram?.title ?? 'Untitled board', updatedAt: Date.now(), roomId: result.roomId })
      try {
        await room.clearLocal()
      } catch {
        // The room has the board. A stale local copy is harmless: the index now opens the room.
      }
      location.replace(`/r/${result.roomId}?share=1`)
    } catch {
      setMessage('Could not make a share link. Try again.')
      setDialog('share')
      setMoving(false)
    }
  }

  function openDialog(next: 'share' | 'name' | 'components') {
    setMessage('')
    setDialog(next)
  }

  // A guest gets a local board with no sign-in (D11). A signed-in host gets a room they own (D13).
  async function createBoard() {
    if (creating) return
    setCreating(true)
    setCreateError('')
    setNewBoardPath('')
    try {
      let path = ''
      if (account) {
        const result = await createRoom()
        if (result.ok) path = `/r/${result.roomId}`
        else if (result.status === 401) await dropSession()
        // At the daily limit (429) or with the server out of space (507), start a local board instead.
        else if (result.status !== 429 && result.status !== 507) throw new Error('Board unavailable')
      }
      path ||= `/b/${createLocalBoard()}`
      if (!isLocal && room.hasPendingEdits()) {
        setNewBoardPath(path)
      } else {
        location.assign(path)
      }
    } catch {
      setCreateError('Could not create a board. Try again.')
    } finally {
      setCreating(false)
    }
  }

  function addNode(kind: NodeKind) {
    const canvas = document.querySelector('.canvas-stage')?.getBoundingClientRect()
    if (!board || !canvas) return
    const center = flow.screenToFlowPosition({ x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 })
    const anchor = { x: center.x - 80, y: center.y - 33 }
    const occupied = diagram?.nodes ?? []
    const choices = [[0, 0], [0, -100], [0, 100], [-195, 0], [195, 0], [-195, -100], [195, 100]]
      .map(([x, y]) => ({ x: anchor.x + x, y: anchor.y + y }))
    const position = choices.find((choice) => !occupied.some(({ position }) => {
      return Math.abs(position.x - choice.x) < 170 && Math.abs(position.y - choice.y) < 85
    })) ?? { x: anchor.x + 28, y: anchor.y + 28 }
    setSelection({ nodes: [board.addNode(kind, position)], edges: [] })
  }

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (value) {
      setDisplayName(value)
      setDialog(null)
    }
  }

  const shareUrl = new URL(`/r/${target.id}`, location.origin).href
  const selectedNode = diagram?.nodes.find(({ id }) => selection.nodes.includes(id))
  const selectedEdge = selection.edges.length === 1
    ? diagram?.edges.find(({ id }) => id === selection.edges[0])
    : undefined
  const panelLabel = panelOpen ? 'Hide session panel' : 'Show session panel'
  const statusLabel = {
    joining: 'Joining',
    connected: 'Connected',
    reconnecting: 'Reconnecting',
    unavailable: 'Unavailable',
    local: 'Saved on this device',
  }[status]

  return (
    <div className="workspace">
      <header className="topbar">
        <a href="/" className="brand" aria-label="Zort home"><span className="brand-icon"><Network size={20} /></span><span>Zort</span></a>
        <div className="top-divider" />
        <div className="crumb"><span>Workspace</span><ChevronRight size={13} /><strong>{diagram?.title ?? 'Board'}</strong></div>
        <div className="top-actions">
          <span className={`room-status ${status}`} tabIndex={0} aria-label={statusLabel}>
            {status === 'local' ? <HardDrive size={16} aria-hidden /> : status === 'connected' ? <Wifi size={16} aria-hidden /> : <WifiOff size={16} aria-hidden />}
            <span className="room-tooltip" aria-hidden>{statusLabel}</span>
          </span>
          <span className="visually-hidden" role="status">Connection status: {statusLabel}</span>
          <button className="top-button" title="New board" aria-label={creating ? 'Creating…' : 'New board'} onClick={() => void createBoard()} disabled={creating}><Plus size={16} /> <span>{creating ? 'Creating…' : 'New board'}</span></button>
          <button className="primary-button" title="Share" aria-label="Share" onClick={() => openDialog('share')}><Link2 size={16} /><span>Share</span></button>
          {authEnabled && (account
            ? <button className="top-button" title={`Signed in as ${account.email ?? account.name}. Sign out`} aria-label="Sign out" onClick={() => { if (leaveWithEdits()) void signOut() }}><LogOut size={16} /><span>Sign out</span></button>
            : <button className="top-button" title="Sign in" aria-label="Sign in" onClick={() => void startSignIn()}><LogIn size={16} /><span>Sign in</span></button>)}
        </div>
        {createError && <div className="create-feedback" role="alert">{createError}</div>}
        {newBoardPath && <div className="create-feedback" role="status">
          This board has unsent edits. <a href={newBoardPath} target="_blank" rel="noopener">Open new board in another tab</a>
        </div>}
      </header>
      <div className={`workbench${panelOpen ? '' : ' panel-closed'}`}>
        <aside className="palette" aria-label="Component palette">
          <div className="palette-desktop">
            <h2>Components</h2>
            <Palette onAdd={addNode} disabled={!board || status === 'unavailable' || readOnly} />
          </div>
          <button className="icon-button palette-launcher" onClick={() => openDialog('components')} aria-label="Open components" title="Open components">
            <Shapes size={20} />
          </button>
        </aside>

        <main className="editor">
          {board && diagram && status !== 'unavailable'
            ? <Diagram board={board} diagram={diagram} selection={selection} setSelection={setSelection} participants={participants} sendCursor={room.setCursor} grid={display.grid} colorMode={display.colorMode} readOnly={readOnly} />
            : <div className="placeholder">{status === 'unavailable'
              ? room.unavailableReason === 'room-full' ? 'This board is full (12 people). Try again later.' : 'This board is unavailable.'
              : 'Opening board…'}</div>}
          {room.readOnly && (
            <div className="connection-banner" role="status">
              {room.readOnly === 'board-full'
                ? 'This board is full. Copy what you need to a new board.'
                : 'Zort is out of space. This board is read-only for now.'}
            </div>
          )}
          {isLocal && recovery === 'unavailable' && (
            <div className="connection-banner" role="status">
              <HardDrive size={16} /> Browser storage is off. This board stays only while this tab is open.
            </div>
          )}
          {moving && <div className="connection-banner" role="status">Making a share link…</div>}
          {status === 'reconnecting' && room.hasUnsyncedChanges && (
            <div className="connection-banner" role="status">
              <WifiOff size={16} /> Changes pending sync
            </div>
          )}
        </main>

        <button type="button" className="session-toggle" aria-expanded={panelOpen} aria-controls="session-panel" aria-label={panelLabel} title={panelLabel} onClick={() => setPanelOpen(!panelOpen)}>
          {panelOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
        </button>

        <aside id="session-panel" className="session-panel" aria-label="Session panel" hidden={!panelOpen}>
          {panelOpen && <>
            <section className="session-brief">
              <h2>Session brief</h2>
              {board && diagram && status !== 'unavailable' && <>
                <label>Board title
                  <CommitField value={diagram.title} label="Board title" disabled={!room.hasSynced || readOnly} onCommit={(value) => board.setMeta('title', value)} />
                </label>
                <label>Prompt
                  <CommitField value={diagram.prompt} label="Prompt" multiline disabled={!room.hasSynced || readOnly} onCommit={(value) => board.setMeta('prompt', value)} />
                </label>
              </>}
            </section>

            {board && !readOnly && (selectedNode || selectedEdge) && (
              <section className="selection-panel">
                <h2>{selectedNode ? componentFor(selectedNode.kind).label : 'Connection'}</h2>
                {selectedNode
                  ? <CommitField key={selectedNode.id} value={selectedNode.label} label="Component label" onCommit={(value) => board.rename('node', selectedNode.id, value)} />
                  : selectedEdge && <CommitField key={selectedEdge.id} value={selectedEdge.label} label="Connection label" onCommit={(value) => board.rename('edge', selectedEdge.id, value)} />}
                <button className="delete-button" onClick={() => {
                  board.remove(selection.nodes, selection.edges)
                  setSelection({ nodes: [], edges: [] })
                }}><Trash2 size={14} /> Delete selection</button>
              </section>
            )}

            <section className="display-panel">
              <h2>Display</h2>
              <label>Grid
                <select value={display.grid} onChange={(event) => display.setGrid(event.target.value)}>
                  <option value="off">Off</option>
                  <option value="broad">Broad gridlines</option>
                  <option value="thin">Thin gridlines</option>
                </select>
              </label>
              <label>Theme
                <select value={display.theme} onChange={(event) => display.setTheme(event.target.value)}>
                  <option value="system">System</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </label>
              {diagram && <BoardCounts diagram={diagram} />}
              <a className="technology-notices" href="/third-party-notices.txt" target="_blank" rel="noopener">Third-party notices</a>
            </section>

            <section className="people-panel">
              <h2><Users size={16} /> Participants <span>{participants.length + 1}</span></h2>
              <button className="participant current-user" onClick={() => openDialog('name')} title="Change your display name">
                <span style={{ backgroundColor: room.color }}>{displayName.charAt(0).toUpperCase()}</span>
                <strong>{displayName}</strong><small>You</small>
              </button>
              {participants.map((peer) => <div className="participant" key={peer.id}>
                <span style={{ backgroundColor: peer.color }}>{peer.name.charAt(0).toUpperCase()}</span>
                <strong>{peer.name}</strong>
              </div>)}
            </section>

            {!isLocal && <section className="recovery-panel">
              <h2><HardDrive size={16} /> Browser recovery</h2>
              <label className="recovery-toggle">
                <input type="checkbox" checked={recovery === 'ready' || recovery === 'loading'} disabled={recovery === 'loading'} onChange={(event) => room.setRecovery(event.target.checked)} />
                <span>Keep a copy on this device</span>
              </label>
              {recovery === 'ready' && <p>The board can recover after a refresh.</p>}
              {recovery === 'unavailable' && <p>Browser storage is unavailable.</p>}
            </section>}
            {isLocal && <section className="recovery-panel">
              <h2><HardDrive size={16} /> On this device</h2>
              <p>This board is saved in this browser only. Share it to work on it with others.</p>
            </section>}
          </>}
        </aside>
      </div>

      {dialog === 'share' && isLocal && <Modal title="Share this board" onClose={() => setDialog(null)}>
        <p className="modal-description">
          {account
            ? 'Sharing moves this board to Zort so others can join with a link.'
            : 'Sign in to share. The board then moves to Zort so others can join with a link.'}
        </p>
        <div className="copy-field">
          {!authEnabled
            ? <p className="modal-message">Sign-in is not configured on this server.</p>
            : account
              ? <button className="primary-button" disabled={moving} onClick={() => void moveToServer()}><Link2 size={16} /> {moving ? 'Making a link…' : 'Make a share link'}</button>
              : <button className="primary-button" onClick={() => void startSignIn({ type: 'share', localId: target.id })}><LogIn size={16} /> Sign in to share</button>}
        </div>
        {message && <p role="status" className="modal-message">{message}</p>}
      </Modal>}
      {dialog === 'share' && !isLocal && <Modal title="Share this board" onClose={() => setDialog(null)}>
        <p className="modal-description">Open this link in a second browser profile on this computer.</p>
        <div className="copy-field"><input aria-label="Board link" readOnly value={shareUrl} />
          <button className="primary-button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(shareUrl)
              setMessage('Link copied.')
            } catch {
              setMessage('Select the link and copy it.')
            }
          }}><Clipboard size={16} /> Copy</button>
        </div>
        {message && <p role="status" className="modal-message">{message}</p>}
      </Modal>}
      {dialog === 'components' && <Modal title="Components" onClose={() => setDialog(null)}>
        <div className="picker-list">
          <Palette disabled={!board || status === 'unavailable'} onAdd={(kind) => {
            addNode(kind)
            setDialog(null)
          }} />
        </div>
      </Modal>}
      {dialog === 'name' && <Modal title="Your display name" onClose={() => setDialog(null)}>
        <form className="name-form" onSubmit={saveName}>
          <input aria-label="Display name" name="name" defaultValue={displayName} maxLength={32} required autoFocus />
          <button className="primary-button" type="submit">Save name</button>
        </form>
      </Modal>}
    </div>
  )
}

// /b/new: a guest gets a local board, a signed-in host a room they own.
function NewBoard() {
  const account = useAccount()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    async function open() {
      if (account) {
        const result = await createRoom()
        if (cancelled) return
        if (result.ok) return location.replace(`/r/${result.roomId}`)
        if (result.status === 401) await dropSession()
        else if (result.status !== 429 && result.status !== 507) return setFailed(true)
      }
      location.replace(`/b/${createLocalBoard()}`)
    }
    open().catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [])
  if (!failed) return <div className="placeholder" role="status">Opening a blank board…</div>
  return <main className="invalid-room" role="alert"><h1>Could not create a board</h1><p>Try again in a moment.</p><a href="/">Back to Zort</a></main>
}

// /r/demo opens the current demo room. The server starts a new one after each session.
function DemoRedirect() {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    fetch('/api/demo')
      .then(async (response) => {
        const { roomId } = await response.json() as { roomId?: unknown }
        if (!response.ok || typeof roomId !== 'string' || !roomIdPattern.test(roomId)) throw new Error('No demo')
        location.replace(`/r/${roomId}${location.search}`)
      })
      .catch(() => setFailed(true))
  }, [])
  if (!failed) return <div className="placeholder" role="status">Opening the example board…</div>
  return <main className="invalid-room" role="alert"><h1>The example board is unavailable</h1><a href="/b/new">Open a blank board</a></main>
}

export function App() {
  if (roomPath === 'demo') return <DemoRedirect />
  if (localPath === 'new') return <NewBoard />
  if (localPath && roomIdPattern.test(localPath)) {
    // A local board that was shared now lives in its room.
    const movedTo = findLocalBoard(localPath)?.roomId
    if (movedTo) {
      location.replace(`/r/${movedTo}`)
      return null
    }
    return <ReactFlowProvider><Workspace key={localPath} target={{ kind: 'local', id: localPath }} /></ReactFlowProvider>
  }
  if (!roomPath || !roomIdPattern.test(roomPath)) return <main className="invalid-room"><h1>Board unavailable</h1><a href="/r/demo">Open the example board</a></main>
  return <ReactFlowProvider><Workspace key={roomPath} target={{ kind: 'room', id: roomPath }} /></ReactFlowProvider>
}
