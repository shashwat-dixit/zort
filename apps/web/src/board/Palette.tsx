import { ChevronDown, Plus } from 'lucide-react'
import type { NodeKind } from '@zort/board'
import { ComponentIcon } from './ComponentIcon'
import { commonGroups, componentGroups, specializedGroups } from './components'

type PaletteProps = {
  disabled: boolean
  onAdd: (kind: NodeKind) => void
}

function PaletteGroups({ groups, disabled, onAdd }: PaletteProps & { groups: readonly (keyof typeof componentGroups)[] }) {
  return groups.map((group) => (
    <div className="palette-group" role="group" aria-label={group} key={group}>
      <h3>{group}</h3>
      {componentGroups[group]?.map(({ kind, label, displayLabel, description }) => (
        <button key={kind} className="palette-button" onClick={() => onAdd(kind)} disabled={disabled} aria-label={`Add ${label}`}>
          <ComponentIcon kind={kind} className="palette-icon" size={17} />
          <span><strong>{displayLabel}</strong><small>{description}</small></span>
          <Plus className="palette-plus" size={14} />
        </button>
      ))}
    </div>
  ))
}

export function Palette(props: PaletteProps) {
  return (
    <div className="component-palette" onKeyDown={(event) => event.stopPropagation()}>
      <PaletteGroups groups={commonGroups} {...props} />
      <details className="more-components">
        <summary>More components <ChevronDown size={15} aria-hidden="true" /></summary>
        <PaletteGroups groups={specializedGroups} {...props} />
      </details>
    </div>
  )
}
