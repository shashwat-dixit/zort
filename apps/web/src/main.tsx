import { createRoot } from 'react-dom/client'
import '@xyflow/react/dist/style.css'
import './styles.css'
import { App } from './App'
import { completeSignIn, initAuth } from './auth'
import { prefillDisplayName } from './board/useRoom'

async function start() {
  await initAuth()
  if (location.pathname === '/callback') {
    // Never render the board on /callback. Finish sign-in, then open the page it started from.
    const { returnTo, account } = await completeSignIn()
    if (account) prefillDisplayName(account.name)
    location.replace(returnTo)
    return
  }
  createRoot(document.getElementById('root')!).render(<App />)
}

// Cognito allows plain http only for localhost, so sign-in must run on localhost (D9).
if (location.hostname === '127.0.0.1') {
  location.replace(`${location.protocol}//localhost${location.port ? `:${location.port}` : ''}${location.pathname}${location.search}${location.hash}`)
} else {
  void start()
}
