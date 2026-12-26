import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { installMemory } from '../helpers/memory-plugin.js'

export function registerProfilesTests({ setup, OWNER, ALICE, BOB, CHARLIE, log }) {
  test('人物墙包含画像、事实及个人梗概，主人优先，详情按 QQ 精确关联', (t) => {
    const s = setup(t)
    const mem = s.make()
    const people = mem.personaOverview()
    assert.deepEqual(
      people.map((p) => p.qq),
      [OWNER, ALICE, BOB, CHARLIE],
    )
    assert.equal(people[0].isOwner, true)
    const alice = people.find((p) => p.qq === ALICE)
    assert.equal(alice.notes, 3, '包括过时的事实')
    assert.equal(alice.lastActive, s.now - 100, '忘记的记录和机器人的话不能算发言')
    assert.equal(alice.style, '话很短')
    assert.equal(people.find((p) => p.qq === BOB).name, '阿杰', '没有画像时用事实里的名字')
    assert.equal(
      people.find((p) => p.qq === BOB).lastActive,
      s.now - 400,
      '关于别人的事实也能记录发言人的活跃时间',
    )
    assert.equal(people.find((p) => p.qq === CHARLIE).notes, 0, '只有梗概的人也会出现')
    assert.deepEqual(
      mem.personaPerson(CHARLIE).gists.map((g) => g.id),
      ['charlie-gist'],
    )
    const detail = mem.personaPerson(ALICE)
    assert.equal(detail.person.qq, ALICE)
    assert.deepEqual(
      new Set(detail.notes.map((m) => m.id)),
      new Set(['alice-fact', 'alice-hearsay', 'alice-old']),
    )
    assert.deepEqual(
      detail.gists.map((g) => g.id),
      ['alice-gist'],
      '群聊整体的梗概不会冒充个人梗概',
    )
    assert.equal(mem.personaPerson(''), null)
    assert.equal(mem.personaPerson('99999999'), null)
  })

  test('保存人物印象只修改允许的字段，保留元数据并递增版本', (t) => {
    const s = setup(t)
    const mem = s.make()
    const longStyle = '健谈'.repeat(120)
    assert.equal(
      mem.savePersonaPerson(ALICE, {
        alias: ' 小明 ',
        style: longStyle,
        persona: '开朗',
        handle: '直接说',
        text: '',
      }).ok,
      true,
    )
    const state = s.state()
    assert.equal(state.rev, 8)
    assert.equal(state.profiles[ALICE].alias, '小明')
    assert.equal(state.profiles[ALICE].text, '')
    assert.equal(state.profiles[ALICE].style, longStyle, '手工保存不能截断长画像')
    assert.equal(state.profiles[ALICE].persona, '开朗')
    assert.equal(state.profiles[ALICE].handle, '直接说')
    assert.equal(state.profiles[ALICE].name, '明明')
    assert.equal(state.profiles[ALICE].extra, '保留')
    assert.equal(state.dirtyProfiles[ALICE], undefined)
    assert.equal(s.make().personaPerson(ALICE).person.alias, '小明', '重建 store 后仍然可读')
    assert.match(
      mem.contextFor({ kind: 'private', userId: ALICE }),
      /称呼：小明/,
      '保存的画像会进入聊天上下文',
    )
    assert.equal(mem.savePersonaPerson('__proto__', { text: '错误' }).ok, false)
    assert.equal(mem.savePersonaPerson(ALICE, { name: '不允许修改' }).ok, false)
    assert.equal(s.state().rev, 8)
    assert.equal(
      mem.savePersonaPerson(BOB, { text: '新档案' }).ok,
      true,
      '只有事实的人也可以新建画像',
    )
    assert.equal(s.state().rev, 9)
  })

  test('群印象按更新时间排列，支持部分修改、清空和重启后读取', (t) => {
    const s = setup(t)
    const mem = s.make()
    const chats = mem.chats()
    assert.deepEqual(
      chats.map((c) => c.chatId),
      ['group:888#qq/adapter-onebot', 'group:777#qq/adapter-onebot'],
    )
    assert.equal(chats[1].name, '绘画群')
    assert.equal(
      mem.saveChat('group:777#qq/adapter-onebot', { vibe: '轻松', topics: '音乐' }).ok,
      true,
    )
    let state = s.state()
    assert.equal(state.rev, 8)
    assert.equal(state.chats['group:777#qq/adapter-onebot'].vibe, '轻松')
    assert.equal(state.chats['group:777#qq/adapter-onebot'].impression, '很友好')
    assert.equal(state.chats['group:777#qq/adapter-onebot'].extra, '保留')
    assert.equal(
      s
        .make()
        .chats()
        .find((c) => c.chatId === 'group:777#qq/adapter-onebot').topics,
      '音乐',
    )
    const group = { kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' }
    assert.match(mem.contextFor(group), /轻松；音乐；很友好/)
    assert.equal(
      mem.saveChat('group:777#qq/adapter-onebot', { vibe: '', topics: '', impression: '' }).ok,
      true,
    )
    assert.doesNotMatch(mem.contextFor(group), /这个群的印象/)
    state = s.state()
    assert.equal(state.rev, 9)
    assert.equal(state.chats['group:777#qq/adapter-onebot'].vibe, '')
    assert.equal(state.chats['group:777#qq/adapter-onebot'].topics, '')
    assert.equal(state.chats['group:777#qq/adapter-onebot'].impression, '')
    assert.equal(state.chats['group:777#qq/adapter-onebot'].extra, '保留')
    assert.equal(
      mem.saveChat('group:777#qq/adapter-onebot', { vibe: '又热闹了' }).ok,
      true,
      '清空后仍能编辑',
    )
    assert.equal(mem.saveChat(`private:${ALICE}#qq/adapter-onebot`, { vibe: '不允许' }).ok, false)
    assert.equal(mem.saveChat('group:888#qq/adapter-onebot', { unexpected: '不允许' }).ok, false)
    assert.equal(s.state().rev, 10)
  })

  test('梗概按发生时间排序，可按聊天、层级和人物筛选；删除会刷新检索索引', (t) => {
    const s = setup(t)
    const mem = s.make()
    assert.deepEqual(
      mem.gists().map((g) => g.id),
      ['group-gist', 'owner-impression', 'alice-gist', 'charlie-gist'],
    )
    assert.deepEqual(
      mem.gists({ chatId: 'group:777#qq/adapter-onebot', level: '1' }).map((g) => g.id),
      ['group-gist', 'alice-gist'],
    )
    assert.deepEqual(
      mem.gists({ about: OWNER, level: 2 }).map((g) => g.id),
      ['owner-impression'],
    )
    const recall = () =>
      mem.recall('寒潮围巾', {
        where: 'group:777#qq/adapter-onebot',
        groupChatId: 'group:777#qq/adapter-onebot',
        shown: false,
      })
    assert.ok(recall().some((hit) => hit.it.id === 'group-gist'))
    assert.equal(mem.deleteGist('group-gist').ok, true)
    assert.equal(s.state().rev, 8)
    assert.ok(!recall().some((hit) => hit.it.id === 'group-gist'), '已删除的梗概不能继续被想起')
    assert.ok(
      !s
        .make()
        .gists()
        .some((g) => g.id === 'group-gist'),
    )
    assert.equal(mem.deleteGist('group-gist').ok, false)
    assert.equal(mem.deleteGist('other-kind').ok, false)
    assert.equal(s.state().rev, 8)
  })

  test('人物和记忆面板路由接到同一份 store', async (t) => {
    const s = setup(t)
    const routes = new Map()
    const route = (path, handler) => routes.set(path, handler)
    await installMemory(t, { cfg: s.cfg, hub: s.hub, log, route })
    const call = (path, data = {}) => {
      assert.ok(routes.has(path), `缺少路由 ${path}`)
      return routes.get(path)(data)
    }
    assert.equal((await call('/persona/overview')).list[0].qq, OWNER)
    assert.equal((await call('/persona/person', { query: { qq: ALICE } })).notes.length, 3)
    assert.equal((await call('/persona/person', { query: { qq: '999' } })).ok, false)
    assert.equal(
      (await call('/persona/person/save', { body: { qq: ALICE, alias: '小明' } })).ok,
      true,
    )
    assert.equal((await call('/profiles')).list.find((p) => p.qq === ALICE).alias, '小明')
    assert.equal((await call('/memory/chats')).list.length, 2)
    assert.equal(
      (
        await call('/memory/chats/save', {
          body: { chatId: 'group:777#qq/adapter-onebot', vibe: '欢快' },
        })
      ).ok,
      true,
    )
    assert.equal(
      (await call('/memory/gists', { query: { chatId: 'group:777#qq/adapter-onebot', level: '1' } }))
        .list.length,
      2,
    )
    assert.equal((await call('/memory/gists/delete', { body: { id: 'alice-gist' } })).ok, true)
    assert.deepEqual((await call('/persona/person', { query: { qq: ALICE } })).gists, [])
    assert.equal(
      (await call('/memory/update', { body: { id: 'alice-fact', text: '阿明现在喜欢雕塑' } })).ok,
      true,
    )
    assert.equal(
      (await call('/persona/person', { query: { qq: ALICE } })).notes.find(
        (m) => m.id === 'alice-fact',
      ).text,
      '阿明现在喜欢雕塑',
    )
    assert.equal((await call('/memory/delete', { body: { id: 'alice-fact' } })).ok, true)
    assert.equal((await call('/persona/person', { query: { qq: ALICE } })).notes.length, 2)
  })

  test('面板注册人物记忆及四个子页，旧人格页仍可访问', () => {
    const source = clientBundleText()
    const instrumented = injectExports(
      source,
      '{ panelTest: { TABS, TAB_MODS, NAV_GROUPS, nativePages, Persona, MemoryTab, PersonaMemory, PersonaFact, GistLine } }',
    )
    const script = new PanelScript(instrumented, { filename: 'dist/client.js' })
    const storage = new Map()
    const localStorage = {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
    }
    let loader
    script.runInNewContext({
      localStorage,
      window: {
        __ModuleLoader__: {
          load: (value) => {
            loader = value
          },
        },
      },
    })
    let hook = 0
    const state = []
    const React = {
      createContext: (value) => ({ value }),
      useContext: (context) => context.value,
      Component: class {},
      Fragment: 'fragment',
      createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
      useState: (initial) => {
        const i = hook++
        if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
        return [
          state[i],
          (value) => {
            state[i] = typeof value === 'function' ? value(state[i]) : value
          },
        ]
      },
      useEffect() {},
      useRef: () => ({ current: null }),
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
    }
    const { panelTest: panel } = loader.factory(() => React)
    const tabs = Array.from(panel.TABS)

    assert.equal(tabs.filter((tab) => tab.id === 'persona').length, 0)
    assert.equal(tabs.find((tab) => tab.id === 'memory').label, '记忆')

    assert.equal(
      tabs.findIndex((tab) => tab.id === 'memory'),
      tabs.findIndex((tab) => tab.id === 'mood') + 1,
    )
    assert.equal(tabs.find((tab) => tab.id === 'character').label, '人格管理')

    assert.ok(!panel.TAB_MODS.persona, 'TAB_MODS 不能再有 persona 键')
    assert.ok(Array.from(panel.TAB_MODS.memory).includes('persona'), 'persona 模块归到 memory 页')
    assert.ok(Array.from(panel.TAB_MODS.memory).includes('memory'))
    const self = panel.NAV_GROUPS.find((group) => group.id === 'self')
    assert.ok(!self.tabs.includes('persona'), 'self 组里不能再有 persona')
    assert.equal(panel.nativePages.character, panel.Persona)
    assert.equal(panel.nativePages.memory, panel.MemoryTab)
    assert.equal(panel.nativePages.persona, undefined)
    assert.doesNotMatch(panel.nativePages.mood.toString(), /ProfilesCard/)

    const render = page => {
      hook = 0
      return panel.PersonaMemory({ toast() {}, page })
    }
    assert.equal(render('wall').children[1].type.name, 'PersonaWall')
    assert.equal(render('chats').children[1].type.name, 'PersonaChats')
    assert.equal(render('timeline').children[1].type.name, 'PersonaTimeline')

    const text = (node) =>
      node == null || node === false
        ? ''
        : typeof node !== 'object'
          ? String(node)
          : Array.isArray(node)
            ? node.map(text).join('')
            : text(node.children)
    state.length = 0
    hook = 0
    const fact = panel.PersonaFact({
      m: { id: '1', text: '一条事实', tier: 1, status: 'hearsay' },
      toast() {},
      onChanged() {},
    })
    assert.match(text(fact), /一条事实/)
    assert.match(text(fact), /琐碎/)
    assert.match(text(fact), /听说/)
    const line = panel.GistLine({
      list: [{ id: '2', text: '主人爱我', level: 2, chatId: 'private:123#qq/adapter-onebot', at: 1 }],
      toast() {},
      onChanged() {},
      showFrom: true,
    })
    assert.match(text(line), /主人爱我/)
    assert.match(text(line), /私聊 123/)
  })

  test('相处经验归到人物和群下面；只有经验的人和群也列得出来', (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.setInsights('private:424242#qq/adapter-onebot', ['别太正经'])
    mem.setStyle('private:424242#qq/adapter-onebot', ['爱用叠字'])
    mem.setInsights('group:555#qq/adapter-onebot', ['这群爱玩梗'])
    assert.ok(mem.personaOverview().some((p) => p.qq === '424242'))
    const detail = mem.personaPerson('424242')
    assert.deepEqual(
      detail.reflections[0].list.map((x) => x.text),
      ['别太正经'],
    )
    assert.deepEqual(detail.reflections[0].styles, ['爱用叠字'])
    const group = mem.chats().find((c) => c.chatId === 'group:555#qq/adapter-onebot')
    assert.deepEqual(
      group.insights.map((x) => x.text),
      ['这群爱玩梗'],
    )
  })

  test('私聊里有相处经验时画像同名字段不重复；群里不渲染私聊画像', (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.savePersonaPerson('424242', {
      text: '老朋友',
      style: '话少',
      handle: '慢慢聊',
      persona: '安静',
    })
    const chat = { kind: 'private', userId: '424242', chatId: 'private:424242#qq/adapter-onebot' }
    assert.match(mem.contextFor(chat, 's'), /说话方式：话少/)
    mem.setInsights('private:424242#qq/adapter-onebot', ['别太正经'])
    mem.setStyle('private:424242#qq/adapter-onebot', ['爱用叠字'])
    const text = mem.contextFor(chat, 's')
    assert.doesNotMatch(text, /怎么相处：|话少/)
    assert.match(text, /别太正经/)
    assert.match(text, /爱用叠字/)
    assert.match(text, /性格：安静/)
  })

  test('说忘掉时相处经验和说话习惯里的也一起忘', async (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.setInsights('private:424242#qq/adapter-onebot', ['别提奶茶店', '别太正经'])
    mem.setStyle('private:424242#qq/adapter-onebot', ['爱说奶茶店的梗', '爱用叠字'])
    const r = await mem.handleCommand(
      { kind: 'private', userId: '424242', chatId: 'private:424242#qq/adapter-onebot' },
      '忘掉奶茶店',
    )
    assert.equal(r.ok, true)
    assert.deepEqual(
      mem.personaPerson('424242').reflections[0].list.map((x) => x.text),
      ['别太正经'],
    )
    assert.deepEqual(mem.personaPerson('424242').reflections[0].styles, ['爱用叠字'])
  })
}
