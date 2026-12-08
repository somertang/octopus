# 拖拽交互（dnd-kit）

工作台有两处拖拽交互，都基于 `@dnd-kit`。

## 为什么选 dnd-kit

| 候选 | 结论 |
|---|---|
| `@dnd-kit/core` + `@dnd-kit/sortable`（6.3.1 / 10.0.0） | **采用**。React 生态最主流的无头拖拽库，peer 依赖 `react >=16.8`（与本项目 React 19.2 兼容），`useSortable` 的排序语义正好匹配需求，自带键盘传感器与无障碍属性。打包体积小（vendor-dnd 块约 50KB）。 |
| `@dnd-kit/react`（0.5.3，新架构） | 不采用。2026-06 才发布，API 与旧版差异大，生态与文档尚在建设期。 |
| `react-beautiful-dnd` | 不采用。长期未维护，React 18+ 有并发渲染告警。 |
| `sortablejs` | 不采用。命令式 DOM 操作，与 React 19 的并发渲染配合别扭。 |

安装：`pnpm add @dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities`

## 两处交互

### 1. Agent 栏宽度拖拽

- 组件：`apps/web/src/lib/useAgentWidth.ts`（hook）+ `apps/web/src/layouts/AppLayout.tsx`（把手）
- 样式：`apps/web/src/index.css` 的 `.agent-resizer`
- 宽度通过 CSS 变量 `--agent-width` 驱动 grid 第三列
- 上下限：280px ~ 720px（`AGENT_MIN_WIDTH` / `AGENT_MAX_WIDTH`）
- 键盘可达：把手 `tabIndex=0`，←/→ 每次 16px，Shift 加速到 48px

实现要点：
- 拖拽期间在 **window** 上监听 `pointermove` / `pointerup` / `pointercancel`，
  而不是 `setPointerCapture`——拖拽可能移出把手甚至移出窗口，window 监听能保证
  「拖到哪都跟得上、松手一定收尾」。
- `pointermove` 用 `requestAnimationFrame` 节流，避免高频事件反复触发 React 重渲染。
- 松手时**立刻**写 localStorage。不能只靠拖拽期间的定时写入——那个定时器会在
  `dragging` 变 false 时被清理掉，宽度就丢了。
- 窄屏（≤1180px）Agent 栏是浮层，`.agent-resizer` 用 `display:none` 隐藏。

### 2. 热点广场卡片排序

- 组件：`apps/web/src/components/radar/SortableRadarColumn.tsx`（列容器）+
  `SortableRadarCard.tsx`（卡片外壳）
- 排序状态：`apps/web/src/lib/useRadarOrder.ts`
- 接入点：`apps/web/src/pages/RadarPanel.tsx` 的 `RadarBoard` / `PlatformColumn`

实现要点：
- **排序作用域是「平台列内」**，不跨列——热点广场的语义是按来源平台分列，
  跨列拖拽会破坏这个分组语义。
- 只有左上角把手能发起拖拽（`listeners` 只挂在把手上），卡片其余区域照常可点：
  标题是外链，旁边还有收藏/忽略等按钮。
- 把手绝对定位在卡片左侧外侧，**不占布局空间**，标题位置跟迁移前完全一致。
- 折叠分页时（默认只显示 6 条），`onReorder` 会把新顺序合并回完整列表，
  不可见的条目保持原相对位置接在后面。
- 新采集到的热点（不在排序表里）追加到末尾，不会打乱用户已排好的顺序。

## 持久化

两者都**只存 localStorage，不入库**——它们是「这台机器上我习惯的」个人显示偏好，
跟主题（`ws.theme`）是同一性质。服务端只管业务数据。

| Key | 内容 |
|---|---|
| `ws.agentWidth` | 数字，Agent 栏宽度（px） |
| `ws.radarOrder` | JSON `{ [sourceName]: itemId[] }`，按来源分组存顺序 |

隐私模式下 `localStorage` 可能抛错，代码里都做了 try/catch 兜底。

## 注意事项

- 拖拽库本身不做任何样式，`SortableRadarCard` 的视觉反馈（半透明 + 抬升阴影）
  是我们自己写的，跟项目主题一致。
- `dnd-kit` 的 live region 会自动播报拖拽状态（"Draggable item ... was dropped
  over ..."），这是无障碍的一部分，不要用 `aria-hidden` 屏蔽。
- 打包：`vite.config.ts` 的 manualChunks 里 `@dnd-kit` 单独成块。
  另外注意 `id.includes("/react/")` 这条规则会把 `@base-ui/react` 也匹配进去，
  必须用更精确的 `node_modules/react/` 正则，否则 300+ 个 Base UI 模块会混进
  react 块，把体积撑过 600KB 告警线。
