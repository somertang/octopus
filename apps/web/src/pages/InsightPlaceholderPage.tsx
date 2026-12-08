/**
 * 需要第三方榜单数据的三个页面：低粉爆文 / 低粉爆图 / 爆款对标。
 *
 * 现状：这三项在参考站是会员付费内容，数据来自平台侧的真实阅读量与账号基线。
 * 我们目前只有 11 个公开热榜源，**没有**任何别人账号的阅读数据，
 * 所以这里只做页面骨架 + 口径说明，不摆假榜单。
 *
 * 摆假数据的代价：用户会拿它做判断，而数字是编的。
 * 界面上宁可写「还没接通」，也不能给出一张看起来像真的榜单。
 */

import { useNavigate } from "@tanstack/react-router";
import { Button, Card, PageHeader, PageScroll } from "@/components/ui";
import { useWorkspace } from "@/state/workspace";

type Kind = "lowfans-post" | "lowfans-image" | "benchmark";

const CONFIG: Record<
  Kind,
  {
    title: string;
    sub: string;
    /** 参考站口径，写出来让人知道接通后是什么口径 */
    metric: string[];
    /** 需要什么才能接通 */
    needs: string[];
    note: string;
  }
> = {
  "lowfans-post": {
    title: "低粉爆文",
    sub: "粉丝量不高、但单篇阅读远超自己基线的笔记",
    metric: [
      "入榜条件：阅读 ≥ 1 万，且账号常态阅读基线 ≤ 5000，阅读提升 ≥ 5 倍",
      "爆发倍率 = 本篇阅读 ÷ 账号基线（是倍数，不是百分比）",
      "基线取「中位数」与「均值 35%」中较大者，窗口 90 天",
    ],
    needs: [
      "小红书/公众号的单篇阅读量与账号粉丝量",
      "按账号聚合的历史基线（至少 90 天窗口）",
      "按赛道分类的账号池",
    ],
    note: "平台没有公开的按账号阅读量接口。参考站是靠自有数据池做的，属于会员付费内容。",
  },
  "lowfans-image": {
    title: "低粉爆图",
    sub: "同样是小号，但封面/配图的互动率明显高于基线",
    metric: [
      "入榜条件与低粉爆文同源，区别在于看的是「图片互动」而非正文阅读",
      "需要能区分「图带来的点击」与「正文带来的完读」",
    ],
    needs: [
      "单篇的曝光、点击、收藏分别计数",
      "封面图与正文图的归属关系",
      "账号级图片互动基线",
    ],
    note: "连平台创作者后台都不直接给「图片互动率」，需要自己按篇采集后计算。",
  },
  benchmark: {
    title: "爆款对标",
    sub: "按月、按领域列出对标账号，看别人怎么起量",
    metric: [
      "按月 × 领域列账号（参考站 11 月列了 491 个）",
      "每个账号标：粉丝量、近 30 天爆款篇数、代表选题",
    ],
    needs: [
      "账号维度的常态化榜单（谁在涨、涨多少）",
      "账号与领域/赛道的映射",
      "历史留存（否则看不出「这个月比上个月好」）",
    ],
    note: "需要长期、按账号维度的采集，单次抓取做不出来。",
  },
};

export function InsightPlaceholderPage({ kind }: { kind: Kind }) {
  const cfg = CONFIG[kind];
  const { currentPlatform, currentAccount, accounts, switchAccount } = useWorkspace();
  const navigate = useNavigate();
  const target = accounts.find((a) => a.platform === "xhs");

  // 平台守卫：这三个榜单只服务小红书工作区，跨工作区直达时只给提示，不渲染主体
  if (currentPlatform !== "xhs") {
    return (
      <PageScroll className="px-8 py-7">
        <PageHeader title={cfg.title} sub="仅小红书工作区可用" />
        <Card className="space-y-3 border-attention/50">
          <div className="flex items-center gap-2">
            <span className="rounded bg-attention-subtle px-2 py-0.5 text-xs font-medium text-attention-strong">
              跨工作区
            </span>
            <span className="text-sm text-muted-foreground">这个页面不在当前工作区展示</span>
          </div>
          <p className="text-sm leading-relaxed">
            当前工作区为「{currentAccount.name}（{currentAccount.platformLabel}）」。
            「{cfg.title}」只服务小红书工作区。
          </p>
          {target ? (
            <Button size="sm" variant="outline" onClick={() => switchAccount(target.slug)}>
              切换到 {target.name} →
            </Button>
          ) : null}
        </Card>
      </PageScroll>
    );
  }

  return (
    <PageScroll className="px-8 py-7">
      <PageHeader title={cfg.title} sub={cfg.sub} />

      <Card className="mb-4 space-y-3 border-attention/50">
        <div className="flex items-center gap-2">
          <span className="rounded bg-attention-subtle px-2 py-0.5 text-xs font-medium text-attention-strong">
            还没接通数据
          </span>
          <span className="text-sm text-muted-foreground">这一页现在没有任何榜单数据</span>
        </div>
        <p className="text-sm leading-relaxed">
          这里需要别人账号的真实阅读量、粉丝量和历史基线，而我们目前只有公开热榜源
          （微博、知乎、百度、抖音、头条、贴吧、B站、V2EX、掘金、HN、GitHub），
          <b>没有任何第三方账号的内容数据</b>。
        </p>
        <p className="text-sm text-muted-foreground">{cfg.note}</p>
        {/* 空页面必须给出「现在能去哪」：这两个入口是当前真实可用的替代路径 */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" onClick={() => void navigate({ to: "/topics/radar" })}>
            去热点广场
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/inspiration/library" })}
          >
            去选题灵感库
          </Button>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-2">
          <div className="text-sm font-medium">接通后的榜单口径</div>
          <ul className="space-y-1.5 text-sm text-muted-foreground">
            {cfg.metric.map((m) => (
              <li key={m} className="flex gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-muted-foreground" />
                <span>{m}</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="space-y-2">
          <div className="text-sm font-medium">还需要什么才能接通</div>
          <ul className="space-y-1.5 text-sm text-muted-foreground">
            {cfg.needs.map((n) => (
              <li key={n} className="flex gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-muted-foreground" />
                <span>{n}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card className="mt-4 space-y-2 text-sm">
        <div className="font-medium">现在能做什么</div>
        <p className="text-muted-foreground">
          在这三项接通之前，「热点广场」看今天有什么、「选题灵感库」决定做哪个，
          这两条已经能用。它们不依赖别人的账号数据。
        </p>
        <p className="text-xs text-muted-foreground">
          如果你有可用的数据来源（比如自己导出的后台表格、或某个榜单的访问权限），
          告诉我，我可以按你给的数据先做手动导入版本。
        </p>
      </Card>
    </PageScroll>
  );
}
