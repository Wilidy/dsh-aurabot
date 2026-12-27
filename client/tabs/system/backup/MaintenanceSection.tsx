import React, { useState } from '../../../core/ui/react.ts'
import { Btn, Card } from '../../../core/ui/ui.ts'
import { WelcomeMigration } from '../../../shell/WelcomeMigration.tsx'
import { SourceUpgrade } from '../../../core/ui/FrameworkUpdate.tsx'
import { VersionDialog } from '../../../core/ui/VersionDialog.tsx'
import { HistoryRollback, ResetData, MaintenanceActions } from '../../global/Maintenance.tsx'
import { BetaResidue } from '../../global/BetaResidue.tsx'

export function MaintenanceSection({ st, toast, reloadAccounts, dirty }) {
  const [importing, setImporting] = useState(false)
  const [versions, setVersions] = useState(false)
  return (
    <>
      <HistoryRollback toast={toast} />
      <BetaResidue dirty={dirty} toast={toast} />
      {st.sourceCheckout ? (
        <>
          <ResetData toast={toast} disabled={false} />
          <Card
            title="V2 框架版本"
            desc="本地源码跟随 GitHub v2 分支。更新会安装锁定的依赖并重新构建。完成后运行 pnpm dev 启动。"
          >
            <SourceUpgrade toast={toast} />
          </Card>
        </>
      ) : (
        <>
          <MaintenanceActions toast={toast} />
          <Card
            title="V2 框架版本"
            desc="升级到 Dive 前，请先导出完整 ZIP。Dive 使用独立目录，升级后可在「备份」中导入 Canvas 数据。这里只切换框架版本。要恢复数据，请使用上方的历史回滚。可从 GitHub Releases 选择可用版本。V2 正式版和 Candy 均保留，Beta 只保留最新版。重装不包含发版后的提交。要获取最新改动，请在「概览」检查开发版更新。请先备份。"
          >
            <Btn onClick={() => setVersions(true)}>选择版本</Btn>
          </Card>
        </>
      )}
      <Card title="导入 V1 数据" desc="可多次从原数据目录补导人格、聊天记录、记忆和其他支持的数据。每次可选择一份记忆库及目标机器人，已存在的数据按迁移规则去重。">
        <Btn onClick={() => dirty ? toast('请先保存或撤销当前更改', 'err') : setImporting(true)}>导入 V1 数据</Btn>
        {importing && <WelcomeMigration manual visible next={() => setImporting(false)} refresh={reloadAccounts} />}
      </Card>
      {!st.sourceCheckout && versions && (
        <VersionDialog
          name="AuraBot"
          current={st.version}
          onClose={() => setVersions(false)}
          onInstalled={toast}
        />
      )}
    </>
  )
}
