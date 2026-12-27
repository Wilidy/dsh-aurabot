import { GroupActions } from '../tabs/global/Groups.tsx'
import { AdapterRangeCard } from '../tabs/system/AdapterRangeCard.tsx'
import { AdapterChatCard } from '../tabs/system/AdapterChatCard.tsx'
import React from '../core/ui/react.ts'
import { PageEdits } from '../core/ui/page-edits.ts'
import { PluginControls } from '../core/ui/reset-settings.ts'
import { timeAgo } from '../core/ui/format.ts'
import { TabBoundary } from '../core/nav.ts'
import { Btn, FieldDefaults, FieldSaved, Seg, cx } from '../core/ui/ui.ts'
import { AccountCards } from '../tabs/bots/client.ts'
import { AdapterOwnerNotice, needsOwner } from '../tabs/bots/OwnerVerification.tsx'
import { PluginUsage } from '../tabs/system/plugin-usage.ts'
import { ExtPage } from '../tabs/system/modules.ts'
import { CapabilityNotice, NotRainMeowUsageLink } from './PluginNotices.tsx'

export function PanelContent({
  initialMarketSection,
  data, preferences, edits, page, actions, sidebar, toast, go, confirmLeave, debugRoute,
  commandEditName, commandReturnTab, setCommandReturnTab, manageEntry, adapterChatTab, startingAdapter,
  tourConnect, pendingTourAdd, setGuide, setTourStep, overviewMode, overviewVisit,
}) {
  const { st, boot, draft, setDraft, reload, backupPreview, lastSyncAt } = data
  const {
    appearance, changeAppearance, extraThemes, rename, voiceView, pickVoiceView, memoryView, pickMemoryView,
  } = preferences
  const { triggerFieldSpotlight, pageEdits, dirty, setD, save } = edits
  const {
    cfg, enabledAccounts, status, mods, hasUi, tabOf, sandboxUrl, folderId, curTab, pageId, pageMod,
    baseFieldDefaults, contributions, notice, pageConnection, selectedInstance, disabledPage,
    topStartupFailure, pageTitle, adapterTitle, featuredPage, voiceExtensions, PageView,
  } = page
  const { onModuleChange, probeService, reloadAccounts, changePlugin } = actions
  const {
    canvas, currentRow, pathView, runtimeHint, sidebarTabs, copyConfiguration,
    removeConfiguration, openPlugin, renderTabMark,
  } = sidebar
  const props = {
    st,
    boot,
    extraThemes,
    probeService,
    changePlugin,
    onModuleChange,
    draft,
    setDraft: setD,
    toast,
    reload,
    go,
    save,
    voiceView,
    setVoiceView: pickVoiceView,
    memoryView,
    setMemoryView: pickMemoryView,
  }

  const pluginControls = (mod, title, instance = undefined) => (
    <PluginControls
      {...props}
      canvas={canvas}
      rename={rename}
      title={title}
      key={mod.id + '@' + (instance || '')}
      copyConfiguration={copyConfiguration}
      removeConfiguration={removeConfiguration}
      mod={mod}
      instance={instance}
    />
  )
  const filterTab = curTab.id === 'security' && page.navTabs.find(t => t.id === 'ext:outbound-filter')
  const filter = filterTab && mods.find(m => m.id === filterTab.ext)
  const pair = page.selected.pluginTabs
  const recovery = curTab.id === 'ext:image-recovery'
  const tabContent = (content: React.ReactNode) => !pair ? content : (
    <div role="tabpanel" id="ab-plugin-view" aria-labelledby={'ab-plugin-' + curTab.id}>
      {recovery && <p className="ab-note" role="status">
        {pageMod.running ? '正在运行' : '未运行'} · 由框架管理，无需单独配置。
        {!pageMod.running && pageMod.error && !topStartupFailure && pageMod.error}
      </p>}
      {content}
    </div>
  )
  const usage = !curTab.page && pageMod?.usage && (
    <PluginUsage
      go={go}
      usage={pageMod.usage}
      extra={
        pageMod?.id === 'server-satori' ? (
          sandboxUrl ? <p>本机接入地址 <code>{new URL('/satori/v1', sandboxUrl).href}</code></p>
            : <p>本机接入地址暂不可用。</p>
        ) : pageMod?.id === 'adapter-onebot' && (selectedInstance ? selectedInstance.config : cfg.ext?.[pageMod.id])?.connectionMode === 'notrainmeow' ? (
          <NotRainMeowUsageLink
            running={Boolean(pageMod.running)}
            statusKey={
              String(pageConnection?.status || '') + ':' + String(pageMod.running || '')
            }
            toast={toast}
          />
        ) : null
      }
    />
  )

  const accountCards = pageId === 'overview' && (
    <AccountCards
      rows={enabledAccounts}
      onAdd={() => canvas.pickRoot()}
      go={go}
      toast={toast}
      reload={reload}
      right={
        lastSyncAt ? (
          <div className="ab-account-controls">
            <small className="ab-muted">{timeAgo(lastSyncAt) + '更新'}</small>
          </div>
        ) : null
      }
    />
  )

  return (
    <>
      <section
        key={pageId}
        data-page={pageId}
        className={cx(
          'ab-view',
          [
            'global',
            'connect',
            'security',
            'voice',
            'imagegen',
            'local',
            'video',
            'group',
            'speakup',
            'meme-wiki',
            'autotelic',
          ].includes(curTab.id) && 'ab-form-layout',
        )}
        aria-label={pageTitle}
      >
        {curTab.id === 'group' && window.history?.state?.aurabotRoute?.from === 'access' && (
          <Btn small kind="ghost" onClick={() => history.back()}>
            ‹ 返回会话限制
          </Btn>
        )}
        {!featuredPage && !curTab.page && curTab.id !== 'market' && (
          <div className="ab-view-heading">
            <h2 className="ab-view-title">
              {debugRoute ? (
                <>
                  工具调试<span className="ab-debug-separator"> · </span>
                  <span className="ab-debug-name">{debugRoute[3]}</span>
                </>
              ) : (
                adapterTitle?.length === 2 ? (
                  <>{adapterTitle[0]}<span className="ab-adapter-account">{adapterTitle[1]}</span></>
                ) : pair?.title || pageTitle
              )}
            </h2>
            {(folderId || curTab.id === 'global') && <GroupActions canvas={canvas} root={!folderId} />}
            {pageMod && !recovery && pluginControls(pageMod, pageTitle, curTab.instance)}
          </div>
        )}
        {pair && <div className="ab-flex" style={{ marginBottom: 16 }}>
          <Seg tabs={{ label: pair.title, id: 'ab-plugin', panel: 'ab-plugin-view' }}
            value={curTab.id} options={pair.options} onChange={id => go(id, 'ab-plugin-' + id)} />
        </div>}
        {!curTab.page && !commandEditName && !debugRoute && (
          <div key={'capabilities:' + curTab.id} className="ab-capabilities">
            <CapabilityNotice
              contributions={contributions}
              accountServices={pageMod?.kind === 'adapter'}
              onSelectCommand={(name) => {
                setCommandReturnTab(curTab.id)
                go('cmd:' + name)
              }}
            />
          </div>
        )}
        {currentRow && pathView?.frozen && !disabledPage &&
          <p className="ab-note" role="status">当前实例已开启，因上级分组停用而暂停运行。</p>}
        {!recovery && !curTab.page && startingAdapter !== pageMod?.id && disabledPage && (
          <p className="ab-note ab-service-off" role="status">
            {pageMod?.panel && !pageMod.settings?.length ? '插件已停用。可查看面板，联网操作需先启用。' : '插件已停用。配置可以先保存，启用后生效。'}
          </p>
        )}
        {!curTab.page && topStartupFailure && (
          <p className="ab-note err" role="alert">
            {topStartupFailure}
          </p>
        )}
        {startingAdapter && startingAdapter === pageMod?.id && (
          <p className="ab-note" role="status">
            正在启用适配器，等待连接…
          </p>
        )}
        {!contributions?.configError && pageConnection && startingAdapter !== pageMod?.id && !disabledPage && (
          <>
            <p
              role="status"
              className={
                'ab-note' +
                (pageConnection.status === 'error'
                  ? ' err'
                  : pageConnection.status === 'online'
                    ? ' ab-service-ready'
                    : ' warn')
              }
            >
              {pageConnection.status === 'online'
                ? '连接成功 · ' +
                  (pageConnection.nickname ||
                    pageConnection.appId ||
                    pageConnection.selfId ||
                    pageConnection.id)
                : (pageConnection.status === 'disabled' || pageConnection.reason === '已停用'
                    ? '正在启用适配器，等待连接…'
                    : pageConnection.reason || '正在连接') + '。可在下方修改连接参数并保存。'}
            </p>
            {needsOwner(pageConnection, cfg) && (
              <AdapterOwnerNotice
                key={JSON.stringify([pageConnection.instanceId, pageConnection.platform, pageConnection.id, pageConnection.selfId])}
                account={pageConnection} dirty={dirty} toast={toast} reloadAccounts={reloadAccounts}
              />
            )}
          </>
        )}
        {!curTab.page && curTab.id !== 'database' && !disabledPage && !pathView?.frozen && notice && (
          <p className={cx('ab-note', notice.tone)} role="status">{notice.text}</p>
        )}
        {!curTab.page && pageMod?.kind === 'adapter' && (
          <AdapterChatCard
            key={'chat:' + curTab.id + (adapterChatTab === curTab.id ? ':open' : ':closed')}
            instance={curTab.instance ? pageMod.id + '@' + curTab.instance : pageMod.id}
            initialOpen={adapterChatTab === curTab.id}
            personas={st.personas} draft={draft} setDraft={setDraft} saved={cfg}
            chatModule={mods.find(m => m.id === 'chat')} openChat={() => go('group')}
          />
        )}
        {!curTab.page && pageMod?.kind === 'adapter' && (
          <AdapterRangeCard
            key={'range:' + curTab.id}
            instance={curTab.instance ? pageMod.id + '@' + curTab.instance : pageMod.id}
            connections={st.connections || []}
            ranges={draft.adapterRanges || {}}
            onChange={(instance, value) => setDraft((prev) => ({
              ...prev, adapterRanges: { ...prev.adapterRanges, [instance]: value },
            }))}
          />
        )}
        {!curTab.ext && curTab.id !== 'database' && usage}
        <FieldDefaults.Provider value={baseFieldDefaults}>
          <FieldSaved.Provider value={st.config}>
            <TabBoundary onHome={() => go('overview')}>
              <PageEdits.Provider value={{ register: pageEdits.register, confirmLeave }}>
                {tabContent(<PageView
                  key={curTab.id === 'market' ? initialMarketSection : undefined}
                  {...props}
                  initialMarketSection={initialMarketSection}
                  usage={usage}
                  outboundSettings={filter && (
                    <ExtPage {...props} mod={filter.id} canvas={canvas}
                      header={{ title: filterTab.pageTitle, actions: pluginControls(filter, filterTab.pageTitle) }} />
                  )}
                  {...(page.personaId && { personaId: page.personaId })}
                  backupPreview={curTab.id === 'backup' ? backupPreview : undefined}
                  triggerFieldSpotlight={triggerFieldSpotlight}
                  debugRoute={debugRoute}
                  name={commandEditName || undefined}
                  returnTab={commandReturnTab || undefined}
                  initialManageTab={manageEntry.current}
                  onSelectCommand={(cmdName) => {
                    setCommandReturnTab(curTab.id)
                    go('cmd:' + cmdName)
                  }}
                  canvas={canvas}
                  rename={rename}
                  removeConfiguration={removeConfiguration}
                  openPlugin={openPlugin}
                  navTabs={commandEditName ? page.navTabs : sidebarTabs}
                  markTab={renderTabMark}
                  lastSyncAt={lastSyncAt}
                  onAddBot={tourConnect ? () => {
                    pendingTourAdd.current = true
                    setGuide('migration')
                  } : canvas.pickRoot}
                  openLayoutTour={() => {
                    setTourStep(0)
                    setGuide('appearance')
                  }}
                  accountCards={accountCards}
                  runState={status}
                  overviewMode={overviewMode}
                  overviewVisit={overviewVisit}
                  appearance={appearance}
                  changeAppearance={changeAppearance}
                  dirty={dirty}
                  reloadAccounts={reloadAccounts}
                  instance={curTab.instance}
                  runtimeHint={runtimeHint}
                  page={curTab.page}
                  mod={curTab.ext}
                  extensions={voiceExtensions}
                />)}
              </PageEdits.Provider>
            </TabBoundary>
          </FieldSaved.Provider>
        </FieldDefaults.Provider>
      </section>
      {curTab.ext || curTab.id === 'voice'
        ? null
        : mods
            .filter(
              (m) =>
                hasUi(m) &&
                tabOf(m) === curTab.id &&
                !(curTab.id === 'imagegen' && m.id === 'dsh-image'),
            )
            .map((m) => (
              <div key={'embed-' + m.id} style={{ marginTop: 14 }}>
                <ExtPage {...props} mod={m.id} embedded />
              </div>
            ))}
    </>
  )
}
