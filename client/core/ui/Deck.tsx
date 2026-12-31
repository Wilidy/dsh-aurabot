import type { ReactNode } from 'react'
import React, { useState } from './react.ts'
import { CoverFlow } from '../../affectui/CoverFlow.tsx'
import { COVER_RADIUS } from '../../affectui/cover-flow-position.ts'

type Item = { id: string; label: string }

export function Deck<T extends Item>({
  label, items, initial, controlsFirst = false, reflection = false, renderCard, renderActions, activate, large = false, loop = false,
}: {
  label: string
  items: T[]
  initial?: string
  controlsFirst?: boolean
  reflection?: boolean
  large?: boolean
  loop?: boolean
  renderCard: (item: T, near: boolean) => ReactNode
  renderActions?: (item: T) => ReactNode
  activate?: (item: T) => void
}) {
  const [current, setCurrent] = useState(initial)
  const [target, setTarget] = useState(initial)
  // While spinning, edit/delete must operate on the card currently in front.
  const fallback = items.find(item => item.id === initial) ?? items[0]
  const selected = items.find(item => item.id === (loop ? current : target)) ?? fallback
  const actions = React.useMemo(() => selected && renderActions?.(selected), [renderActions, selected])
  if (!items.length) return null
  const index = items.indexOf(items.find(item => item.id === current) ?? fallback)
  return (
    <section className="ab-deck" data-ui="deck" aria-label={label}>
      <CoverFlow
        key={JSON.stringify(items.map(item => item.id))}
        headerActions={controlsFirst ? actions : undefined}
        aria-label={label}
        loop={loop}
        items={items.map((item, i) => {
          const distance = Math.abs(i - index)
          const away = loop ? Math.min(distance, items.length - distance) : distance
          return {
            id: item.id, title: item.label,
            cover: away <= COVER_RADIUS + 1 ? renderCard(item, away <= 3) : null,
          }
        })}
        defaultIndex={index}
        onIndexChange={i => setCurrent(items[i]?.id)}
        onTargetChange={loop ? undefined : i => setTarget(items[i]?.id)}
        onSelect={activate ? (_, i) => activate(items[i]) : undefined}
        itemWidth={large ? 480 : 240} itemHeight={large ? 640 : 320}
        visibleWidths={large ? 1.6 : 3.2}
        sizeRatio={large ? 0.7 : 1}
        controls={items.length > 1} ticks={items.length > 1} reflection={reflection}
      />
      {!controlsFirst && actions}
    </section>
  )
}
