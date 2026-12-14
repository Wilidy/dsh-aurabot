import { modelReasoning, modelVision } from './index.ts'
import { modelCatalog } from './availability.ts'

export async function listHostModels(dsh) {
  const catalog = await modelCatalog(dsh)
  const rows = []
  for (const { provider, model, name } of catalog?.rows || []) {
    rows.push({
      provider, model, name,
      reasoning: await modelReasoning(dsh, provider, model),
      vision: await modelVision(dsh, provider, model),
    })
  }
  return rows
}
