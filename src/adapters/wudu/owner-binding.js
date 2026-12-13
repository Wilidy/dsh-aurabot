import { createHash } from 'node:crypto'
import { ownerAuthorizationRevision } from '../../core/config.js'

function defaultAllowMatches(list, msg) {
  const chatId = String(msg?.chatId || '').trim()
  if (!chatId) return false
  return (list || []).some((entry) => String(entry || '').trim() === chatId)
}
import { townBase } from '../../modules/town-fish/connection.js'
import { ActorChatError, extractWuduNamespace, fetchActorDirectory, fetchActorStatus, wuduActorAccount } from './actor-chat.js'
import { BridgeError, createPrivateBridge, discoverPrivateBridge, probePrivateBridge } from './private-bridge.js'
import { wuduAccount } from './index.js'

const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const bindingFields = ['baseUrl', 'serverId', 'bindingId', 'actorId', 'peerActorId', 'generation', 'ownerPersonId', 'ownerRevision']
const sameBinding = (a, b) => Boolean(a && b && bindingFields.every(key => a[key] === b[key]))

export function selectedTownChat(cfg) {
  const http = cfg.ext?.['town-fish'] || {}
  const mcp = cfg.ext?.['town-mcp'] || {}
  const enabled = id => cfg.modules?.[id]?.enabled !== false && cfg.ext?.[id]?.enabled !== false
  const route = http.route || (!(enabled('town-fish') && http.baseUrl && http.credential) && mcp.baseUrl ? 'mcp' : 'http')
  const id = route === 'mcp' ? 'town-mcp' : 'town-fish'
  const settings = route === 'mcp' ? mcp : http
  const baseUrl = townBase(settings.baseUrl)
  if (!enabled(id) || !baseUrl || !settings.credential) return null
  const pin = digest([route, baseUrl, settings.mcpPath || '', settings.credential])
  return { baseUrl, credential: settings.credential, pin, route }
}

export function selectedTown(cfg) {
  const http = cfg.ext?.['town-fish'] || {}
  const mcp = cfg.ext?.['town-mcp'] || {}
  const enabled = id => cfg.modules?.[id]?.enabled !== false && cfg.ext?.[id]?.enabled !== false
  const route = http.route || (!(enabled('town-fish') && http.baseUrl && http.credential) && mcp.baseUrl ? 'mcp' : 'http')
  const id = route === 'mcp' ? 'town-mcp' : 'town-fish'
  const settings = route === 'mcp' ? mcp : http
  const baseUrl = townBase(settings.baseUrl)
  const target = /^actor#([1-9]\d*)$/.exec(String(settings.ownerTarget || '').trim())
  const peerActorId = target ? Number(target[1]) : 0
  if (!enabled(id) || !baseUrl || !settings.credential || !Number.isSafeInteger(peerActorId) || !peerActorId) return null
  const pin = digest([route, baseUrl, settings.mcpPath || '', settings.credential, peerActorId])
  return { baseUrl, credential: settings.credential, peerActorId, pin, route }
}

function errorMessage(error) {
  const messages = {
    PRIVATE_ACCESS_DENIED: '私聊凭据无效、已被轮换，或双方已不是可用好友。',
    BRIDGE_UNAVAILABLE: '这个镇服尚未提供好友私聊桥。',
    HTTPS_REQUIRED: '私聊桥需要可信的 HTTPS 地址。',
    TLS_REQUIRED: '请启用 HTTPS 证书校验后再绑定。',
    SERVER_CHANGED: '镇服标识已变化，请重新申请绑定。',
    PRIVATE_SCOPE_CHANGED: '私聊凭据的角色或授权已变更，请核对。',
    BINDING_INACTIVE: '主人、角色或接鱼线路已改变，请重新验证绑定。',
    CHALLENGE_EXPIRED: '确认口令已过期，请重新生成。',
    CHALLENGE_REQUIRED: '请先生成确认口令。',
  }
  return messages[error?.code] || '无法完成私聊验证，请核对镇服、好友关系和专用私聊凭据。'
}

