import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickDirectRequester, sameNameNote } from '../../src/chat/policy/rules/group.ts'

const msg = (uid, mid, direct = false, nick = '小明') => ({ uid, mid, direct, nick })

test('同一个人多次直接请求时，保留最近一条有效消息用于身份判定', () => {
  const fresh = [msg('1', 'a', true), msg('1', 'b', true), msg('1', 'c')]
  assert.deepEqual(pickDirectRequester(fresh), { mid: 'b', uid: '1' })
})

test('唯一直接请求者不受同批普通群聊影响', () => {
  const fresh = [msg('2', 'a'), msg('1', 'b', true), msg('2', 'c')]
  assert.deepEqual(pickDirectRequester(fresh), { mid: 'b', uid: '1' })
})

test('多个直接请求者、没有直接请求、无真实消息 ID 均不选请求者', () => {
  for (const fresh of [
    [],
    [msg('1', 'a')],
    [msg('1', 'a', true), msg('2', 'b', true)],
    [msg('1', '0', true)],
  ]) {
    assert.equal(pickDirectRequester(fresh), null)
  }
})

test('重名才提醒，名字不同或同一个人不提醒', () => {
  assert.match(sameNameNote([msg('1', 'a'), msg('2', 'b')]), /「小明」.*不同的人/)
  assert.equal(sameNameNote([msg('1', 'a'), msg('1', 'b')]), '')
  assert.equal(sameNameNote([msg('1', 'a'), msg('2', 'b', false, '小红')]), '')
})
