export function alternativeConfigured(
  keys: string[] | undefined,
  values: Record<string, unknown>,
  savedFlags?: Record<string, unknown>,
): boolean {
  return (
    !!keys?.length &&
    keys.every((key) => {
      const value = values[key]
      return (
        (typeof value === 'string' && !!value.trim()) ||
        (value !== null && savedFlags?.[key + 'Set'] === true)
      )
    })
  )
}
