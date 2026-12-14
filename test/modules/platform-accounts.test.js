import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import {
  createSessions,
  desktopAvailable,
} from '../../packages/modules/platform-accounts/sessions.ts'
import { checkOrigin } from '../../packages/modules/platform-accounts/sites.ts'

function fixture(t) {
  const controller = new AbortController()
  const cleanup = [],
    launches = []
  const display = process.env.DISPLAY
  if (!desktopAvailable()) process.env.DISPLAY = ':test'
  const ctx = {
    signal: controller.signal,
    dataDir: (...p) => p.join('/'),
    puppeteer: {
      touch() {},
      async launch(opts) {
        const page = Object.assign(new EventEmitter(), {
          url: () => 'about:blank',
          isClosed: () => false,
          bringToFront: async () => {
            page.focused = true
          },
          evaluate: async (script) => (typeof script === 'string' ? '完成' : page.state),
          state: 'public',
        })
        launches.push({ ...opts, page })
        return Object.assign(new EventEmitter(), {
          pages: async () => [page],
          async close() {
            page.emit('close')
            this.emit('disconnected')
          },
        })
      },
    },
    on: (event, fn) => {
      if (event === 'dispose') cleanup.push(fn)
    },
  }
  t.after(async () => {
    controller.abort()
    for (const dispose of cleanup) await dispose()
    if (display === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = display
  })
  return { ctx, controller, launches }
}

test('仅允许指定站点，按平台隔离资料，同站并发互斥，取消与异常释放锁', async (t) => {
  const { ctx, launches, controller } = fixture(t)
  const service = createSessions(ctx)
  for (const url of [
    'http://www.douyin.com',
    'https://www.douyin.com.evil.invalid',
    'https://q@www.douyin.com',
    'file:///test',
  ])
    assert.throws(() => checkOrigin('抖音', url))
  assert.throws(() => service.status('__proto__'))
  await service.withPage('抖音', async (page) => {
    await assert.rejects(
      service.withPage('抖音', async () => {}),
      /正在使用/,
    )
    await assert.rejects(page.goto('https://example.com/'), /站外/)
    await service.withPage('小红书', async () => {})
  })
  await assert.rejects(
    service.withPage('抖音', async () => {
      throw Error('人工验证')
    }),
    /人工验证/,
  )
  assert.equal(service.status('抖音').busy, false)
  await service.withPage('抖音', async () => {})
  assert.ok(launches.every((r) => r.headless === false && r.defaultViewport === null))
  assert.equal(launches[0].userDataDir, launches[2].userDataDir)
  assert.notEqual(launches[0].userDataDir, launches[1].userDataDir)
  controller.abort()
  await assert.rejects(
    service.withPage('抖音', async () => {}),
    { name: 'AbortError' },
  )
})

test('宿主机原窗口验证，完成后恢复原任务并复用窗口，关闭时回收', async (t) => {
  const { ctx, launches } = fixture(t)
  const service = createSessions(ctx)
  const paused = Promise.withResolvers()
  let reads = 0
  const job = service.withPage(
    '抖音',
    async (page) => {
      reads++
      launches[0].page.url = () => 'https://www.douyin.com/video/123'
      launches[0].page.state = 'verify'
      return page.evaluate('read()')
    },
    ctx.signal,
    paused.resolve,
  )
  assert.equal(await paused.promise, 'verify')
  assert.equal(service.status('抖音').pending, 'desktop')
  await service.openLogin('抖音')
  assert.ok(launches[0].page.focused)
  launches[0].page.state = 'public'
  assert.equal(await job, '完成')
  assert.equal(reads, 1)
  assert.equal(service.status('抖音').pending, null)
  await service.withPage('抖音', async (page) => assert.match(page.url(), /video\/123/))
  assert.equal(launches.length, 1)
  await service.clear('抖音')
  assert.equal(service.status('抖音').windowOpen, false)
})

test('取消人工验证会中止等待并释放锁', async (t) => {
  const { ctx, launches } = fixture(t)
  const service = createSessions(ctx)
  const paused = Promise.withResolvers()
  const job = service.withPage(
    '红果短剧',
    async (page) => {
      launches[0].page.url = () => 'https://hongguoduanju.com/rank/hot-drama'
      launches[0].page.state = 'login'
      return page.evaluate('read()')
    },
    ctx.signal,
    paused.resolve,
  )
  assert.equal(await paused.promise, 'login')
  const rejected = assert.rejects(job, { name: 'AbortError' })
  await service.clear('红果短剧')
  await rejected
  assert.equal(service.status('红果短剧').busy, false)
  assert.equal(service.status('红果短剧').windowOpen, false)
})

test('Linux 没有桌面时不会回退到无头浏览', async (t) => {
  const { ctx, launches } = fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  const wayland = process.env.WAYLAND_DISPLAY
  delete process.env.DISPLAY
  delete process.env.WAYLAND_DISPLAY
  t.after(() => {
    if (wayland !== undefined) process.env.WAYLAND_DISPLAY = wayland
  })
  await assert.rejects(createSessions(ctx).openLogin('抖音'), /桌面/)
  assert.equal(launches.length, 0)
  process.env.WAYLAND_DISPLAY = 'wayland-0'
  assert.equal(desktopAvailable(), true)
  delete process.env.WAYLAND_DISPLAY
  process.env.DISPLAY = ':0'
  assert.equal(desktopAvailable(), true)
})
