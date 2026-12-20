// Lists the boards kept in this browser. The board app writes the index (`zort:boards`).
// Cognito sign-in runs on localhost only, and the board list is per origin. Match the board app.
if (location.hostname === "127.0.0.1") location.replace(location.href.replace("//127.0.0.1", "//localhost"))

type LocalBoard = { id: string; title: string; updatedAt: number }

const boardIdPattern = /^[a-zA-Z0-9_-]{1,48}$/

function readBoards(): LocalBoard[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('zort:boards') ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((board): board is LocalBoard => typeof board?.id === 'string' && boardIdPattern.test(board.id)
        && typeof board.title === 'string' && Number.isFinite(board.updatedAt))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 6)
  } catch {
    return []
  }
}

const edited = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

const panel = document.querySelector<HTMLElement>('[data-boards]')
const list = panel?.querySelector('ul')
const boards = readBoards()

if (panel && list && boards.length) {
  for (const board of boards) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    link.href = `/b/${board.id}`
    const title = document.createElement('strong')
    title.textContent = board.title.trim() || 'Untitled board'
    const when = document.createElement('span')
    when.textContent = `Edited ${edited.format(board.updatedAt)}`
    link.append(title, when)
    item.append(link)
    list.append(item)
  }
  panel.hidden = false
  document.querySelector<HTMLElement>('[data-boards-link]')?.removeAttribute('hidden')
}