export function createWuduOwnerBinding({ getConfig, setConfig, identity, dataDir, invalidateSource,
  fetchImpl = fetch, discover = discoverPrivateBridge, probe = probePrivateBridge, bridgeFactory = createPrivateBridge,
  allowMatches = defaultAllowMatches }) {
  let pending = null
  let revision = 0
  const active = () => getConfig().platforms?.wudu
  function owner() {
    const ownerPersonId = identity.owner()
    const ownerRevision = ownerAuthorizationRevision(getConfig())
    return ownerPersonId && ownerRevision ? { ownerPersonId, ownerRevision } : null
  }
  function routeCurrent(binding, routePin) {
    const who = owner()
    const town = selectedTown(getConfig())
    return Boolean(who && town && who.ownerPersonId === binding.ownerPersonId &&
      who.ownerRevision === binding.ownerRevision && town.pin === routePin &&
      town.baseUrl === binding.baseUrl && town.peerActorId === binding.peerActorId)
  }
  function isChannelCurrent(binding) {
    const saved = active()
    return Boolean(saved?.enabled && saved.token && sameBinding(saved.binding, binding) &&
      routeCurrent(binding, saved.routePin))
  }
  function isOwnerBound(binding) {
    return Boolean(binding && identity.lookup('wudu', wuduAccount(binding)) === binding.ownerPersonId)
  }
  function isCurrent(binding) {
    return isChannelCurrent(binding) && isOwnerBound(binding)
  }
  function getChannelBinding() {
    const cfg = active()
    return cfg?.binding && isChannelCurrent(cfg.binding) ? { binding: cfg.binding, token: cfg.token } : null
  }
  function getBinding() {
    const cfg = active()
    return cfg?.binding && isCurrent(cfg.binding) ? { binding: cfg.binding, token: cfg.token } : null
  }
  function stopPending() {
    revision++
    const previous = pending
    pending = null
    previous?.probe.stop()
  }
  async function verifyToolScope(binding) {
    if (!isCurrent(binding)) return false
    try {
      const current = await discover(binding.baseUrl, { fetchImpl })
      return current.serverId === binding.serverId && isCurrent(binding)
    } catch { return false }
  }
  async function verifyFish(town) {
    // capability was already verified on this exact TLS address before sending
    // either credential. An OAuth-only MCP setup cannot use this actor endpoint.
    const res = await fetchImpl(town.baseUrl + '/v1/agent/status', {
      headers: { authorization: 'Bearer ' + town.credential }, redirect: 'error',
      signal: AbortSignal.timeout(6000) })
    const data = res.ok ? await res.json() : null
    if (data?.ok !== true || !Number.isSafeInteger(data.actorId) || data.actorId < 1) throw new BridgeError('PRIVATE_SCOPE_CHANGED')
    return data.actorId
  }
  function present() {
    const cfg = active()
    const who = owner()
    const town = selectedTown(getConfig())
    const connected = Boolean(cfg?.binding && isChannelCurrent(cfg.binding))
    const ownerBound = Boolean(connected && isOwnerBound(cfg.binding))
    return {
      ok: true,
      canBind: Boolean(who && town),
      connected,
      ownerBound,
      enabled: connected,
      bound: ownerBound,
      peerActorId: town?.peerActorId ?? cfg?.binding?.peerActorId ?? null,
      account: cfg?.binding ? wuduAccount(cfg.binding) : null,
      pending: Boolean(pending),
    }
  }
  async function connect(token) {
    const who = owner(), town = selectedTown(getConfig())
    if (!who || !town) return { ok: false, message: '请先完成 Aurabot 主人设置，并在当前接鱼线路填写主人角色标识（如 actor#12）。' }
    stopPending()
    const attempt = revision
    let controller
    try {
      const cap = await discover(town.baseUrl, { fetchImpl })
      const scope = await probe({ baseUrl: town.baseUrl, serverId: cap.serverId, token, fetchImpl })
      const binding = {
        baseUrl: town.baseUrl, ...who, serverId: scope.serverId, bindingId: scope.bindingId,
        actorId: scope.actorId, peerActorId: scope.peerActorId, generation: scope.generation,
      }
      const valid = () => revision === attempt && routeCurrent(binding, town.pin)
      if (!valid() || scope.peerActorId !== town.peerActorId || await verifyFish(town) !== scope.actorId || !valid()) {
        return { ok: false, message: '私聊凭据必须属于当前接鱼角色与面板指定的主人角色。' }
      }
      controller = bridgeFactory({ dataDir, binding, token, fetchImpl, isCurrent: valid })
      await controller.anchorCursor()
      controller.stop()
      if (!valid()) throw new BridgeError('BINDING_INACTIVE')
      const prior = active()
      const account = wuduAccount(binding)
      for (const entry of identity.accountsOf?.(who.ownerPersonId) || []) {
        if (entry?.platform === 'wudu' && entry.account && entry.account !== account) {
          identity.unlink('wudu', entry.account)
        }
      }
      if (prior?.binding && wuduAccount(prior.binding) !== account) {
        invalidateSource?.('wudu', wuduAccount(prior.binding))
      }
      setConfig({
        ...getConfig(),
        platforms: {
          ...getConfig().platforms,
          wudu: { enabled: true, token, binding, routePin: town.pin },
        },
      })
      return {
        ...present(),
        message: isOwnerBound(binding)
          ? '私聊通道已连接，主人账号已绑定。'
          : '私聊通道已连接。请在 QQ 等已绑定私聊发 /bind 获取 6 位口令，再到游戏内给鱼发好友私聊 /bind-code 口令 完成绑定。',
      }
    } catch (error) {
      controller?.stop()
      return { ok: false, message: errorMessage(error) }
    }
  }
  async function prepare(token) {
    const who = owner(), town = selectedTown(getConfig())
    if (!who || !town) return { ok:false, message:'请先完成 Aurabot 主人设置，并在当前接鱼线路填写主人角色标识（如 actor#12）。' }
    stopPending()
    const attempt = revision
    let controller
    try {
      const cap = await discover(town.baseUrl,{fetchImpl})
      const scope = await probe({ baseUrl:town.baseUrl, serverId:cap.serverId, token, fetchImpl })
      const binding = { baseUrl:town.baseUrl, ...who, serverId:scope.serverId, bindingId:scope.bindingId,
        actorId:scope.actorId, peerActorId:scope.peerActorId, generation:scope.generation }
      const valid = () => revision === attempt && routeCurrent(binding,town.pin)
      if (!valid() || scope.peerActorId !== town.peerActorId || await verifyFish(town) !== scope.actorId || !valid()) {
        return { ok:false, message:'私聊凭据必须属于当前接鱼角色与面板指定的主人角色。' }
      }
      controller = bridgeFactory({ dataDir, binding, token, fetchImpl, isCurrent:valid })
      const challenge = await controller.prepareChallenge()
      if (!valid()) throw new BridgeError('BINDING_INACTIVE')
      pending = { probe:controller, token, binding, routePin:town.pin, valid }
      return { ...present(), ...challenge }
    } catch (error) {
      controller?.stop()
      return { ok:false, message:errorMessage(error) }
    }
  }
  async function confirm() {
    const item = pending
    if (!item?.valid()) return { ok:false, message:'请先开始一轮新的私聊验证。' }
    try {
      const result = await item.probe.confirmChallenge()
      if (pending !== item || !item.valid()) throw new BridgeError('BINDING_INACTIVE')
      if (!result.confirmed) return { ok:false, message:'还没有查到指定游戏角色发送的确认口令。' }
      const prior = active()
      const account = wuduAccount(item.binding)
      identity.link('wudu', account, item.binding.ownerPersonId, 'wudu-challenge')
      stopPending()
      if (prior?.binding) invalidateSource?.('wudu',wuduAccount(prior.binding))
      try {
        setConfig({ ...getConfig(), platforms:{ ...getConfig().platforms,
          wudu:{ enabled:true, token:item.token, binding:item.binding, routePin:item.routePin } } })
      } catch(error) {
        if (!prior?.binding || wuduAccount(prior.binding) !== account) identity.unlink('wudu',account)
        throw error
      }
      if (prior?.binding && wuduAccount(prior.binding) !== account) identity.unlink('wudu',wuduAccount(prior.binding))
      return { ...present(), message:'私聊身份已绑定。' }
    } catch(error) { return { ok:false, message:errorMessage(error) } }
  }
  async function rotate(token) {
    const current = getChannelBinding()
    if (!current) return {ok:false,message:'原连接已失效，请重新保存私聊凭据。'}
    const {binding} = current
    try {
      const scope = await probe({baseUrl:binding.baseUrl,serverId:binding.serverId,token,fetchImpl})
      if (!isChannelCurrent(binding) || scope.bindingId !== binding.bindingId || scope.actorId !== binding.actorId ||
          scope.peerActorId !== binding.peerActorId || scope.generation <= binding.generation) throw new BridgeError('PRIVATE_SCOPE_CHANGED')
      invalidateSource?.('wudu',wuduAccount(binding))
      setConfig({...getConfig(),platforms:{...getConfig().platforms,wudu:{...active(),
        binding:{...binding,generation:scope.generation},token}}})
      return {...present(),message:'私聊凭据已轮换，补收进度沿用原记录。'}
    } catch(error) { return {ok:false,message:errorMessage(error)} }
  }
  let lastDirectory = null
  const ownerWuduAccounts = () => {
    const ownerPersonId = identity.owner()
    if (!ownerPersonId) return []
    return (identity.accountsOf?.(ownerPersonId) || [])
      .filter((entry) => entry?.platform === 'wudu' && entry.account)
      .map((entry) => String(entry.account))
  }
  const boundActorIdFromAccount = (account, ns) => {
    const m = /^([0-9a-f]{12})-actor-([1-9]\d*)$/.exec(String(account || ''))
    if (!m) return null
    if (ns && m[1] !== ns) return null
    return Number(m[2])
  }
  function isActorChatCurrent(expectedScope) {
    const saved = active()
    if (!saved?.enabled || saved.mode !== 'actor-chat') return false
    const town = selectedTownChat(getConfig())
    const b = saved.binding
    if (!town || !b?.baseUrl || !b?.serverId || !b?.ns || !b?.actorId) return false
    if (saved.routePin !== town.pin || b.baseUrl !== town.baseUrl) return false
    if (expectedScope) {
      if (expectedScope.baseUrl && townBase(expectedScope.baseUrl) !== b.baseUrl) return false
      if (expectedScope.serverId && expectedScope.serverId !== b.serverId) return false
      if (expectedScope.actorId && Number(expectedScope.actorId) !== Number(b.actorId)) return false
    }
    return true
  }
  function getActorChatConfig() {
    const saved = active()
    if (!saved || saved.mode !== 'actor-chat' || !isActorChatCurrent()) return null
    const town = selectedTownChat(getConfig())
    if (!town) return null
    return { baseUrl: town.baseUrl, credential: town.credential, binding: saved.binding, routePin: saved.routePin }
  }
  function presentChat() {
    const cfg = getConfig()
    const saved = active()
    if (saved?.binding && saved.mode !== 'actor-chat') return present()
    const town = selectedTownChat(cfg)
    const connected = Boolean(saved?.mode === 'actor-chat' && isActorChatCurrent())
    const b = saved?.mode === 'actor-chat' ? saved.binding : null
    const ns = b?.ns || ''
    const ownerAccounts = ownerWuduAccounts()
    const matchedOwnerAccount = ns
      ? (ownerAccounts.find((acc) => acc.startsWith(`${ns}-actor-`)) || '')
      : (ownerAccounts[0] || '')
    const ownerActorId = matchedOwnerAccount ? boundActorIdFromAccount(matchedOwnerAccount, ns || undefined) : null
    return {
      ok: true,
      mode: 'actor-chat',
      canEnable: Boolean(town),
      canBind: Boolean(town),
      enabled: connected,
      connected,
      ownerBound: Boolean(matchedOwnerAccount),
      bound: Boolean(matchedOwnerAccount),
      ownerAccount: matchedOwnerAccount || null,
      ownerActorId,
      actorId: b?.actorId ?? null,
      actorName: b?.actorName ?? null,
      serverId: b?.serverId ?? null,
      ns: ns || null,
      baseUrl: b?.baseUrl ?? town?.baseUrl ?? null,
    }
  }
  async function enableChat() {
    const town = selectedTownChat(getConfig())
    if (!town) return { ok: false, message: '请先保存有效的镇服地址和角色令牌。' }
    try {
      const status = await fetchActorStatus({ baseUrl: town.baseUrl, credential: town.credential, fetchImpl })
      const ownerPersonId = identity.owner()
      if (ownerPersonId) {
        for (const acc of ownerWuduAccounts()) {
          if (!acc.startsWith(`${status.ns}-actor-`)) {
            invalidateSource?.('wudu', acc)
            identity.unlink('wudu', acc)
          }
        }
      }
      const nextBinding = {
        baseUrl: status.baseUrl,
        serverId: status.serverId,
        ns: status.ns,
        actorId: status.actorId,
        actorName: status.actorName,
      }
      setConfig({
        ...getConfig(),
        platforms: {
          ...getConfig().platforms,
          wudu: { enabled: true, mode: 'actor-chat', binding: nextBinding, routePin: town.pin },
        },
      })
      const view = presentChat()
      return {
        ...view,
        message: view.ownerBound
          ? `雾都游戏聊天已启用（${status.actorName} #${status.actorId}），主人账号已绑定。`
          : `雾都游戏聊天已启用（${status.actorName} #${status.actorId}）。若要认主，请在 QQ 私聊发 /bind 取 6 位口令，再到游戏内给鱼发好友私聊 /bind-code 口令。`,
      }
    } catch (error) {
      const message = error instanceof ActorChatError ? error.message : '无法连接雾都服务器，请检查镇服地址与角色令牌。'
      return { ok: false, message }
    }
  }
  function disableChat() {
    const cfg = getConfig()
    const saved = active()
    lastDirectory = null
    if (saved) {
      setConfig({
        ...cfg,
        platforms: {
          ...cfg.platforms,
          wudu: { ...saved, enabled: false, mode: 'actor-chat' },
        },
      })
    }
    return { ...presentChat(), message: '已停用雾都游戏聊天接入（白名单与主人绑定已保留）。' }
  }
  function syncStaleChat() {
    const saved = active()
    if (!saved || saved.mode !== 'actor-chat') return false
    const town = selectedTownChat(getConfig())
    const b = saved.binding
    const ownerPersonId = identity.owner()
    if (town && b?.baseUrl && b.baseUrl !== town.baseUrl) {
      if (b?.ns && ownerPersonId) {
        for (const acc of ownerWuduAccounts()) {
          if (acc.startsWith(`${b.ns}-actor-`)) {
            invalidateSource?.('wudu', acc)
            identity.unlink('wudu', acc)
          }
        }
      }
    }
    if (saved.enabled && !isActorChatCurrent()) {
      disableChat()
      return true
    }
    return false
  }
  async function fetchTargets() {
    const cfg = getConfig()
    const activeCfg = getActorChatConfig()
    if (!activeCfg) {
      return { ok: false, message: '请先启用雾都游戏聊天接入' }
    }
    try {
      const dir = await fetchActorDirectory({
        baseUrl: activeCfg.baseUrl,
        credential: activeCfg.credential,
        fetchImpl,
      })
      if (dir.serverId !== activeCfg.binding.serverId) {
        return { ok: false, message: '镇服标识已变化，请停用后重新启用雾都聊天接入' }
      }
      const isGroupAllowed = (item) => allowMatches(cfg.allow?.groups, {
        chatId: item.chatId, platform: 'wudu', instance: 'wudu', groupId: item.id,
      }, 'group')
      const world = { ...dir.world, allowed: isGroupAllowed(dir.world) }
      const room = dir.room ? { ...dir.room, allowed: isGroupAllowed(dir.room) } : null
      const friends = dir.friends.map((f) => {
        const ownerAcc = Boolean(identity.isOwner?.(identity.lookup?.('wudu', f.account)))
        const allowed = ownerAcc || allowMatches(cfg.allow?.private, {
          chatId: f.chatId, platform: 'wudu', instance: 'wudu', userId: f.account,
        }, 'private')
        return { ...f, isOwner: ownerAcc, allowed }
      })
      const snapshot = {
        ok: true,
        serverId: dir.serverId,
        ns: dir.ns,
        actorId: dir.actorId,
        actorName: dir.actorName,
        roomId: dir.roomId,
        world,
        room,
        friends,
      }
      lastDirectory = snapshot
      return snapshot
    } catch (error) {
      const message = error instanceof ActorChatError ? error.message : '拉取雾都好友与房间目录失败'
      return { ok: false, message }
    }
  }
  function cachedTargets() {
    if (!lastDirectory || !isActorChatCurrent()) return []
    const now = Date.now()
    const out = []
    if (lastDirectory.world) {
      out.push({ chatId: lastDirectory.world.chatId, platform: 'wudu', kind: 'group', name: lastDirectory.world.name, last: now })
    }
    if (lastDirectory.room) {
      out.push({ chatId: lastDirectory.room.chatId, platform: 'wudu', kind: 'group', name: lastDirectory.room.name, last: now })
    }
    for (const f of lastDirectory.friends || []) {
      out.push({ chatId: f.chatId, platform: 'wudu', kind: 'private', name: f.name, last: now })
    }
    return out
  }
  async function verifyActorChatToolScope(originChatId) {
    const saved = getActorChatConfig()
    if (!saved) return false
    const ns = extractWuduNamespace(originChatId)
    if (!ns || ns !== saved.binding.ns) return false
    try {
      const status = await fetchActorStatus({ baseUrl: saved.baseUrl, credential: saved.credential, fetchImpl })
      return status.serverId === saved.binding.serverId &&
        status.actorId === saved.binding.actorId &&
        isActorChatCurrent(status)
    } catch {
      return false
    }
  }

  function revoke() {
    stopPending()
    lastDirectory = null
    const cfg = getConfig(), saved = active()
    if (saved?.mode === 'actor-chat') {
      for (const acc of ownerWuduAccounts()) {
        invalidateSource?.('wudu', acc)
        identity.unlink('wudu', acc)
      }
      const platforms = { ...cfg.platforms }
      delete platforms.wudu
      setConfig({ ...cfg, platforms })
      return { ...presentChat(), message: '已停用并解绑雾都游戏账号。' }
    }
    if (saved?.binding) {
      const account = wuduAccount(saved.binding)
      invalidateSource?.('wudu',account)
      identity.unlink('wudu',account)
      const platforms = {...cfg.platforms}
      delete platforms.wudu
      setConfig({...cfg,platforms})
    }
    return { ...present(), message:'已解绑 Aurabot 私聊会话。' }
  }
  return {
    present, connect, prepare, confirm, rotate, revoke,
    isChannelCurrent, isOwnerBound, isCurrent, getChannelBinding, getBinding, verifyToolScope, stopPending,
    isActorChatCurrent, getActorChatConfig, presentChat, enableChat, disableChat, syncStaleChat,
    fetchTargets, cachedTargets, verifyActorChatToolScope,
  }
}
