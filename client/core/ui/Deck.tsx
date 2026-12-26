import type { ReactNode } from 'react'
import React, { useState } from './react.ts'
import { CoverFlow } from '../../affectui/CoverFlow.tsx'

type Item = { id: string; label: string }

export function Deck<T extends Item>({
  label, items, initial, controlsFirst = false, reflection = false, renderCard, renderActions, activate,
}: {
  label: string
  items: T[]
  initial?: string
  controlsFirst?: boolean
  reflection?: boolean
  renderCard: (item: T, near: boolean) => ReactNode
  renderActions?: (item: T) => ReactNode
  activate: (item: T) => void
}) {
  const [current, setCurrent] = useState(initial)
  if (!items.length) return null
  const index = Math.max(0, items.findIndex(item => item.id === current))
  return (
    <section className="ab-deck" data-ui="deck" aria-label={label}>
      <CoverFlow
        key={JSON.stringify(items.map(item => item.id))}
        headerActions={controlsFirst ? renderActions?.(items[index]) : undefined}
        aria-label={label}
        items={items.map((item, i) => ({
          id: item.id, title: item.label,
          cover: Math.abs(i - index) <= 7 ? renderCard(item, Math.abs(i - index) <= 3) : null,
        }))}
        defaultIndex={index}
        onIndexChange={i => setCurrent(items[i]?.id)}
        onSelect={(_, i) => activate(items[i])}
        itemWidth={240} itemHeight={320}
        controls={items.length > 1} ticks={items.length > 1} reflection={reflection}
      />
      {!controlsFirst && renderActions?.(items[index])}
    </section>
  )
}
