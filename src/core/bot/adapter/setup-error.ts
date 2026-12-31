// Built-in adapters are also shipped as independent bundles. Their Error constructors
// differ from the host's, so mark only deliberately public messages across that boundary.
const publicHint = Symbol.for('aurabot.adapter.setupHint')

export class AdapterSetupError extends Error {
  readonly [publicHint]: string
  constructor(hint: string) {
    super(hint)
    this[publicHint] = hint
  }
}

export function adapterSetupHint(error: unknown): string {
  const hint = (error as AdapterSetupError | undefined)?.[publicHint]
  return typeof hint === 'string' ? hint : ''
}
