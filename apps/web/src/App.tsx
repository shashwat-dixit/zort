import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ReactFlowProvider, useReactFlow } from '@xyflow/react'
import {
  ChevronRight, CircleHelp, Clipboard, HardDrive, Link2, Link2Off,
  Network, Plus, Redo2, Shapes, Trash2, Undo2, Users, Wifi, WifiOff, X,
} from 'lucide-react'
import { roomIdPattern } from '@zort/board'
import type { NodeKind } from '@zort/board'
import { Diagram } from './board/Diagram'
import { Palette } from './board/Palette'
import { componentFor } from './board/components'
import { getDisplayName, useRoom } from './board/useRoom'

const roomId = location.pathname === '/' ? 'demo' : location.pathname.match(/^\/r\/([^/]+)\/?$/)?.[1] ?? ''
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

function Workspace() {
  const [displayName, setDisplayName] = useState(getDisplayName)
  const [selection, setSelection] = useState({ nodes: [] as string[], edges: [] as string[] })
  const [dialog, setDialog] = useState<'share' | 'name' | 'components' | null>(null)
  const [panelOpen, setPanelOpen] = useState(() => !matchMedia('(max-width: 760px)').matches)
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [newBoardPath, setNewBoardPath] = useState('')
  const room = useRoom(roomId, displayName)
  const flow = useReactFlow()
  const { board, diagram, status, recovery, participants } = room

  useEffect(() => {
    if (!board) return
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
      if ((event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      if (event.shiftKey) board?.undo.redo()
      else board?.undo.undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [board])

  function openDialog(next: 'share' | 'name' | 'components') {
    setMessage('')
    setDialog(next)
  }

  async function createBoard() {
    if (creating) return
    setCreating(true)
    setCreateError('')
    setNewBoardPath('')
    try {
      const response = await fetch('/api/rooms', { method: 'POST' })
      if (!response.ok) throw new Error('Board unavailable')
      const { roomId: newId } = await response.json()
      if (typeof newId !== 'string' || !roomIdPattern.test(newId)) throw new Error('Invalid room id')
      const path = `/r/${newId}`
      if (room.hasPendingEdits()) {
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

  const shareUrl = new URL(`/r/${roomId}`, location.origin).href
  const selectedNode = diagram?.nodes.find(({ id }) => selection.nodes.includes(id))
  const selectedEdge = selection.edges.length === 1
    ? diagram?.edges.find(({ id }) => id === selection.edges[0])
    : undefined
  const hasBrief = diagram && (diagram.title !== 'Untitled board' || diagram.prompt)
  const statusLabel = {
    joining: 'Joining',
    connected: 'Connected',
    reconnecting: 'Reconnecting',
    unavailable: 'Unavailable',
  }[status]

  return (
    <div className="workspace">
      <header className="topbar">
        <a href="/" className="brand" aria-label="Zort home"><span className="brand-icon"><Network size={20} /></span><span>Zort</span></a>
        <div className="top-divider" />
        <div className="crumb"><span>Workspace</span><ChevronRight size={13} /><strong>{diagram?.title ?? 'Board'}</strong></div>
        <div className="top-actions">
          <span className={`room-status ${status}`} role="status">
            {status === 'connected' || status === 'joining' ? <Wifi size={14} /> : <WifiOff size={14} />}
            {statusLabel}
          </span>
          <button className="top-button" onClick={() => void createBoard()} disabled={creating}><Plus size={16} /> <span>{creating ? 'Creating…' : 'New board'}</span></button>
          <button className="primary-button" onClick={() => openDialog('share')}><Link2 size={16} /><span>Share</span></button>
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
            <Palette onAdd={addNode} disabled={!board || status === 'unavailable'} />
            <div className="palette-help"><CircleHelp size={15} /><span>Drag between the round handles to connect components.</span></div>
          </div>
          <button className="icon-button palette-launcher" onClick={() => openDialog('components')} aria-label="Open components" title="Open components">
            <Shapes size={20} />
          </button>
        </aside>

        <main className="editor">
          <div className="editor-toolbar">
            <div className="history-controls">
              <button className="icon-button" aria-label="Undo" title="Undo" disabled={!board?.undo.canUndo()} onClick={() => board?.undo.undo()}><Undo2 size={18} /></button>
              <button className="icon-button" aria-label="Redo" title="Redo" disabled={!board?.undo.canRedo()} onClick={() => board?.undo.redo()}><Redo2 size={18} /></button>
            </div>
            {board && selectedEdge && <div className="connection-tools" aria-label="Connection controls">
              <select
                aria-label="Connector direction"
                value={selectedEdge.direction}
                onChange={(event) => board.setEdgeDirection(selectedEdge.id, event.target.value === 'two-way' ? 'two-way' : 'one-way')}
              >
                <option value="one-way">One-way</option>
                <option value="two-way">Two-way</option>
              </select>
              <button className="disconnect-button" onClick={() => {
                board.remove([], [selectedEdge.id])
                setSelection((current) => ({ ...current, edges: [] }))
              }}><Link2Off size={15} /> Disconnect</button>
            </div>}
            <button className="text-button brief-toggle" aria-expanded={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
              {panelOpen ? 'Hide session panel' : hasBrief ? 'Show session panel' : 'Add title or prompt'}
            </button>
          </div>
          {board && diagram && status !== 'unavailable'
            ? <Diagram board={board} diagram={diagram} selection={selection} setSelection={setSelection} participants={participants} sendCursor={room.setCursor} />
            : <div className="placeholder">{status === 'unavailable' ? 'This board is unavailable.' : 'Opening board…'}</div>}
          {status === 'reconnecting' && (
            <div className="connection-banner" role="status">
              <WifiOff size={16} /> Edits stay on this device until you reconnect.
              {room.hasUnsyncedChanges && <strong>Changes pending sync</strong>}
            </div>
          )}
        </main>

        {panelOpen && (
          <aside className="session-panel" aria-label="Session panel">
            <section className="session-brief">
              <h2>Session brief</h2>
              {board && diagram && status !== 'unavailable' && <>
                <label>Board title
                  <CommitField value={diagram.title} label="Board title" disabled={!room.hasSynced} onCommit={(value) => board.setMeta('title', value)} />
                </label>
                <label>Prompt
                  <CommitField value={diagram.prompt} label="Prompt" multiline disabled={!room.hasSynced} onCommit={(value) => board.setMeta('prompt', value)} />
                </label>
              </>}
            </section>

            {board && (selectedNode || selectedEdge) && (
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

            <section className="recovery-panel">
              <h2><HardDrive size={16} /> Browser recovery</h2>
              <label className="recovery-toggle">
                <input type="checkbox" checked={recovery === 'ready' || recovery === 'loading'} disabled={recovery === 'loading'} onChange={(event) => room.setRecovery(event.target.checked)} />
                <span>Keep a copy on this device</span>
              </label>
              {recovery === 'ready' && <p>The board can recover after a refresh.</p>}
              {recovery === 'unavailable' && <p>Browser storage is unavailable.</p>}
            </section>
          </aside>
        )}
      </div>

      {dialog === 'share' && <Modal title="Share this board" onClose={() => setDialog(null)}>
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

export function App() {
  if (!roomIdPattern.test(roomId)) return <main className="invalid-room"><h1>Board unavailable</h1><a href="/">Open the example board</a></main>
  return <ReactFlowProvider><Workspace /></ReactFlowProvider>
}
