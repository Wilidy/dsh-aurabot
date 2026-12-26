import * as React from 'react'
import { Button } from '../openaffectui/ui/Button'
import { playMotion } from '../core/ui/interaction.ts'

const folds = [
  [
    'M4 12 Q2 11 4 10.4 L26 3.8 Q29 3 28 6 L21 28 Q20.4 30 19.3 28 L14 18 Q13.8 17.5 13.2 17.2 Z',
    'M4 11 Q2 10 4 10 L28 9 Q30 9 28 11 L9 23 Q7 24 8 22 L12 16 Q12.5 15 11 14.5 Z',
    'M4 9 Q2 7 5 7.4 L29 11 Q31 11.4 29 13 L9 27 Q7 28 8 26 L11 16 Q11.2 15.4 10.5 15 Z',
  ],
  ['M14 18 L27.5 4.5', 'M12 15 L28 10', 'M11 15.5 L29 12'],
  ['M14 18 L14 18 L14 18', 'M12 15 L9 22 L15 18', 'M11 15.5 L16 22 L17 14.5'],
]

export function FoldSend({ sequence, disabled, pending }: {
  sequence: number; disabled: boolean; pending: boolean
}) {
  const paper = React.useRef<HTMLSpanElement>(null)
  const last = React.useRef(sequence)
  React.useLayoutEffect(() => {
    const node = paper.current
    if (!node || last.current === sequence) return
    last.current = sequence
    const flight = playMotion(node, [
      { transform: 'none', opacity: 1 },
      { transform: 'translate(-4px,2px) rotate(-16deg) scale(.88)', opacity: 1, offset: .2 },
      { transform: 'translate(4px,-3px) rotate(-6deg) scale(1.08)', opacity: 1, offset: .43 },
      { transform: 'translate(21px,-22px) rotate(-33deg) scale(.6)', opacity: 0, offset: .68 },
      { transform: 'translate(-3px,4px) scale(.65)', opacity: 0, offset: .69 },
      { transform: 'none', opacity: 1 },
    ], { duration: 550, easing: 'ease-in-out' })
    if (!flight) return
    const paths: Animation[] = []
    if (node.ownerDocument.defaultView?.CSS?.supports?.('d', 'path("M0 0 L1 1")')) {
      node.querySelectorAll('path').forEach((path, i) => {
        if (!path.animate || !folds[i]) return
        paths.push(path.animate([...folds[i], folds[i][2]].map(d => ({ d: 'path("' + d + '")' })),
          { duration: 375, easing: 'ease-in-out' }))
      })
    }
    return () => { flight.cancel(); paths.forEach(a => a.cancel()) }
  }, [sequence])
  const label = pending ? '发送中' : '发送消息'
  return <Button type="submit" variant="ghost" disabled={disabled} className="ab-fold-send"
    aria-label={label} aria-busy={pending || undefined} title={label} onMouseDown={e => e.preventDefault()}>
    <span ref={paper} aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.15">
        {folds.map(([d], i) => <path key={i} d={d} fill="currentColor" fillOpacity={i === 2 ? .29 : 0}
          strokeWidth={i === 2 ? 1.45 : 2.15} />)}
      </svg>
    </span>
  </Button>
}
