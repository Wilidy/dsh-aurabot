import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { parseImportedPersonaMarkdown, serializePersonaFrontMatter } from '../../src/persona/frontmatter.ts'
import { readPersona, savePersona } from '../../src/persona/personas.ts'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'

export function registerMarkdownTests({ withTempDataDir, mountPersonaPanel, flush, findAll, text }) {
  test('parseImportedPersonaMarkdown 与 serializePersonaFrontMatter：字段顺序固定、无头回退与错误明细', () => {
    const serialized = serializePersonaFrontMatter({
      id: 'miko',
      name: '星野巫女',
      description: '神社里的安静女孩',
      tags: ['温柔', '治愈'],
      wakeWords: ['星野', '巫女', '小星'],
      body: '你是星野。\n\n【打字习惯】\n- 轻声细语。',
    })
    assert.equal(
      serialized,
      '---\nname: 星野巫女\ndescription: 神社里的安静女孩\ntags: [温柔, 治愈]\nwakeWords: [星野, 巫女, 小星]\n---\n\n你是星野。\n\n【打字习惯】\n- 轻声细语。\n',
    )

    const okFull = parseImportedPersonaMarkdown('miko.md', serialized)
    assert.equal(okFull.ok, true)
    assert.equal(okFull.id, 'miko')
    assert.equal(okFull.name, '星野巫女')
    assert.equal(okFull.description, '神社里的安静女孩')
    assert.deepEqual(okFull.tags, ['温柔', '治愈'])
    assert.deepEqual(okFull.wakeWords, ['星野', '巫女', '小星'])
    assert.match(okFull.body, /^你是星野。/)

    const okNoFm = parseImportedPersonaMarkdown('小猫咪.md', '你是一只爱打盹的小猫咪。')
    assert.equal(okNoFm.ok, true)
    assert.equal(okNoFm.name, '小猫咪')
    assert.equal(okNoFm.description, '')
    assert.deepEqual(okNoFm.tags, [])
    assert.deepEqual(okNoFm.wakeWords, [])
    assert.equal(okNoFm.body, '你是一只爱打盹的小猫咪。')

    const emptyRes = parseImportedPersonaMarkdown('empty.md', '   \n  ')
    assert.equal(emptyRes.ok, false)
    assert.match(emptyRes.error, /文件为空/)

    const noCloseRes = parseImportedPersonaMarkdown('bad.md', '---\nname: 残缺\ntags: [a]\n忘记闭合')
    assert.equal(noCloseRes.ok, false)
    assert.match(noCloseRes.error, /格式错误/)

    const badLineRes = parseImportedPersonaMarkdown(
      'bad2.md',
      '---\nname: 坏行\n这不是键值对\n---\n\n正文',
    )
    assert.equal(badLineRes.ok, false)
    assert.match(badLineRes.error, /格式错误/)

    const badBracketRes = parseImportedPersonaMarkdown(
      'bad3.md',
      '---\nname: 坏括号\nwakeWords: [未闭合\n---\n\n正文',
    )
    assert.equal(badBracketRes.ok, false)
    assert.match(badBracketRes.error, /格式错误/)

    const emptyBodyRes = parseImportedPersonaMarkdown(
      'nobody.md',
      '---\nname: 空正文\nwakeWords: [词]\n---\n\n   ',
    )
    assert.equal(emptyBodyRes.ok, false)
    assert.match(emptyBodyRes.error, /正文为空/)
  })

  test('后端 /persona/save 在 createOnly 模式下拒绝覆盖已有 ID，新建保存后文件格式可无损重读', async (t) => {
    withTempDataDir(t)
    savePersona('dafeiyu', {
      name: '大肥鱼',
      description: '原版',
      tags: ['可爱'],
      wakeWords: ['大肥鱼'],
      body: '原版正文。',
    })

    const routes = new Map()
    const cfg = normalize({ persona: { current: 'dafeiyu' } })
    registerPersonaRoutes({
      http: {
        send() {},
        route: (path, handler) => routes.set(path, handler),
        query: (req) => req.query || {},
        readRaw: async (req) => Buffer.from(JSON.stringify(req.body || {})),
        readBody: async (req) => req.body || {},
      },
      ctx: {},
      generate: async () => '',
      getConfig: () => cfg,
      setConfig() {},
      bridge: { refresh() {} },
      use: () => null,
      hub: { busy: () => false },
      log: { info() {}, warn() {} },
      community: {},
    })

    const conflict = await routes.get('/persona/save')(
      {
        method: 'POST',
        body: {
          id: 'dafeiyu',
          createOnly: true,
          name: '企图覆盖',
          body: '覆盖正文',
        },
      },
      {},
    )
    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, 'PERSONA_EXISTS')
    assert.equal(readPersona('dafeiyu').body, '原版正文。')

    const created = await routes.get('/persona/save')(
      {
        method: 'POST',
        body: {
          id: 'starlight',
          createOnly: true,
          name: '星光',
          description: '夜空里的声音',
          tags: ['温柔', '治愈'],
          wakeWords: ['星光', '小星'],
          body: '你是星光。',
        },
      },
      {},
    )
    assert.equal(created.ok, true)
    const disk = readFileSync(join(dataDir('personas'), 'starlight', 'starlight.md'), 'utf8')
    assert.equal(
      disk,
      '---\nname: 星光\ndescription: 夜空里的声音\ntags: [温柔, 治愈]\nwakeWords: [星光, 小星]\n---\n\n你是星光。\n',
    )
    const reread = readPersona('starlight')
    assert.deepEqual(reread.wakeWords, ['星光', '小星'])
    assert.equal(reread.description, '夜空里的声音')
  })

  test('人格编辑器：唤醒词与草稿恢复、导入完整/无头/冲突/错误 Markdown 全流程', async () => {
    const personas = {
      dafeiyu: {
        id: 'dafeiyu',
        name: '大肥鱼',
        description: '一条鱼',
        tags: ['可爱'],
        wakeWords: ['大肥鱼', '肥鱼'],
        body: '你是大肥鱼。\n\n【性格】\n- 活泼。',
      },
    }
    let confirms = 0
    const ui = mountPersonaPanel(
      {
        st: {
          config: { persona: { current: 'dafeiyu' } },
          personas: [
            {
              id: 'dafeiyu',
              name: '大肥鱼',
              tags: ['可爱'],
              wakeWords: ['大肥鱼', '肥鱼'],
              chars: 15,
            },
          ],
          persona: { current: 'dafeiyu', dataOwner: 'dafeiyu', claimPending: false },
          modules: [],
        },
        draft: { persona: { current: 'dafeiyu' } },
        setDraft() {},
        reloadAccounts() {},
      },
      (call) => {
        if (call.path.startsWith('/persona/get?id=')) {
          const id = decodeURIComponent(call.path.split('id=')[1])
          return personas[id]
            ? { ok: true, persona: personas[id], look: { appearance: '', source: 'manual' } }
            : { ok: false, message: '没有这个人格' }
        }
        if (call.path === '/personas') {
          return {
            ok: true,
            current: 'dafeiyu',
            list: Object.values(personas).map((p) => ({
              id: p.id,
              name: p.name,
              tags: p.tags,
              wakeWords: p.wakeWords,
              chars: p.body.length,
            })),
          }
        }
        if (call.path === '/persona/save') {
          if (call.body.createOnly && personas[call.body.id]) {
            return {
              ok: false,
              code: 'PERSONA_EXISTS',
              message: '本机已有这个 ID 的人格，请修改人格 ID 后再保存',
            }
          }
          personas[call.body.id] = {
            id: call.body.id,
            name: call.body.name,
            description: call.body.description || '',
            tags: call.body.tags || [],
            wakeWords: call.body.wakeWords || [],
            body: call.body.body,
          }
          return {
            ok: true,
            persona: personas[call.body.id],
            look: { appearance: '' },
            message: '人格已保存',
          }
        }
        return { ok: true, list: [personas.dafeiyu] }
      },
      () => ++confirms > 1,
    )

    ui.render()
    await flush()
    let tree = ui.render()
    assert.equal(ui.calls.some(c => c.path.startsWith('/persona/get?')), false, '浏览卡包时不加载编辑器正文')
    const titleButtons = findAll(tree, n => n.type === 'button' && n.props['aria-label']?.startsWith('打开人格卡'))
    assert.equal(titleButtons.length, 1)
    assert.match(text(tree), /导入人格文件.*打开人格文件夹.*新建人格.*编辑人格.*删除人格.*设为默认人格/s)
    titleButtons[0].props.onClick()
    ui.render()
    await flush()
    tree = ui.render()
    const content = text(tree)
    assert.ok(content.indexOf('名字') < content.indexOf('人格简介'))
    assert.ok(content.indexOf('人格简介') < content.indexOf('标签'))
    assert.ok(content.indexOf('标签') < content.indexOf('唤醒词'))
    const wakeInput = findAll(
      tree,
      (n) => n.type === 'input' && n.props.placeholder?.includes('大肥鱼'),
    )[0]
    assert.equal(wakeInput.props.value, '大肥鱼，肥鱼')

    wakeInput.props.onChange({ target: { value: '大肥鱼，肥鱼，小鱼干' } })
    tree = ui.render()
    const draftSaved = JSON.parse(ui.storage.get('aurabot.persona.draft.dafeiyu'))
    assert.equal(draftSaved.wakeWords, '大肥鱼，肥鱼，小鱼干')

    await findAll(tree, n => n.type === 'button' && text(n) === '返回人格卡包')[0].props.onClick()
    tree = ui.render()
    const fileInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'file')[0]
    assert.ok(fileInput, '应存在导入 Markdown 的文件选择器')
    await fileInput.props.onChange({
      target: { files: [{ name: 'empty.md', text: async () => '   ' }], value: 'empty.md' },
    })
    tree = ui.render()
    assert.match(text(tree), /导入失败：Markdown 文件为空/)

    const importedMd = [
      '---',
      'name: 导入版大肥鱼',
      'authority: example-creator',
      'description: 来自外部文件',
      'appearance: 蓝色短发',
      'tags: [导入, 可爱]',
      'wakeWords: [海鱼, 小海鱼]',
      '---',
      '',
      '你是导入版大肥鱼。\n\n【性格】\n- 更爱冒险。',
    ].join('\n')
    await fileInput.props.onChange({
      target: { files: [{ name: 'dafeiyu.md', text: async () => importedMd }], value: 'dafeiyu.md' },
    })
    tree = ui.render()
    assert.match(text(tree), /人格 ID「dafeiyu」已存在/)
    const idInput = findAll(tree, (n) => n.type === 'input' && n.props['aria-label'] === '人格 ID')[0]
    assert.equal(idInput.props.value, 'dafeiyu')
    const wakeAfterImport = findAll(
      tree,
      (n) => n.type === 'input' && n.props.placeholder?.includes('大肥鱼'),
    )[0]
    assert.equal(wakeAfterImport.props.value, '海鱼，小海鱼')
    assert.equal(ui.edits.size, 1)
    assert.equal(await ui.save(), false, 'ID 冲突时禁止保存')
    assert.match(
      text(tree),
      /请先保存新人格，再上传人设图/,
      '冲突导入仍按未保存新人格处理，不能操作现有人格的人设图',
    )

    assert.equal(personas.dafeiyu.name, '大肥鱼')
    assert.equal(ui.storage.has('aurabot.persona.draft.dafeiyu'), false, '主动撤销后须清理本地草稿')

    idInput.props.onChange({ target: { value: 'dafeiyu-import' } })
    tree = ui.render()
    assert.equal(await ui.save(), true)
    await flush()
    const saveCall = ui.calls.find((c) => c.path === '/persona/save')
    assert.equal(saveCall.body.id, 'dafeiyu-import')
    assert.equal(saveCall.body.createOnly, true)
    assert.match(saveCall.body.sourceHeader, /authority: example-creator/)
    assert.doesNotMatch(saveCall.body.body, /example-creator/)
    assert.equal(saveCall.body.name, '导入版大肥鱼')
    assert.equal(saveCall.body.description, '来自外部文件')
    assert.equal(saveCall.body.appearance, '蓝色短发')
    assert.deepEqual(saveCall.body.tags, ['导入', '可爱'])
    assert.deepEqual(saveCall.body.wakeWords, ['海鱼', '小海鱼'])
    assert.equal(personas.dafeiyu.name, '大肥鱼', '原有人格未被覆盖')
    assert.equal(personas['dafeiyu-import'].name, '导入版大肥鱼')

    tree = ui.render()
    const remove = findAll(tree, (n) => n.type === 'button' && text(n) === '删除人格')[0]
    assert.ok(remove)
    await remove.props.onClick()
    assert.equal(confirms, 1)
    assert.equal(
      ui.calls.some((c) => c.path === '/persona/delete'),
      false,
    )
    await remove.props.onClick()
    assert.equal(confirms, 2)
    assert.deepEqual(
      ui.calls.filter((c) => c.path === '/persona/delete').map((c) => c.body),
      [{ id: 'dafeiyu-import' }],
    )
    await flush()
    tree = ui.render()
    const fileInput2 = findAll(tree, (n) => n.type === 'input' && n.props.type === 'file')[0]
    await fileInput2.props.onChange({
      target: {
        files: [{ name: '星辰少女.md', text: async () => '你是星辰少女。' }],
        value: '星辰少女.md',
      },
    })
    tree = ui.render()
    const inputs = findAll(tree, (n) => n.type === 'input' && n.props.type !== 'file')

    assert.equal(inputs[1].props.value, '星辰少女')
    assert.equal(inputs[2].props.value, '')
    assert.equal(inputs[3].props.value, '')
    assert.equal(inputs[4].props.value, '')
    const textareas = findAll(tree, (n) => n.type === 'textarea')
    assert.ok(
      textareas.some((n) => n.props.value === '你是星辰少女。'),
      '导入的无头 Markdown 正文应填入分节开场文本框',
    )

    const ui2 = mountPersonaPanel(
      {
        st: {
          config: { persona: { current: 'dafeiyu' } },
          personas: [
            {
              id: 'dafeiyu',
              name: '大肥鱼',
              tags: ['可爱'],
              wakeWords: ['大肥鱼', '肥鱼'],
              chars: 15,
            },
          ],
          persona: { current: 'dafeiyu', dataOwner: 'dafeiyu', claimPending: false },
          modules: [],
        },
        draft: { persona: { current: 'dafeiyu' } },
        setDraft() {},
        refreshConfig() {},
      },
      (call) => {
        if (call.path.startsWith('/persona/get?id=')) {
          return { ok: true, persona: personas.dafeiyu, look: { appearance: '', source: 'manual' } }
        }
        return { ok: true }
      },
    )
    ui2.storage.set('aurabot.persona.draft.dafeiyu', JSON.stringify(draftSaved))
    ui2.render()
    await flush()
    let tree2 = ui2.render()
    findAll(tree2, n => n.type === 'button' && text(n) === '编辑人格')[0].props.onClick()
    ui2.render()
    await flush()
    tree2 = ui2.render()
    const restoreBtn = findAll(tree2, (n) => n.type === 'button' && text(n) === '恢复')[0]
    assert.ok(restoreBtn, '重新进入应提示恢复含 wakeWords 的未保存草稿')
    restoreBtn.props.onClick()
    tree2 = ui2.render()
    const restoredWake = findAll(
      tree2,
      (n) => n.type === 'input' && n.props.placeholder?.includes('大肥鱼'),
    )[0]
    assert.equal(restoredWake.props.value, '大肥鱼，肥鱼，小鱼干')
  })
}
