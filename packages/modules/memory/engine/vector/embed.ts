import { buildTokenizer } from '../../../../../src/core/llm/wordpiece.ts'

import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

type Ort = typeof import('onnxruntime-web/wasm')
type Model = { ort: Ort; session: import('onnxruntime-web/wasm').InferenceSession }
type RuntimeCache = {
  sessions: Map<string, { stamp: string; pending: Promise<Model> }>
}
const key = Symbol.for('aurabot.memory.wasm.v1')
const cache: RuntimeCache = ((globalThis as any)[key] ??= { sessions: new Map() })
async function createSession(file: string): Promise<Model> {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  const session = await ort.InferenceSession.create(await readFile(file), { executionProviders: ['wasm'] })
  return { ort, session }
}

function modelSession(path: string) {
  const file = realpathSync(path)
  const { size, mtimeMs } = statSync(file)
  const stamp = size + ':' + mtimeMs
  const existing = cache.sessions.get(file)
  if (existing?.stamp === stamp) return existing.pending
  const pending = createSession(file)
  cache.sessions.set(file, { stamp, pending })
  pending.catch(() => {
    if (cache.sessions.get(file)?.pending === pending) cache.sessions.delete(file)
  })
  return pending
}

export function createEmbedder(assetsDir) {
  let tokenizer = null
  let model: Model | undefined
  let dim = 512
  let failed = ''

  function probe() {
    try {
      statSync(join(assetsDir, 'model_int8.onnx'))
      statSync(join(assetsDir, 'vocab.txt'))
      failed = ''
    } catch (error) {
      failed = '向量模型文件不可用：' + error.message
    }
    return failed
  }

  function tokenizerOf() {
    if (tokenizer) return tokenizer
    tokenizer = buildTokenizer(readFileSync(join(assetsDir, 'vocab.txt'), 'utf8'))
    return tokenizer
  }

  async function embed(text) {
    model ??= await modelSession(join(assetsDir, 'model_int8.onnx'))
    const { session: s, ort } = model
    const ids = tokenizerOf()(text)
    const big = (arr) =>
      new ort.Tensor(
        'int64',
        BigInt64Array.from(arr, (v: any) => BigInt(v)),
        [1, arr.length],
      )
    const out = await s.run({
      input_ids: big(ids),
      attention_mask: big(ids.map(() => 1)),
      token_type_ids: big(ids.map(() => 0)),
    })
    const first = out[Object.keys(out)[0]]
    const v = Float32Array.from(first.data as Float32Array)

    const dims = Array.isArray(first.dims) ? first.dims : []
    dim = Number(dims[dims.length - 1]) || 512

    const pooled = new Float32Array(dim)
    let norm = 0
    for (let d = 0; d < dim; d++) {
      pooled[d] = v[d]
      norm += pooled[d] * pooled[d]
    }
    norm = Math.sqrt(norm) || 1
    for (let d = 0; d < dim; d++) pooled[d] /= norm
    return pooled
  }

  return {
    embed,

    probe,
    get error() {
      return failed
    },
    get dim() {
      return dim
    },
  }
}
