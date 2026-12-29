import { sep } from 'node:path'
import { isHostOwner } from '../../src/core/runtime/host-owner.ts'
import { prepareDirectory } from '../../src/core/store/storage-setup.ts'
import { defaultStorageBase, storageFolder } from '../../src/core/store/version-root.ts'
import { PREFIX, VERSION } from './app-info.ts'
import { createHttp } from './http.ts'
import { openNativeFileDialog } from './panel/system/schema-files.ts'

// 首次运行只提供引导接口。选择完成后先注销临时路由，再由正常面板接手。
export function registerStorageSetup(ctx, start: (base: string, dispose: () => void) => void) {
  const { registerRoute, readBody } = createHttp({
    ctx, getConfig: () => ({ enabled: true }), log: ctx.logger, prefix: PREFIX,
  })
  const directory = defaultStorageBase()
  const routes: Array<() => void> = []
  let picking = false
  const dispose = () => {
    for (const off of routes.splice(0)) off()
  }
  function post(path: string, handler) {
    routes.push(registerRoute('/panel/storage/' + path, async req => {
      if (req.method !== 'POST' || !/^application\/json\b/i.test(req.headers?.['content-type'] || ''))
        return { ok: false, message: '请通过面板设置数据文件夹。' }
      const body = await readBody(req)
      if (!isHostOwner(ctx, req)) return { ok: false, message: '请使用 DSH 所有者身份设置数据文件夹。' }
      if (!routes.length) return { ok: false, message: '设置已结束，请刷新面板。' }
      return handler(body)
    }))
  }
  ctx.effect(() => {
    try {
      routes.push(registerRoute('/panel/bootstrap', () => ({
        ok: true, version: VERSION, storageSetup: { directory, folder: storageFolder, sep },
      })))
      post('pick', async () => {
        if (picking) return { ok: false, message: '已在宿主机上打开选择窗口。' }
        picking = true
        try {
          return await openNativeFileDialog({
            title: '选择 AuraBot 数据文件夹', directoryOnly: true, filters: [], initialDir: directory,
          })
        } finally {
          picking = false
        }
      })
      post('select', body => {
        start(prepareDirectory(body.directory), dispose)
        return { ok: true }
      })
      return dispose
    } catch (error) {
      dispose()
      throw error
    }
  }, 'aurabot: 首次设置数据文件夹')
}
