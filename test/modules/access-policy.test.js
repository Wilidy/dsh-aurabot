import { publicConfig, mergeFromPanel } from '../../src/core/config/panel.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalize } from '../../src/core/config/index.ts'
import { featureDecision, permits } from '../../src/core/config/permissions.ts'
import { changeAccess, commandAllowed, diagnose } from '../../src/core/config/access-policy.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { deferredChatTools, loaderName } from '../../src/core/module/kernel/chat-tools.ts'
import { namedModuleDef } from '../../src/core/module/loader.ts'
import { chatListTools } from '../../packages/modules/chat-tools/whitelist.ts'
import { registerPermissionRoutes } from '../../packages/app/panel/system/permissions.ts'
import { createMessageFeed } from '../../packages/app/runtime/message-feed.ts'

const scope = { platform:'matrix',botId:'a/b' }
const userId='@test:example.net', channelId='!chat:example.net'
const target = {...scope, type:'channel', id:channelId}
const base = () => normalize({enabled:true,owners:[{...scope,userId:'boss',role:5}],
  inboundAccess:{groups:[{...scope,id:channelId}],limitGroups:true,limitPrivate:true,privateUsers:[],blockedUsers:[]}})
const allow = {action:'allow',keys:['drawing','video']}
test('既有媒体授权分别迁移、旧配置重存、单项变更和过期均保持隔离',()=>{
  const previous=normalize({permissionVersion:3,permissions:{level1:['media'],level2:[]}})
  assert.deepEqual(previous.permissions.level1,['video','cover'])
  assert.deepEqual(previous.permissions.level2,[])
  const cfg=normalize(changeAccess(base(),{...scope,userId},{...allow,minutes:1}))
  const form = publicConfig(cfg)
  assert.equal(form.accessRules,undefined)
  assert.deepEqual(mergeFromPanel(cfg,form).accessRules,cfg.accessRules)
  for(const k of allow.keys) assert.equal(permits(cfg,1,k,target,userId),true)
  assert.equal(permits(cfg,1,'cover',target,userId),false)
  assert.equal(permits(cfg,1,'drawing',{...target,botId:'other'},userId),false)
  assert.equal(permits(cfg,1,'drawing',{...target,platform:'qq'},userId),false)
  assert.equal(permits(cfg,1,'drawing',target,'other'),false)
  assert.equal(permits(cfg,0,'drawing',target,userId),false)
  cfg.accessRules[0].expiresAt = Date.now()-1
  assert.equal(permits(cfg,1,'drawing',target,userId),false)
  assert.equal(normalize(cfg).accessRules.length,1)
  assert.throws(()=>changeAccess(cfg,{...scope,userId},{...allow,keys:['harness']}))
  assert.throws(()=>changeAccess(cfg,{...scope,userId},{...allow,minutes:-1}))
})
test('优先级、继承、管理员与主人、聊天准入分离',()=>{
  let cfg=changeAccess(base(),{...scope,channelId},{...allow,action:'deny'})
  cfg=changeAccess(cfg,{...scope,userId},allow)
  assert.equal(permits(cfg,1,'drawing',target,userId),true)
  assert.equal(permits(cfg,2,'drawing',target,'other'),false)
  const subject={...scope,channelId,userId}
  cfg=changeAccess(cfg,subject,{...allow,action:'deny'})
  assert.equal(featureDecision(cfg,2,'drawing',target,userId).source,'频道内用户规则')
  for(const n of [1,2,3,4,5])assert.equal(permits(cfg,n,'drawing',target,userId),n>=4)
  cfg=changeAccess(cfg,subject,{...allow,action:'inherit'})
  const directory={level:()=>1}
  assert.equal(diagnose(cfg,directory,subject).admitted,true)
  assert.equal(diagnose(cfg,directory,{...subject,channelId:'other'}).admitted,false)
  assert.equal(permits(cfg,1,'drawing',target,userId),true)
})
test('100 指令选择 50 条，一次撤销，不影响私聊、其他账号和管理员',()=>{
  const keys=Array.from({length:100},(_,i)=>'指令'+i)
  const session={bot:{platform:scope.platform,id:scope.botId},type:'channel',channelId,authority:1}
  const subject={...scope,channelId}
  const cfg=normalize(changeAccess(base(),subject,{action:'commands',mode:'only',keys:keys.slice(0,50)}))
  assert.deepEqual(keys.filter(k=>commandAllowed(cfg,session,k)),keys.slice(0,50))
  for(const overrides of [{authority:4},{authority:5},{type:'private'},{channelId:'other'}])
    assert.equal(commandAllowed(cfg,{...session,...overrides},keys[99]),true)
  assert.equal(commandAllowed(changeAccess(cfg,subject,{action:'commands',mode:'inherit'}),session,keys[99]),true)
})
test('模型折叠、按旧名加载、单项授权后实时检查及来源撤销', async()=>{
  let cfg=base(), rank=4
  const bot={platform:scope.platform,id:scope.botId,status:'online',selfId:'s'}
  const ctx={bots:{get:()=>bot},require:()=>({authority:()=>rank,level:()=>1}),
    root:{get config(){return cfg}, update:fn=>{cfg=normalize(fn(cfg))}}}
  const where={target,bot,level:'full',actors:()=>['boss'],sessionId:'session',chat:{kind:'channel',chatId:'test'},
    session:{userId:'boss',authority:4,platformTurn:true,participantRanks:[4],sourceMessage:()=>({userId:'boss',authority:rank})}}
  const rec={key:'chat-tools',moduleId:'chat-tools',source:'builtin',def:namedModuleDef({apply(){}}),
    tools:[()=>chatListTools(ctx,where)]}
  const registry=createContributions(new Map([[rec.key,rec]]),()=>cfg,assert.fail,assert.fail)
  const view=()=>registry.chatTools(where,false,{turn:1})
  const tools=view(),loader=tools.find(t=>t.name===loaderName)
  assert.ok(loader.description.includes('chat_access'))
  const direct=deferredChatTools(tools)
  const group=direct.find(t=>t.name==='aura-tool-chat_authority')
  assert.ok(group)
  const input={actions:'access_rules',...allow,user_id:userId,channel_id:'here',minutes:60}
  assert.equal((await group.execute(input)).ok,true)
  assert.equal(permits(cfg,1,'drawing',target,userId),true)
  assert.equal((await loader.execute({tools:['access_rules']})).ok,true)
  assert.ok(view().some(t=>t.name===group.name))
  rank=1
  assert.equal((await group.execute({...input,action:'deny'})).ok,false)
  assert.equal(permits(cfg,1,'drawing',target,userId),true)
})
test('控制台要求所有者，频道目录无名称时不访问平台，消息元素单独读取',async()=>{
  let cfg=base()
  cfg.inboundAccess.privateUsers = []
  cfg.imageGen.ownerOnly = false
  const routes=new Map()
  const ctx={get:()=>({admit:req=>({peer:{principal:{kind:req.role}}})})}
  registerPermissionRoutes({ctx,http:{route:(key,fn)=>routes.set(key,fn),readBody:req=>req.body},
    directory:{level:()=>1,labelsFor:()=>[]},bots:{list:()=>{throw Error('不应请求平台')}},
    adapterRegistry:{instanceOf:()=>null},getConfig:()=>cfg,setConfig:next=>{cfg=normalize(next)}})
  assert.deepEqual((await routes.get('/permissions/access-names')()).names,{})
  const req={method:'POST',headers:{'content-type':'application/json'},body:{...scope,userId,...allow}}
  const policy=routes.get('/permissions/policy')
  assert.equal((await policy(req)).ok,false)
  assert.equal((await policy({...req,role:'owner'})).report.decisions.find(r=>r.feature==='drawing').allowed,true)
  const feed=createMessageFeed()
  feed.receive({platform:'matrix',id:'a/b',selfId:'s'},{userId,channelId,type:'channel',messageId:'x',
    elements:[{type:'text',attrs:{content:'hello',token:'secret'}},{type:'image',attrs:{src:'file:///secret'}}]})
  const poll=feed.read('',0)
  const row=feed.locate(poll.epoch,1)
  assert.ok(row)
  assert.equal('elements' in row,false)
  assert.equal(feed.elements(row).elements[0].attrs.content,'hello')
  assert.equal(JSON.stringify(feed.elements(row)).includes('secret'),false)
})

