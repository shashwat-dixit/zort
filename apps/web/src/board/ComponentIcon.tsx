import { useState } from 'react'
import { componentFor } from './components'

export function ComponentIcon({ kind, className, size }: { kind: string; className: string; size: number }) {
  const { icon: Icon, logo, tone } = componentFor(kind)
  const [failedLogo, setFailedLogo] = useState<string>()
  return <span className={`${className} tone-${tone}`} aria-hidden>
    {logo && failedLogo !== logo
      ? <img className="component-logo" src={`/technology/${logo}`} alt="" onError={() => setFailedLogo(logo)} />
      : <Icon size={size} strokeWidth={1.85} />}
  </span>
}
