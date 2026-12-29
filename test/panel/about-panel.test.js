import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readClientFile, readClientSource } from '../helpers/client-source.js'

const src = readClientSource()
const about = readClientFile('tabs/about/Panel.tsx')

test('面板源码契约：「关于」在独立侧栏底部，全局设置固定，组件表与搜索索引都接上了', () => {
  assert.ok(src.includes("{ id: 'about', label: '关于' }"), '缺「关于」页签')
  assert.ok(src.includes("const footer = ['appearance', 'about']"), '底部入口固定为外观、关于')
  assert.ok(src.includes("const PINNED = ['global', ...footer]"), '固定入口不能重复进入分组')
  assert.match(src, /className="v2-foot-actions"[^>]*>\s*(?:<i [^>]+>\s*)*\{item\('appearance'\)\}\s*\{item\('about'\)\}/)
  assert.ok(src.includes("const moreItems = arrange('workbench').filter(id => pages.includes(id))"))
  assert.ok(about.includes('about-first-screen') && about.includes('about-resources'))
  assert.doesNotMatch(about, /<details|QQ 交流群|项目链接/)

  assert.ok(src.includes('about: About'), '组件表缺 about → About 的接线')
  assert.ok(src.includes("about: '关于 关于我们 版本 许可 鸣谢 开源'"), '搜索索引缺「关于」关键词')
  assert.ok(src.includes('function About({ st, openLayoutTour, toast })'), '缺 About 组件')
})

test('关于页的两列布局只作用于信息行，不影响嵌套的版本更新弹窗', () => {
  const css = readClientFile('tabs/about/panel.css')
  assert.match(css, /\.canvas-about dl > div\s*\{/)
  assert.doesNotMatch(css, /\.canvas-about dl\s+div\b/)
})

test('面板源码契约：「关于」页移除核心开发者和贡献者文字描述，只保留贡献者头像与鸣谢文档链接', () => {
  assert.ok(!about.includes('title="核心开发者"'), '不应保留「核心开发者」卡')
  assert.ok(!about.includes('写代码的'), '不应保留贡献者文字名单')
  assert.ok(!about.includes('报问题、提建议的'), '不应保留报问题文字名单')
  assert.ok(about.includes('title="贡献者"'), '应保留贡献者头像卡片')
  assert.ok(about.includes('title="鸣谢与许可"'), '应保留鸣谢与许可卡片')
  assert.ok(
    about.includes('https://aureth-labs.github.io/dsh-aurabot-qq-docs/reference/third-party'),
    '鸣谢与许可应直接提供文档链接',
  )
})

test('面板源码契约：贡献者头像墙走 contrib.rocks 自动更新', () => {
  assert.ok(
    src.includes('https://contrib.rocks/image?repo=aureth-labs/dsh-aurabot&v='),
    '贡献者头像墙地址没了，新人提交就不会自动出现',
  )
  assert.ok(src.includes('referrerPolicy="no-referrer"'), '头像墙要带 no-referrer')
  assert.ok(src.includes('loading="lazy"'), '头像墙要懒加载，别拖慢面板首屏')
})

test('面板源码契约：仓库地址走 aureth-labs 组织，且带模块仓库入口', () => {
  assert.ok(
    src.includes("const repo = 'https://github.com/aureth-labs/dsh-aurabot'"),
    '主仓库地址要指向组织 aureth-labs',
  )
  assert.ok(
    src.includes("const mods = 'https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins'"),
    '模块仓库应指向社区插件源码',
  )
  assert.ok(src.includes("href={mods + '/compare'}"), '「关于」页要有模块提交入口')
})

test('面板源码契约：「关于」页是只读的，不走任何写接口', () => {
  assert.doesNotMatch(about, /\bpost\s*\(/)
  assert.doesNotMatch(about, /savePet\s*\(/)
})
