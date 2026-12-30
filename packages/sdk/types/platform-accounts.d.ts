export type BrowserPlatform = '抖音' | '小红书' | '小黑盒' | '红果短剧'
export type AccountState = 'unknown' | 'public' | 'signedIn' | 'login' | 'verify' | 'restricted'
export interface PlatformAccountStatus {
  site: BrowserPlatform
  state: AccountState
  updated: number
  busy: boolean
  pending: 'desktop' | null
  windowOpen: boolean
  retryAt: number
}
export interface PlatformPage {
  goto(url: string, options?: object): Promise<unknown>
  waitForSelector(selector: string, options?: object): Promise<unknown>
  evaluate<T>(script: string): Promise<T>
  url(): string
  /** 传入秒数时，仅截取已暂停在该位置且无遮挡的目标播放器。 */
  videoFrame?(second?: number): Promise<string | undefined>
}
export interface PlatformAccounts {
  status(site: BrowserPlatform): PlatformAccountStatus
  withPage<T>(
    site: BrowserPlatform,
    read: (page: PlatformPage) => Promise<T>,
    signal?: AbortSignal,
    onBlocked?: (state: 'login' | 'verify') => void,
  ): Promise<T>
  openLogin(site: BrowserPlatform): Promise<void>
  check(site: BrowserPlatform): Promise<PlatformAccountStatus>
  bilibili(): import('./bilibili.js').BilibiliService | undefined
}
