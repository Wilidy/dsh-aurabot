import tokens from './tokens.css'
import surface from './styles/ui.css'
import choice from './styles/choice.css'
import states from './styles/states.css'
import shimmer from './styles/shimmer.css'
import accordion from './styles/accordion.css'
import flashCard from './styles/flash-card.css'
import controls from './canvas-controls.css'

export const affectBase = `@layer ab-affect {${[tokens, surface, choice, states, shimmer, accordion, flashCard].join('\n')}}`
export const affectControls = controls
