import { loginfolive, loggerError, getDataFilePath } from '../support.ts'
import fs from 'node:fs'
import path from 'node:path'
import { generateDynamicHash, parseDynamicContent, getDynamicEventName } from './dynamic-content.ts'

export class DynamicAPI {
  bot
  ctx
  pollIntervalId = null
  isPolling = false
  pollInterval = 60000
  lastDynamicBaseline = '0'

  recentDynamics = []
  maxRecentCount = 15

  dataFilePath
  constructor(bot, ctx) {
    this.bot = bot
    this.ctx = ctx

    this.dataFilePath = getDataFilePath(
      ctx,
      this.bot.selfId,
      'bilibili-dynamic',
      'recent-dynamics.json',
    )

    this.loadRecentDynamics()
  }

  ensureDataDir() {
    const dir = path.dirname(this.dataFilePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
  }

  loadRecentDynamics() {
    try {
      this.ensureDataDir()
      if (fs.existsSync(this.dataFilePath)) {
        const data = fs.readFileSync(this.dataFilePath, 'utf-8')
        const parsed = JSON.parse(data)
        this.recentDynamics = parsed.recentDynamics || []
        this.lastDynamicBaseline = parsed.lastBaseline || '0'
        loginfolive(`加载了 ${this.recentDynamics.length} 条最近动态记录`)
      }
    } catch (error) {
      loggerError('加载最近动态数据失败:', error)
      this.recentDynamics = []
    }
  }

  saveRecentDynamics() {
    try {
      this.ensureDataDir()
      const data = {
        recentDynamics: this.recentDynamics,
        lastBaseline: this.lastDynamicBaseline,
        updateTime: Date.now(),
      }
      fs.writeFileSync(this.dataFilePath, JSON.stringify(data, null, 2))
    } catch (error) {
      loggerError('保存最近动态数据失败:', error)
    }
  }
  generateDynamicHash(dynamic) {
    return generateDynamicHash(dynamic)
  }

  dynamicToSummary(dynamic) {
    const author = dynamic.modules.module_author
    return {
      id: dynamic.id_str,
      authorUid: author.mid,
      authorName: author.name,
      type: dynamic.type,
      timestamp: author.pub_ts,
      hash: this.generateDynamicHash(dynamic),
    }
  }

  async getPersonalDynamics(uid, offset) {
    loginfolive(`尝试获取 UP 主 ${uid} 的个人动态`)
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文或HTTP客户端已停用，跳过获取个人动态')
        return []
      }
      try {
        const response = await this.bot.http
          .getRenmuClient()
          .user.space(String(uid), offset ? String(offset) : undefined, true)
        const feed = response
        if (feed?.items) {
          loginfolive(`成功获取 UP 主 ${uid} 的 ${feed.items.length} 条动态`)
          return feed.items
        }
      } catch (error) {
        loginfolive(`新包获取 UP 主 ${uid} 动态失败，回退到原请求: ${String(error)}`)
      }
      const params: Record<string, string> = {
        host_mid: uid,
        timezone_offset: '-480',
        features:
          'itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,decorationCard,onlyfansAssetsV2,forwardListHidden,ugcDelete',
        web_location: '333.1365',
      }
      if (offset) {
        params.offset = offset
      }
      const res = await this.bot.http.http.get(
        'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space',
        {
          params,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        },
      )
      if (res.code === 0 && res.data?.items) {
        loginfolive(`成功获取 UP 主 ${uid} 的 ${res.data.items.length} 条动态`)
        return res.data.items
      } else {
        loggerError(`获取 UP 主 ${uid} 动态失败: ${res.message} (Code: ${res.code})`)
        return []
      }
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，跳过获取个人动态')
        return []
      }
      loggerError(`获取 UP 主 ${uid} 动态时发生错误: `, error)
      return []
    }
  }

  async getDynamicDetail(dynamicId) {
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文或HTTP客户端已停用，跳过获取动态详情')
        return null
      }
      const res = await this.bot.http.http.get(
        'https://api.bilibili.com/x/polymer/web-dynamic/v1/detail',
        {
          params: {
            id: dynamicId,
            timezone_offset: '-480',
            platform: 'web',
            gaia_source: 'main_web',
            features:
              'itemOpusStyle,opusBigCover,onlyfansVote,endFooterHidden,decorationCard,onlyfansAssetsV2,ugcDelete,onlyfansQaCard,commentsNewVersion',
            web_location: '333.1368',
          },
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        },
      )
      if (res.code === 0 && res.data?.item) {
        loginfolive(`成功获取动态 ${dynamicId} 的详情`)
        return res.data.item
      } else {
        loggerError(`获取动态 ${dynamicId} 详情失败: ${res.message} (Code: ${res.code})`)
        return null
      }
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，跳过获取动态详情')
        return null
      }
      loggerError(`获取动态 ${dynamicId} 详情时发生错误: `, error)
      return null
    }
  }

  async getAllFollowedDynamics(offset?: string, updateBaseline?: string) {
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文或HTTP客户端已停用，跳过获取动态')
        return []
      }
      const params: Record<string, string> = {
        timezone_offset: '-480',
        type: 'all',
        platform: 'web',
        features:
          'itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,decorationCard,onlyfansAssetsV2,forwardListHidden,ugcDelete',
        web_location: '333.1365',
      }
      if (offset) {
        params.offset = offset
      }
      if (updateBaseline && updateBaseline !== '0') {
        params.update_baseline = updateBaseline
      }
      const res = await this.bot.http.http.get(
        'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all',
        {
          params,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        },
      )
      if (res.code === 0 && res.data?.items) {
        loginfolive(`成功获取所有关注 UP 主的 ${res.data.items.length} 条动态`)

        if (res.data.update_baseline) {
          this.lastDynamicBaseline = res.data.update_baseline
        }
        return res.data.items
      } else {
        loggerError(`获取所有关注 UP 主动态失败: ${res.message} (Code: ${res.code})`)
        return []
      }
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，跳过获取动态')
        return []
      }
      loggerError('获取所有关注 UP 主动态时发生错误: ', error)
      return []
    }
  }

  startDynamicPolling(interval = 60000) {
    if (this.isPolling) {
      loginfolive('动态监听已在运行中')
      return
    }

    if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
      loginfolive('上下文已停用，无法启动动态监听')
      return
    }
    this.pollInterval = interval
    this.isPolling = true
    loginfolive(`开始监听动态更新，轮询间隔: ${interval}ms`)

    this.initializeRecentDynamics().catch((error) => {
      if (error.code !== 'INACTIVE_EFFECT') {
        loggerError('初始化最近动态列表失败: ', error)
      }
    })

    if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
      loginfolive('初始化过程中上下文已停用，停止启动动态监听')
      this.isPolling = false
      return
    }
    try {
      this.pollIntervalId = this.ctx.setInterval(async () => {
        if (this.ctx.scope.isActive) {
          await this.checkForNewDynamics()
        } else {
          loginfolive('上下文已停用，停止动态监听')
          this.stopDynamicPolling()
        }
      }, this.pollInterval)
    } catch (error) {
      if (error.message?.includes('inactive context')) {
        loginfolive('上下文已停用，无法创建定时器')
        this.isPolling = false
        return
      }
      loggerError('创建动态监听定时器时发生错误: ', error)
      this.isPolling = false
    }
  }

  stopDynamicPolling() {
    if (!this.isPolling) {
      return
    }
    if (this.pollIntervalId) {
      this.pollIntervalId()
      this.pollIntervalId = null
    }
    this.isPolling = false

    this.recentDynamics = []
    loginfolive('已停止动态监听并清理缓存')
  }

  async initializeRecentDynamics() {
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文已停用，跳过初始化')
        return
      }
      loginfolive('正在初始化最近动态列表...')

      const dynamics = await this.getAllFollowedDynamics()
      if (dynamics.length === 0) {
        loginfolive('未获取到任何动态，跳过初始化')
        return
      }

      const recentDynamics = dynamics.slice(0, this.maxRecentCount)
      this.recentDynamics = recentDynamics.map((dynamic) => this.dynamicToSummary(dynamic))

      this.saveRecentDynamics()
      loginfolive(
        `初始化最近动态列表完成，共 ${this.recentDynamics.length} 条动态，即将打印前5条视检：`,
      )

      this.recentDynamics.slice(0, 5).forEach((summary, index) => {
        loginfolive(
          `  ${index + 1}. ${summary.authorName} (${summary.authorUid}) - ${summary.type} - ${new Date(summary.timestamp * 1000).toLocaleString()}`,
        )
      })
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，跳过初始化')
        return
      }
      loggerError('初始化最近动态列表时发生错误: ', error)
    }
  }

  async checkForNewDynamics() {
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文已停用，跳过动态检查')
        return
      }
      loginfolive('开始检查新动态...')

      const dynamics = await this.getAllFollowedDynamics()
      if (dynamics.length === 0) {
        loginfolive('未获取到任何动态，跳过检查')
        return
      }
      const latestDynamics = dynamics.slice(0, 5)
      const latestSummaries = latestDynamics.map((dynamic) => this.dynamicToSummary(dynamic))
      loginfolive(`获取到 ${latestSummaries.length} 条最新动态，开始比对...`)

      const newDynamics = []
      for (let i = 0; i < latestSummaries.length; i++) {
        const latestSummary = latestSummaries[i]

        const existingIndex = this.recentDynamics.findIndex(
          (recent) => recent.id === latestSummary.id,
        )
        if (existingIndex === -1) {
          newDynamics.push(latestDynamics[i])
          loginfolive(
            `发现新动态: ${latestSummary.authorName} (${latestSummary.authorUid}) - ${latestSummary.type}`,
          )
        } else {
          const existingSummary = this.recentDynamics[existingIndex]
          if (existingSummary.hash !== latestSummary.hash) {
            newDynamics.push(latestDynamics[i])
            loginfolive(
              `发现动态更新: ${latestSummary.authorName} (${latestSummary.authorUid}) - ${latestSummary.type}`,
            )
          }
        }
      }
      if (newDynamics.length > 0) {
        loginfolive(`总共发现 ${newDynamics.length} 条新动态或更新`)

        const allSummaries = [...latestSummaries, ...this.recentDynamics]
        const uniqueSummaries = new Map()

        allSummaries.forEach((summary) => {
          if (
            !uniqueSummaries.has(summary.id) ||
            uniqueSummaries.get(summary.id).timestamp < summary.timestamp
          ) {
            uniqueSummaries.set(summary.id, summary)
          }
        })

        this.recentDynamics = Array.from(uniqueSummaries.values())
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, this.maxRecentCount)

        uniqueSummaries.clear()

        this.saveRecentDynamics()

        const sortedNewDynamics = newDynamics.sort(
          (a, b) => a.modules.module_author.pub_ts - b.modules.module_author.pub_ts,
        )
        for (const dynamic of sortedNewDynamics) {
          await this.emitDynamicEvent(dynamic)

          await this.ctx.sleep(100)
        }
      } else {
        loginfolive('未发现新动态')
      }
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，停止动态监听')
        this.stopDynamicPolling()
        return
      }
      loggerError('检查新动态时发生错误: ', error)
    }
  }

  async emitDynamicEvent(dynamic) {
    try {
      if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
        loginfolive('上下文已停用，跳过事件触发')
        return
      }
      const author = dynamic.modules.module_author
      const dynamicContent = dynamic.modules.module_dynamic

      const eventData = {
        dynamicId: dynamic.id_str,
        type: dynamic.type,
        author: {
          uid: author.mid,
          name: author.name,
          face: author.face,
          action: author.pub_action,
          timestamp: author.pub_ts,
        },
        content: this.parseDynamicContent(dynamicContent),
        rawData: dynamic,
      }

      const eventName = this.getDynamicEventName(dynamic.type)
      loginfolive(`触发动态事件: ${eventName}, UP主: ${author.name} (${author.mid})`)

      this.ctx.emit('bilibili/dynamic-update', eventData)

      this.ctx.emit(eventName, eventData)
    } catch (error) {
      if (error.code === 'INACTIVE_EFFECT') {
        loginfolive('上下文已停用，跳过事件触发')
        return
      }
      loggerError('触发动态事件时发生错误: ', error)
    }
  }
  parseDynamicContent(dynamicContent) {
    return parseDynamicContent(dynamicContent)
  }

  getDynamicEventName(dynamicType) {
    return getDynamicEventName(dynamicType)
  }

  isPollingActive() {
    return this.isPolling
  }

  setPollInterval(interval) {
    this.pollInterval = interval
    if (this.isPolling) {
      this.stopDynamicPolling()
      this.startDynamicPolling(interval)
    }
  }

  getCurrentBaseline() {
    return this.lastDynamicBaseline
  }

  setBaseline(baseline) {
    this.lastDynamicBaseline = baseline
  }

  getRecentDynamicsSummary() {
    return this.recentDynamics.slice()
  }

  async manualCheck() {
    if (!this.ctx.scope.isActive || this.bot.http.isDisposed) {
      loginfolive('上下文已停用，无法执行手动检查')
      return
    }
    if (!this.isPolling) {
      loginfolive('动态监听未启动，无法执行手动检查')
      return
    }
    loginfolive('执行手动动态检查...')
    await this.checkForNewDynamics()
  }
}
