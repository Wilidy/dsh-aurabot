# Canvas 动效与 AffectUI 免费组件

本轮逐页打开官网的 75 个免费演示，检查实际渲染预览。下方列出预览入口。演示页的次级状态没有全部穷举。接入的组件取自 [AffectUI 上游源码](https://github.com/flohoeller/affectui/tree/1bded5c55fdf6b3328ecb166d84659f5240ca257)，保留 [MIT 许可](./LICENSE)，未使用 Pro 镜像。组件在本地构建，生产环境无需请求演示站。

## 已接入

| 本地组件 | 应用位置 | Canvas 的调整 |
| --- | --- | --- |
| [CoverFlow](./CoverFlow.tsx) | 人格管理的卡包 | 使用上游弹簧和投影。按住停稳后清除过期甩动速度。翻卡仅预览，激活仍需用户确认。 |
| [Button](./Button.tsx) 和 [IconButton](./IconButton.tsx) | 通用操作按钮、插件工具栏、概览模式切换和聊天输入栏 | 保留业务回调、提示和移动端说明。 |
| [Dialog](./Dialog.tsx) | 添加机器人、添加配置和管理多份配置 | 原生对话框管理焦点，打开和关闭沿触发按钮位置过渡。满宽底部面板只沿竖向回弹。 |
| [SegmentedControl](./SegmentedControl.tsx) | 绑定主人方式、通用短分段选择 | 整合禁用项与键盘导航。 |
| [Spinner](./Spinner.tsx)、[ShimmerLoader](./ShimmerLoader.tsx)、[EmptyState](./EmptyState.tsx) | 等待和空状态 | 继承主题颜色，保留本地错误反馈与操作。 |
| [TextReveal](./TextReveal.tsx) | 页面标题 | 进入时分段显现。 |

侧栏悬停和选中背景、页面聚光灯、聊天记录交叉淡入、移动工具栏沿用 Canvas 的逻辑和 DOM。涉及拖放、虚拟列表或保存中的业务状态时，优先保留焦点、数据和事件处理。组件共享主题变量，CSS 限定在控制台内部。

## 回归检查

在独立浏览器同时模拟系统要求减少动态效果、旧版关闭动画和旧版减弱动画。刷新后控制台应正常播放动效。旧键无需迁移，控制台停止读写它们。外观页只提供浅色和深色，新用户默认使用哦鲸鲸深色。组件卸载后停止逐帧任务。

- 概览中打开历史记录再收起，标题与会话区透明度交叉变化，退场完成才卸载。
- 从实时消息移到插件配置，悬停背景跨行滑动。点击人格管理，选中背景独立跟随。
- 卡片左右点击均经过多个角度。拖到约 49% 停稳后释放，沿弹簧轨迹回正。快速轻扫可以翻页。
- 在实时消息页添加机器人，按一次 Escape 沿原路径关闭，不产生配置。
- 在 390 px 视口打开插件操作，关闭时完成渐隐再隐藏。添加机器人面板展开时宽度不超过视口。

## 免费演示索引

### 组件（51）

[avatar](https://www.affectui.com/components/avatar) · [badge](https://www.affectui.com/components/badge) · [breadcrumb](https://www.affectui.com/components/breadcrumb) · [button](https://www.affectui.com/components/button) · [card](https://www.affectui.com/components/card) · [change-summary](https://www.affectui.com/components/change-summary) · [checkbox](https://www.affectui.com/components/checkbox) · [code-block](https://www.affectui.com/components/code-block) · [color-picker](https://www.affectui.com/components/color-picker) · [comment-thread](https://www.affectui.com/components/comment-thread) · [context-menu](https://www.affectui.com/components/context-menu) · [date-picker](https://www.affectui.com/components/date-picker) · [decision-inbox](https://www.affectui.com/components/decision-inbox) · [dialog](https://www.affectui.com/components/dialog) · [dropdown-menu](https://www.affectui.com/components/dropdown-menu) · [email-draft](https://www.affectui.com/components/email-draft) · [empty-state](https://www.affectui.com/components/empty-state) · [filter-menu](https://www.affectui.com/components/filter-menu) · [form-field](https://www.affectui.com/components/form-field) · [hover-card](https://www.affectui.com/components/hover-card) · [icon-button](https://www.affectui.com/components/icon-button) · [kbd](https://www.affectui.com/components/kbd) · [message-actions](https://www.affectui.com/components/message-actions) · [notification-stack](https://www.affectui.com/components/notification-stack) · [number-input](https://www.affectui.com/components/number-input) · [otp-input](https://www.affectui.com/components/otp-input) · [pagination](https://www.affectui.com/components/pagination) · [popover](https://www.affectui.com/components/popover) · [profile-menu](https://www.affectui.com/components/profile-menu) · [progress-tracker](https://www.affectui.com/components/progress-tracker) · [rating](https://www.affectui.com/components/rating) · [reaction-bar](https://www.affectui.com/components/reaction-bar) · [resizable](https://www.affectui.com/components/resizable) · [scroll-area](https://www.affectui.com/components/scroll-area) · [segmented-control](https://www.affectui.com/components/segmented-control) · [select](https://www.affectui.com/components/select) · [separator](https://www.affectui.com/components/separator) · [skeleton](https://www.affectui.com/components/skeleton) · [smart-recommendation](https://www.affectui.com/components/smart-recommendation) · [spinner](https://www.affectui.com/components/spinner) · [switch](https://www.affectui.com/components/switch) · [tag-input](https://www.affectui.com/components/tag-input) · [text-area](https://www.affectui.com/components/text-area) · [text-field](https://www.affectui.com/components/text-field) · [thinking-loader](https://www.affectui.com/components/thinking-loader) · [time-picker](https://www.affectui.com/components/time-picker) · [tips-panel](https://www.affectui.com/components/tips-panel) · [toggle-group](https://www.affectui.com/components/toggle-group) · [tool-call-card](https://www.affectui.com/components/tool-call-card) · [tooltip](https://www.affectui.com/components/tooltip) · [tree-view](https://www.affectui.com/components/tree-view)

### 动效（4）

[grid-background](https://www.affectui.com/motion/grid-background) · [number-ticker](https://www.affectui.com/motion/number-ticker) · [shimmer-loader](https://www.affectui.com/motion/shimmer-loader) · [text-reveal](https://www.affectui.com/motion/text-reveal)

### 交互插图（18）

[agent-team](https://www.affectui.com/illustrations/agent-team) · [cover-flow](https://www.affectui.com/illustrations/cover-flow) · [empty-calendar](https://www.affectui.com/illustrations/empty-calendar) · [enrichment-orbit](https://www.affectui.com/illustrations/enrichment-orbit) · [frost-cloud](https://www.affectui.com/illustrations/frost-cloud) · [ghosted-chat](https://www.affectui.com/illustrations/ghosted-chat) · [glow-cloud](https://www.affectui.com/illustrations/glow-cloud) · [integration-beam](https://www.affectui.com/illustrations/integration-beam) · [integration-grid](https://www.affectui.com/illustrations/integration-grid) · [layer-stack](https://www.affectui.com/illustrations/layer-stack) · [lead-sourcing](https://www.affectui.com/illustrations/lead-sourcing) · [logo-cluster](https://www.affectui.com/illustrations/logo-cluster) · [model-orbit](https://www.affectui.com/illustrations/model-orbit) · [model-wheel](https://www.affectui.com/illustrations/model-wheel) · [region-dach](https://www.affectui.com/illustrations/region-dach) · [side-folder](https://www.affectui.com/illustrations/side-folder) · [tab-overload](https://www.affectui.com/illustrations/tab-overload) · [team-invite](https://www.affectui.com/illustrations/team-invite)

### 页面区块（2）

[logo-marquee](https://www.affectui.com/blocks/logo-marquee) · [testimonial-wall](https://www.affectui.com/blocks/testimonial-wall)
