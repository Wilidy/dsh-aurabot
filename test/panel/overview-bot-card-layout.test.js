import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('dashboard bot rows keep identity, mood and actions in independent tracks', () => {
  const panel = readFileSync(new URL('../../client/tabs/overview/Panel.tsx', import.meta.url), 'utf8')
  const styles = readFileSync(new URL('../../client/tabs/overview/panel.css', import.meta.url), 'utf8')
  const theme = readFileSync(new URL('../../client/core/ui/canvas-panels.css', import.meta.url), 'utf8')

  assert.match(panel, /className="canvas-dashboard"[\s\S]*className="ab-ov-bot-row"/)
  assert.match(styles, /grid-template-areas:\s*"identity" "mood" "actions"/)
  assert.match(styles, /\.canvas-dashboard \.ab-bento-bots \.ab-ov-bot-row>\.ab-ov-bot-id[\s\S]*height:\s*auto/)
  assert.match(styles, /\.canvas-dashboard \.ab-bento-bots \.ab-ov-bot-row \.ab-ov-bot-name-line/)
  assert.match(styles, /\.canvas-dashboard \.ab-bento-bots \.ab-ov-bot-row \.ab-ov-bot-info small/)
  assert.match(theme, /\.ab-ov-bot-id,[\s\S]*\.ab-ov-bot-mood \{[\s\S]*writing-mode:\s*horizontal-tb/)
})
