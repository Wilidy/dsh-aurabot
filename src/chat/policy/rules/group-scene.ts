import {
  type SceneInput,
  type SceneDecision,
  type Delivery,
  type Scene,
  type Room,
  SCENE_LIFETIME,
  ACTIVE_EXCHANGE,
  QUIET_COMMENT,
  PACE_HORIZON,
  SHARED_CALL_WINDOW,
  MAX_ROOMS,
  MAX_SCENES,
  MAX_ROWS,
  MAX_PEOPLE,
  validIds,
  addPeople,
  sample,
  settleQuiet,
  quietPeriod,
  pushRow,
  rowById,
  decision,
} from './scene-state.ts'

export type { SceneKind, SceneExpectation, SceneInput, SceneDecision } from './scene-state.ts'

export function createGroupScenes() {
  const rooms = new Map<string, Room>()
  let serial = 0

  function roomAt(scope: string, now: number) {
    let room = rooms.get(scope)
    if (!room) {
      room = { scenes: new Map(), rows: [], pending: new Map(), trials: [], lastAt: now }
    }
    rooms.delete(scope)
    rooms.set(scope, room)
    if (rooms.size > MAX_ROOMS) rooms.delete(rooms.keys().next().value!)
    room.lastAt = Math.max(now, room.lastAt)
    const cutoff = room.lastAt - SCENE_LIFETIME
    for (const [id, scene] of room.scenes) if (scene.at < cutoff) room.scenes.delete(id)
    room.rows = room.rows.filter((row) => row.at >= cutoff)
    settleQuiet(room, now)
    return room
  }

  function newScene(room: Room, at: number) {
    const scene: Scene = { id: 's' + ++serial, at, people: new Set(), engagedRun: 0 }
    if (room.scenes.size >= MAX_SCENES) {
      const scenes = [...room.scenes.values()].sort((a, b) => a.at - b.at)
      const oldest =
        scenes.find((s) => s.lastBotAt === undefined) || scenes.find((s) => !s.expect) || scenes[0]
      room.scenes.delete(oldest.id)
    }
    room.scenes.set(scene.id, scene)
    return scene
  }

  function observe(scope: string, input: SceneInput): SceneDecision {
    const room = roomAt(scope, input.at)
    const duplicate = rowById(room, input.mid)
    if (duplicate) return { ...decision('background', '消息已观察'), duplicate: true }
    const targets = validIds(input.atIds).filter((id) => id !== 'all')
    const addressed = targets.length > 0 || Boolean(input.replyId)
    const quoted = rowById(room, input.replyId)
    const quotedScene = room.scenes.get(quoted?.scene || '')
    const recent = room.rows.filter(
      (row) => row.at <= input.at && input.at - row.at <= ACTIVE_EXCHANGE,
    )
    const own = recent.findLast((row) => row.uid === input.uid && !row.bot)
    const previous = room.scenes.get(own?.scene || '')
    const botTurn = room.rows.findLast((row) => row.bot && row.at <= input.at)
    const botScene = room.scenes.get(botTurn?.scene || '')
    const expectations = [...room.scenes.values()].filter(
      (scene) =>
        scene.expect?.uid === input.uid &&
        input.at >= scene.lastBotAt &&
        input.at - scene.lastBotAt <= SCENE_LIFETIME &&
        (scene.expect.kind === 'message' || input.hasImage),
    )
    const competing =
      expectations.length === 1 &&
      recent.findLast(
        (row) =>
          row.at > expectations[0].lastBotAt &&
          !row.bot &&
          row.targets.includes(input.uid) &&
          row.scene !== expectations[0].id &&
          room.scenes.has(row.scene),
      )
    const collecting =
      !input.replyId &&
      !targets.length &&
      previous &&
      !previous.closed &&
      (input.pendingSceneIds?.includes(previous.id) || input.activeSceneId === previous.id) &&
      input.at - own.at <= PACE_HORIZON &&
      !recent.some(
        (row) =>
          row.at >= own.at &&
          row !== own &&
          (row.targets.includes(input.uid) || (row.scene === previous.id && row.bot)),
      )
    const direct = Boolean(input.called || input.quotedBot)
    const last = recent.at(-1)
    const batch = room.scenes.get(last?.scene || '')
    const nearbyCalls =
      !input.replyId &&
      !targets.length &&
      !last?.bot &&
      (last?.kind === 'direct' || last?.batchContext) &&
      batch?.directBatchAt !== undefined &&
      input.at - batch.directBatchAt <= SHARED_CALL_WINDOW &&
      input.pendingSceneIds?.includes(batch.id)
    let batchContext = false
    let strong = false
    let result: SceneDecision
    if (direct) {

      const simultaneous = nearbyCalls && last.uid !== input.uid
      const expectedImage =
        !input.replyId && input.hasImage && expectations.length === 1 ? expectations[0] : undefined

      const retry =
        !input.replyId && !targets.length && input.retrySceneId
          ? room.scenes.get(input.retrySceneId)
          : undefined
      const previousCaller = retry && room.rows.findLast((row) => row.uid === input.uid)
      const resumes =
        retry &&
        !retry.closed &&
        previousCaller?.scene === retry.id &&
        !room.rows.some(
          (row) =>
            row.at > previousCaller.at && row.scene !== retry.id && row.targets.includes(input.uid),
        )
      const connected =
        quotedScene ||
        expectedImage ||
        (resumes && retry) ||
        (collecting && previous) ||
        (simultaneous && batch)
      const scene = connected || newScene(room, input.at)
      if (!connected && !input.replyId && !targets.length) scene.directBatchAt = input.at
      if (targets.length || input.replyId) delete scene.directBatchAt
      if (
        !connected &&
        !input.replyId &&
        botScene &&
        room.rows.indexOf(botTurn) >= room.rows.length - 5
      )
        scene.preceding = { scene: botScene.id, until: input.at }
      result = decision('direct', '被直接叫到', scene)
      strong = !simultaneous
    } else if (addressed) {
      const knownTarget = recent.findLast(
        (row) =>
          row.kind === 'background' &&
          row.uid === input.uid &&
          targets.length > 0 &&
          targets.every((id) => row.targets.includes(id)),
      )
      const scene =
        quotedScene || room.scenes.get(knownTarget?.scene || '') || newScene(room, input.at)
      result = decision('background', '群友有明确的其他收件人', scene)
      strong = Boolean(quotedScene || targets.length)
    } else if (competing) {
      result = decision('ambiguous', '对方也收到了另一段对话的请求', undefined, [
        expectations[0].id,
        competing.scene,
      ])
    } else if (expectations.length === 1) {
      result = decision('continue', '对方回应了小绘正在等的消息', expectations[0])
      strong = true
    } else if (expectations.length > 1) {
      result = decision(
        'ambiguous',
        '同一人有多个未完成的回应',
        undefined,
        expectations.map((s) => s.id),
      )
    } else if (input.mediaOnly || (!input.text.trim() && input.hasImage)) {
      result =
        collecting && (own.kind === 'direct' || own.kind === 'continue')
          ? decision('continue', '同一人给正在收集的发言补充媒体', previous)
          : decision('background', '没有指向小绘的独立媒体', newScene(room, input.at))
    } else {
      const lastBotForUser = recent.findLast((row) => row.bot && row.targets.includes(input.uid))
      const anchor = own && (!lastBotForUser || own.at > lastBotForUser.at) ? own : lastBotForUser
      const anchorScene = room.scenes.get(anchor?.scene || '')
      const calledBy = recent.findLast(
        (row) => !row.bot && row.uid !== input.uid && row.targets.includes(input.uid),
      )
      const incoming =
        calledBy && (!anchor || calledBy.at >= anchor.at)
          ? room.scenes.get(calledBy.scene)
          : undefined
      if (anchor?.kind === 'ambiguous') {
        const ids = anchor.candidates.filter((id) => room.scenes.has(id))
        if (incoming && !ids.includes(incoming.id)) ids.push(incoming.id)
        result = decision('ambiguous', '继续保留尚未确定的归属', undefined, ids)
      } else if (incoming && anchorScene && incoming !== anchorScene) {
        result = decision('ambiguous', '同时有人向此人接话，保留两种归属', undefined, [
          anchorScene.id,
          incoming.id,
        ])
      } else if (incoming) {
        result = decision('background', '对方正在接另一位群友的话', incoming)
      } else if (anchorScene && !anchorScene.closed && anchor?.kind === 'background') {
        result = decision('background', '延续群友之间的对话', anchorScene)
      } else if (
        anchorScene &&
        !anchorScene.closed &&
        (lastBotForUser?.scene === anchorScene.id ||
          input.activeSceneId === anchorScene.id ||
          input.pendingSceneIds?.includes(anchorScene.id))
      ) {
        result = decision('continue', '接续同一人的对话', anchorScene)
      } else if (nearbyCalls) {
        result = decision('background', '同时呼叫期间的旁听原话', batch)
        batchContext = true
      } else if (
        botScene &&
        !botScene.closed &&
        botTurn === room.rows.at(-1) &&
        input.at - botTurn.at <= QUIET_COMMENT
      ) {
        result = decision('candidate', '小绘说完后未转场，可能在评价她', botScene)
        result.anchored = true
      } else {
        const publicScene = last?.kind === 'candidate' ? room.scenes.get(last.scene) : undefined
        result = decision(
          'candidate',
          '群内公开发言，等待查看机会',
          publicScene && !publicScene.closed ? publicScene : newScene(room, input.at),
        )
      }
    }

    const scene = room.scenes.get(result.sceneId)
    let position = 1
    const interveningTurn =
      own &&
      recent.some(
        (row) =>
          row !== own &&
          row.at >= own.at &&
          row.scene === scene?.id &&
          (row.bot || row.uid !== input.uid),
      )
    if (
      scene &&
      own &&
      previous === scene &&
      !interveningTurn &&
      input.at - own.at <= PACE_HORIZON
    ) {
      position = Math.min(3, own.position + 1)
    }
    const pending = room.pending.get(input.uid)
    if (pending && pending.at <= input.at) {

      if (strong && !interveningTurn && pending.scene === scene?.id) {
        sample(room, input.uid, pending, input.at - pending.at)
      }
      room.pending.delete(input.uid)
    }
    for (const uid of targets) room.pending.delete(uid)
    for (const [uid, trial] of room.pending) {
      if (
        trial.at <= input.at &&
        (trial.scene === result.sceneId || result.candidates.includes(trial.scene))
      )
        room.pending.delete(uid)
    }
    if (scene) {
      scene.at = Math.max(scene.at, input.at)
      addPeople(scene, [input.uid, ...targets])
      if (direct) {
        scene.engagedRun = 0
        scene.closed = false
      }
      if (
        result.kind === 'continue' &&
        last?.bot &&
        last.scene === scene.id &&
        last.targets.includes(input.uid) &&
        input.at - last.at <= PACE_HORIZON &&
        scene.lastMode === 'must'
      )
        result.directFollowup = true
      result.engagedRun = scene.engagedRun
      if (expectations.includes(scene) && result.kind !== 'background') delete scene.expect
      if (strong && !room.pending.has(input.uid)) {
        room.pending.set(input.uid, { at: input.at, position, scene: scene.id })
        if (room.pending.size > MAX_ROWS) room.pending.delete(room.pending.keys().next().value!)
      }
      if (result.kind !== 'background') {
        result.waitMs = quietPeriod(room, input.uid, position, result.kind === 'continue')
      }
    }
    pushRow(room, {
      mid: input.mid,
      ids: validIds([input.mid]),
      uid: input.uid,
      text: input.text.slice(0, 600),
      at: input.at,
      bot: false,
      targets,
      scene: result.sceneId,
      candidates: result.candidates,
      kind: result.kind,
      position,
      batchContext,
    })
    return result
  }

  function deliver(scope: string, sent: Delivery): string {
    const room = roomAt(scope, sent.at)
    const ids = validIds(sent.messageIds)
    const repeated = ids.map((id) => rowById(room, id)).find((row) => row?.bot)
    if (repeated) return repeated.scene
    const source = validIds(sent.sourceIds)
      .map((id) => rowById(room, id))
      .findLast((row) => row && room.scenes.has(row.scene))
    const scene =
      room.scenes.get(sent.sceneId || '') ||
      room.scenes.get(source?.scene || '') ||
      newScene(room, sent.at)
    scene.lastBotAt = sent.at
    scene.lastMode = sent.mode
    delete scene.directBatchAt
    if (sent.mode === 'engaged') scene.engagedRun++
    if (sent.mode === 'must') scene.engagedRun = 0
    scene.at = Math.max(scene.at, sent.at)
    const targets = validIds(sent.participants).slice(-MAX_PEOPLE)
    addPeople(scene, targets)
    scene.expect =
      sent.expect?.uid && targets.includes(sent.expect.uid) ? { ...sent.expect } : undefined
    for (const [uid, pending] of room.pending) {
      if (pending.scene === scene.id || targets.includes(uid)) room.pending.delete(uid)
    }
    pushRow(room, {
      receipts: sent.receipts
        ?.slice(-12)
        .map(({ mid, text }) => ({ mid, text: text.slice(0, 600) })),
      mid: ids[0] || '',
      ids,
      at: sent.at,
      uid: '',
      text: sent.text.slice(0, 600),
      bot: true,
      targets,
      scene: scene.id,
      candidates: [],
      kind: 'direct',
      position: 1,
    })
    return scene.id
  }

  function context(scope: string, sceneId: string) {
    const room = rooms.get(scope)
    if (!sceneId || !room?.scenes.has(sceneId)) return []
    const preceding = room.scenes.get(sceneId)?.preceding
    const before = preceding
      ? room.rows
          .filter((row) => row.scene === preceding.scene && row.at <= preceding.until)
          .slice(-4)
      : []
    const related = new Set([sceneId])
    for (const row of room.rows) {
      if (row.candidates.includes(sceneId)) for (const id of row.candidates) related.add(id)
    }
    return room.rows
      .filter(
        (row) => before.includes(row) || related.has(row.scene) || row.candidates.includes(sceneId),
      )
      .slice(-14)
      .sort((a, b) => a.at - b.at)
      .map((row) => ({
        mid: row.mid,
        uid: row.uid,
        text: row.text,
        at: row.at,
        bot: row.bot,
        targets: [...row.targets],
        relation:
          row.scene === sceneId
            ? '本段'
            : before.includes(row)
              ? '前一段，是否承接待判断'
              : row.scene
                ? '并行对话'
                : '指向待定',
      }))
  }

  return {
    observe,
    deliver,
    context,
    // Only discard unrequested interjections. A side remark or an ambiguous
    // response is insufficient evidence that the original thread has moved on.
    isRelevant(scope: string, sceneId: string) {
      if (!scope || !sceneId) return true
      const room = rooms.get(scope)
      const scene = room?.scenes.get(sceneId)
      if (!scene || scene.closed) return false
      let other = 0
      for (let i = room.rows.length - 1; i >= 0; i--) {
        const row = room.rows[i]
        if (row.scene === sceneId || row.candidates.includes(sceneId)) return true
        if (!row.bot && row.scene && row.text.trim() && ++other >= 2) return false
      }
      return false
    },
    close(scope: string, sceneId: string) {
      const room = rooms.get(scope)
      const scene = room?.scenes.get(sceneId)
      if (!scene) return
      scene.closed = true
      delete scene.expect
      delete scene.directBatchAt
      for (const [uid, pending] of room.pending)
        if (pending.scene === sceneId) room.pending.delete(uid)
    },
    confirmedQuote(scope: string, id: string, now: number) {
      const room = rooms.get(scope)
      const row = room && rowById(room, id)
      if (!row?.bot || now - row.at > SCENE_LIFETIME) return undefined
      return row.receipts?.find((receipt) => receipt.mid === id)?.text
    },
    clear(scope?: string) {
      if (scope === undefined) rooms.clear()
      else rooms.delete(scope)
    },
    forgetRoom(chatId: string) {
      for (const key of rooms.keys()) {
        let id = key
        try {
          id = JSON.parse(key)[3] ?? key
        } catch {}
        if (id === chatId) rooms.delete(key)
      }
    },
    forgetPerson(uid: string) {
      for (const [key, room] of rooms) {
        const involved = new Set(
          [...room.scenes.values()].filter((s) => s.people.has(uid)).map((s) => s.id),
        )
        for (const id of involved) room.scenes.delete(id)
        room.rows = room.rows.filter(
          (row) =>
            row.uid !== uid &&
            !row.targets.includes(uid) &&
            !involved.has(row.scene) &&
            !row.candidates.some((id) => involved.has(id)),
        )
        room.trials = room.trials.filter((trial) => trial.uid !== uid)
        for (const [user, trial] of room.pending) {
          if (user === uid || involved.has(trial.scene)) room.pending.delete(user)
        }
        if (!room.rows.length && !room.trials.length) rooms.delete(key)
      }
    },
  }
}
