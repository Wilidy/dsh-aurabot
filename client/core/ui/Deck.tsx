import type { ReactNode } from 'react'
import React, { useState } from './react.ts'
import { CoverFlow } from '../../affectui/CoverFlow.tsx'

type Item = { id: string; label: string }

export function Deck<T extends Item>({
  label, items, initial, controlsFirst = false, reflection = false, renderCard, renderActions, activate, large = false,
}: {
  label: string
  items: T[]
  initial?: string
  controlsFirst?: boolean
  reflection?: boolean
  large?: boolean
  renderCard: (item: T, near: boolean) => ReactNode
  renderActions?: (item: T) => ReactNode
  activate?: (item: T) => void
}) {
  const [current, setCurrent] = useState(initial)
  const [target, setTarget] = useState(initial)
  const selected = items.find(item => item.id === target) ?? items[0]
  const actions = React.useMemo(() => selected && renderActions?.(selected), [renderActions, selected])
  if (!items.length) return null
  const index = Math.max(0, items.findIndex(item => item.id === current))
  return (
    <section className="ab-deck" data-ui="deck" aria-label={label}>
      <CoverFlow
        key={JSON.stringify(items.map(item => item.id))}
        headerActions={controlsFirst ? actions : undefined}
        aria-label={label}
        items={items.map((item, i) => ({
          id: item.id, title: item.label,
          cover: Math.abs(i - index) <= 7 ? renderCard(item, Math.abs(i - index) <= 3) : null,
        }))}
        defaultIndex={index}
        onIndexChange={i => setCurrent(items[i]?.id)}
        onTargetChange={i => setTarget(items[i]?.id)}
        onSelect={activate ? (_, i) => activate(items[i]) : undefined}
        itemWidth={large ? 480 : 240} itemHeight={large ? 640 : 320}
        visibleWidths={large ? 1.6 : 3.2}
        controls={items.length > 1} ticks={items.length > 1} reflection={reflection}
      />
      {!controlsFirst && actions}
    </section>
  )
}
