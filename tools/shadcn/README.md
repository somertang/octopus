# shadcn/ui 组件维护

本目录的脚本用于在**无法使用 `shadcn add` CLI** 的环境下，从官方 registry 落地组件。

## 为什么不用 `shadcn add`

`pnpm dlx shadcn@latest add ...` 在本机会走到一条会被中断的网络链路
（报 `other side closed`），而 `curl` 直连 `ui.shadcn.com` 正常。
因此改用等价的「拉 registry-item.json → 本地转换」流程。

## 用法

```bash
# 1. 拉取需要的组件（style 为 base-nova，与 components.json 一致）
cd apps/web
for n in button card badge; do
  curl -sS "https://ui.shadcn.com/r/styles/base-nova/$n.json" -o "/tmp/$n.json"
done

# 2. 落地到项目（会处理导入路径与 IconPlaceholder）
node ../../tools/shadcn/land-registry.mjs /tmp-shadcn-src src/components/ui ui
```

脚本会做四件事：

1. `registry/base-nova/ui/x.tsx` → `src/components/ui/x.tsx`
2. `import { cn } from "cn"` → `from "@/lib/cn"`
3. registry 内部相对导入 → `@/components/ui/...`
4. `<IconPlaceholder lucide="XIcon" ... />` → 真实的 `lucide-react` 图标

## AI Elements 的 pattern

AI Elements 不是 registry 组件，而是官方文档里的**代码示例**，直接从 Markdown 抄：

```bash
curl -sS "https://ui.shadcn.com/docs/ai-elements/base/chat.md"
curl -sS "https://ui.shadcn.com/docs/ai-elements/base/message.md"
curl -sS "https://ui.shadcn.com/docs/ai-elements/base/tool.md"
curl -sS "https://ui.shadcn.com/docs/ai-elements/base/confirmation.md"
curl -sS "https://ui.shadcn.com/docs/ai-elements/base/prompt-input.md"
```

本项目的组合层在 `apps/web/src/components/ai-elements/`：

- `markdown.tsx` — Streamdown 流式 Markdown 渲染
- `tool-call.tsx` — 工具调用行（可展开查看入参/出参/检索链接）

## 注意事项

- 本项目在 `apps/web/src/components/ui/index.tsx` 保留了**兼容层**，
  对外暴露原有业务 props（`Button variant="primary"`、`Badge tone`、`size="sm"` 26px 等）。
  改组件时不要破坏这些 props，否则 20 个引用文件会一起坏掉。
- shadcn 组件内部把圆角/内边距写死在基类里，`twMerge` 覆盖不赢，
  需要覆盖时用 Tailwind v4 的重要修饰符（`rounded-md!`、`p-4!`）。
- 本项目的 `--muted` 是「次要文字色」，与 shadcn「弱背景」语义相反；
  已统一为 `--muted-foreground`，新增代码请遵循 shadcn 命名。

## 焦点提示（focus ring）由谁负责

这条约定曾导致一个真实 Bug：**Agent 面板输入框聚焦时出现双框**
（外层容器一圈 + 输入框自身一圈）。

### 关键前提：全局焦点规则必须在 `@layer base` 里

`apps/web/src/index.css` 的键盘焦点规则写在 `@layer base` 内：

```css
@layer base {
  :where(a, button, [role="button"], input, select, textarea)
    :not([data-slot="input-group-control"]):focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: 2px;
    border-radius: 4px;
  }
}
```

**不能写在层外。** CSS cascade layer 规定「层外样式优先级高于任何 `@layer`」，
与选择器特异性无关。留在层外会压过 Tailwind `@layer utilities` 里的
`outline-none` / `outline-hidden`，导致**组件无法关闭自身的焦点环**。

### 三条规则

1. **有边框/圆角容器的控件**（button / input / select / switch / 卡片型链接）
   → 焦点提示由**自己**画：`focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50`。
   同时保留 `outline-none`，让全局兜底规则不叠加第二圈。

2. **纯文字型元素**（`hover:underline` 的文字链接、Tab 标签）
   → **不要**加 ring（视觉突兀），交给全局兜底规则的 outline 圈。

3. **InputGroup 内的控件**（`data-slot="input-group-control"`）
   → **绝对不要**画自己的 outline/ring。焦点提示由**外层 InputGroup 容器**统一画
   （`has-[[data-slot=input-group-control]:focus-visible]:border-ring` + `ring-3`）。
   控件自己再画一圈就是「双框」。全局规则也显式排除了这类控件。

### 判断方法

新增可聚焦元素前，先看它**有没有自带 `focus-visible:ring`**：

- 有 → 不用管，全局兜底规则在 base 层，优先级低于 utilities，不会叠加。
- 没有 → 按上面三条规则决定：块级加 ring，文字型留 outline。
