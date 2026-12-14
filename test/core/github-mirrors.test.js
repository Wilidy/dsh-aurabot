import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  customMirrorAddress,
  customMirrorProblem,
  hasMirrorRoute,
  proxyOptions,
} from '../../src/core/config/github-mirrors.ts'
import { githubDownload } from '../../src/core/net/github-download.ts'

test('自定义镜像：校验、去重、只在有内容时写入配置', () => {
  assert.deepEqual(proxyOptions({ proxyEnabled: false, proxies: ['hk'] }), {
    proxyEnabled: false,
    proxies: ['hk'],
  })
  const options = proxyOptions({
    proxies: [],
    custom: [
      { url: ' https://a.example/ ' },
      { url: 'https://a.example/', scope: 'all' },
      'https://b.example/{url}',
      { url: 'http://c.example/' },
      { url: 'not a url' },
      { url: 'https://d.example/', scope: 'bogus' },
    ],
  })
  assert.deepEqual(options.custom, [
    { url: 'https://a.example/', scope: 'all' },
    { url: 'https://b.example/{url}', scope: 'all' },
    { url: 'https://d.example/', scope: 'all' },
  ])
  assert.match(customMirrorProblem('http://x.example/'), /https/)
  assert.equal(customMirrorProblem('https://x.example{path}'), '')
  assert.equal(hasMirrorRoute({ proxies: [], custom: [{ url: 'https://a.example/' }] }), true)
  assert.equal(hasMirrorRoute({ proxies: [], custom: [{ url: 'https://a.example/', scope: 'notrainmeow' }] }), false)
})

test('自定义镜像地址的三种写法', () => {
  const src = 'https://github.com/o/r/releases/download/v1/a.zip'
  assert.equal(customMirrorAddress('https://p.example', src), 'https://p.example/' + src)
  assert.equal(customMirrorAddress('https://p.example/?u={url}', src), 'https://p.example/?u=' + src)
  assert.equal(
    customMirrorAddress('https://m.example{path}', src),
    'https://m.example/o/r/releases/download/v1/a.zip',
  )
})

test('GitHub 下载和自定义镜像并行，取先成功的', async () => {
  const url = 'https://raw.githubusercontent.com/o/r/main/a.json'
  const seen = []
  const body = await githubDownload(
    {
      fetcher: async (address, init) => {
        seen.push(address)
        if (address.startsWith('https://my.example/')) return Response.json({ ok: 'mirror' })
        return new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
        )
      },
      mirrors: { proxyEnabled: true, proxies: [], custom: [{ url: 'https://my.example/', scope: 'github' }] },
    },
    url,
    {},
    async (response) => response.json(),
  )
  assert.equal(body.ok, 'mirror')
  assert.deepEqual(seen.sort(), ['https://my.example/' + url, url].sort())
})
