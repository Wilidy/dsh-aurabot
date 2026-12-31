import accents from '../../../src/core/config/appearance.css'
import { affectBase, affectControls } from '../../openaffectui/core-styles.ts'
import buttonHints from './button-hints.css'
import brandMark from './brand-mark.css'
import base from './base-styles.css'
import guide from './guide.css'
import theme from './console-theme.css'
import controls from './console-controls.css'
import fieldActions from './field-actions.css'
import personaCompare from '../../tabs/system/persona-compare.css'
import scopes from '../../tabs/system/scopes.css'
import dependencies from '../../tabs/system/dependencies.css'
import pathPicker from '../../tabs/system/schema-path.css'
import redesign from './redesign.css'
import personas from '../../tabs/system/personas.css'
import market from '../../tabs/system/market.css'
import lattice from '../../react-bits/LatticeLoader.css'
import tide from './tide.css'
import motion from './panel-motion.css'
import components from '../../affectui/components.css'
import segments from '../../affectui/segments.css'
import dialog from '../../affectui/dialog.css'
import themeBridge from '../../affectui/canvas.css'
import coverFlow from '../../affectui/cover-flow.css'
import mediaPlayer from './media-player.css'
import visuals from './visuals.css'
import folds from './folds.css'
import chatBar from './chat-bar.css'
import canvasTheme from './canvas-theme.css'
import canvasReveal from './canvas-reveal.css'
import canvasPanels from './canvas-panels.css'
import canvasNavigation from './canvas-navigation.css'
import canvasResponsive from './canvas-responsive.css'
import { appearanceCss } from '../../../src/core/config/appearance-css.ts'
import { typographyCss } from '../../../src/core/config/typography.ts'

export const CSS = [
  affectBase,
  base,
  guide,
  theme,
  appearanceCss,
  accents,
  controls,
  fieldActions,
  redesign,
  brandMark,
  pathPicker,
  personas,
  tide,
  market,
  lattice,
  canvasTheme,
  canvasReveal,
  canvasPanels,
  canvasNavigation,
  canvasResponsive,
  buttonHints,
  visuals,
  affectControls,
  motion,
  components,
  segments,
  dialog,
  coverFlow,
  themeBridge,
  chatBar,
  mediaPlayer,
  dependencies,
  folds,
  scopes,
  personaCompare,
  typographyCss('.ab-root'),
].join('\n')
