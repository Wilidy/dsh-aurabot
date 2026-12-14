import { Schema, schemaToSettings } from './schema.ts'

export const imageGenStartupFields = schemaToSettings(
  Schema.object({
    apiKey: Schema.string().role('secret').required().title('API Key'),
  }),
)

export function imageOrigin(cfg) {
  const target = cfg.provider === 'custom' ? cfg.custom?.url : cfg.baseUrl
  try {
    return new URL(target).origin
  } catch {
    return String(target || '')
  }
}

export function imageGenSavedFlags(value, saved) {
  return { apiKeySet: !!saved?.apiKeySet && imageOrigin(value) === imageOrigin(saved) }
}