test('跟随分组用运行时路径，新指令和子分组生效，独立准入不影响拦截优先级',async()=>{
  const {acceptsInbound}=await import('../../src/chat/inbound/filter/global-access.ts')
  const bot={platform:scope.platform,id:scope.botId}
  const session={bot,channelId,type:'channel',userId,authority:2}
  const cfg=normalize(changeAccess(base(),{...scope,channelId},{action:'commands',mode:'only',keys:[],groups:['folder']}))
  const live = new Map([['plugin@a',['folder','child']]])
  const check=()=>commandAllowed(cfg,session,'刚安装','plugin@a',k=>live.get(k))
  assert.equal(check(),true)
  live.set('plugin@a',['elsewhere'])
  assert.equal(check(),false)
  const gate={...cfg.inboundAccess,allBots:[{...scope,only:'group'}],groups:[]}
  assert.equal(acceptsInbound(gate,bot,session),true)
  assert.equal(acceptsInbound(gate,bot,{...session,type:'private'}),false)
  gate.blockedUsers=[{...scope,id:userId,enforced:true}]
  assert.equal(acceptsInbound(gate,bot,session),false)
})

test('多人合并不借用其他人的授权，执行阶段再次判断临时授权',async()=>{
  let cfg=changeAccess(base(),{...scope,userId},allow)
  const rec={key:'imagegen',source:'builtin',moduleId:'imagegen',def:namedModuleDef({apply(){}}),
    tools:[()=>[{name:'draw_image',description:'绘图',execute:()=>({ok:true})}]]}
  const registry=createContributions(new Map([[rec.key,rec]]),()=>cfg,assert.fail,assert.fail)
  const session={userId,authority:1,participantIds:[userId],participantRanks:[1],platformTurn:true}
  const view=()=>registry.chatTools({session,sessionId:'test',target,chat:{kind:'channel'}},false,{turn:1})
  const [tool]=view()
  assert.ok(tool)
  cfg=changeAccess(cfg,{...scope,userId},{...allow,action:'inherit'})
  assert.equal((await tool.execute({})).ok,false)
  cfg=changeAccess(cfg,{...scope,userId},allow)
  session.participantRanks.push(1)
  session.participantIds.push('guest')
  session.userId=undefined
  assert.equal(view().length,0)
})
