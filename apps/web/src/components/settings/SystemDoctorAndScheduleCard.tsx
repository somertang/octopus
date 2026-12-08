import { useCallback, useEffect, useState } from "react";
import { Clock, RefreshCw, Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { Badge, Button, Card } from "@/components/ui";
import { CheckField } from "@/components/ui/check-field";
import { api } from "@/lib/api";

type DoctorReport = Awaited<ReturnType<typeof api.systemDoctor>>["report"];
type ScheduleState = Awaited<ReturnType<typeof api.systemSchedules>>;
type JobsState = Awaited<ReturnType<typeof api.systemJobs>>;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 任务类型的中文名：与 job-scheduler.ts 注册的 type 一一对应 */
const JOB_TYPE_LABELS: Record<string, string> = {
  radar: "热点雷达抓取",
  "chrome-metrics": "数据回采",
  "weekly-digest": "周报推送",
};

/** 任务时间显示：同日省掉年份，跨年仍能分辨 */
function fmtJobTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SystemDoctorAndScheduleCard() {
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);

  const [sched, setSched] = useState<ScheduleState | null>(null);
  /** 最近任务执行（F3）：没有执行记录时也要能说清「为什么没有」 */
  const [jobsState, setJobsState] = useState<JobsState | null>(null);
  const [radarMode, setRadarMode] = useState<"interval" | "daily">("daily");
  const [radarMinutes, setRadarMinutes] = useState(60);
  const [radarTimes, setRadarTimes] = useState("09:00");
  const [collectMinutes, setCollectMinutes] = useState(360);
  const [saving, setSaving] = useState(false);

  const runDoctor = useCallback(async () => {
    setDoctorLoading(true);
    try {
      const res = await api.systemDoctor();
      setDoctor(res.report);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "体检失败");
    } finally {
      setDoctorLoading(false);
    }
  }, []);

  const loadSchedules = useCallback(async () => {
    try {
      // 调度配置与执行记录一起拉：两者是同一个问题的两面（配了什么 / 跑没跑）
      const [res, jobsRes] = await Promise.all([api.systemSchedules(), api.systemJobs()]);
      setSched(res);
      setJobsState(jobsRes);
      if (res.schedules.radar.mode === "interval") {
        setRadarMode("interval");
        setRadarMinutes(res.schedules.radar.minutes);
      } else {
        setRadarMode("daily");
        setRadarTimes(res.schedules.radar.times.join(", "));
      }
      if (res.schedules.metricsCollect.mode === "interval") {
        setCollectMinutes(res.schedules.metricsCollect.minutes);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void runDoctor();
    void loadSchedules();
  }, [runDoctor, loadSchedules]);

  async function saveSchedules() {
    if (!sched) return;
    setSaving(true);
    try {
      const radar =
        radarMode === "interval"
          ? { mode: "interval" as const, minutes: Number(radarMinutes) }
          : {
              mode: "daily" as const,
              times: radarTimes
                .split(/[,，\s]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            };
      const res = await api.saveSystemSchedules({
        enabled: sched.schedules.enabled,
        radar,
        metricsCollect: { mode: "interval", minutes: Number(collectMinutes) },
        weeklyDigest: sched.schedules.weeklyDigest,
        expectedUpdatedAt: sched.schedules.updatedAt ?? null,
      });
      setSched(res);
      toast.success(
        res.running
          ? "调度配置已保存并热重载生效（运行中）"
          : "调度配置已保存（调度器当前暂停）",
      );
      void runDoctor();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存调度失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-2">
      {/* 系统一键体检 */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Stethoscope className="h-4 w-4 text-primary" />
            <div className="font-medium text-fg">系统健康体检（Doctor）</div>
            {doctor ? (
              <Badge
                tone={
                  doctor.overall === "ok"
                    ? "success"
                    : doctor.overall === "error"
                      ? "danger"
                      : "attention"
                }
              >
                {doctor.overall === "ok"
                  ? "全部正常"
                  : doctor.overall === "error"
                    ? "存在异常"
                    : "有待配置项"}
              </Badge>
            ) : null}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={doctorLoading}
            onClick={() => void runDoctor()}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${doctorLoading ? "animate-spin" : ""}`} />
            {doctorLoading ? "体检中…" : "重新体检"}
          </Button>
        </div>

        {doctor ? (
          <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-bg/40">
            {doctor.items.map((item) => (
              <div key={item.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        item.status === "ok"
                          ? "bg-success"
                          : item.status === "error"
                            ? "bg-danger"
                            : "bg-attention"
                      }`}
                    />
                    <span className="font-medium text-fg">{item.name}</span>
                  </div>
                  <div className="pl-4 text-muted-foreground">{item.detail}</div>
                  {item.suggestion ? (
                    <div className="pl-4 text-[11px] text-attention-strong">
                      建议：{item.suggestion}
                    </div>
                  ) : null}
                </div>
                <Badge
                  tone={
                    item.status === "ok"
                      ? "success"
                      : item.status === "error"
                        ? "danger"
                        : "attention"
                  }
                >
                  {item.status === "ok" ? "正常" : item.status === "error" ? "异常" : "待完善"}
                </Badge>
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {/* 自动调度热配置 */}
      {sched ? (
        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              <div className="font-medium text-fg">自动调度热配置</div>
              <Badge tone={sched.running ? "success" : "muted"}>
                {sched.running ? "运行中" : "已暂停"}
              </Badge>
            </div>
            <CheckField
              checked={sched.schedules.enabled}
              onCheckedChange={(enabled) =>
                setSched({
                  ...sched,
                  schedules: { ...sched.schedules, enabled },
                })
              }
              label="启用后台周期调度（保存即热重载）"
              labelClassName="text-xs text-muted-foreground"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-border/70 bg-bg/40 p-3">
              <div className="font-medium text-fg">热点雷达抓取频率</div>
              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="热点雷达调度方式"
                  className="rounded-md border border-border bg-bg px-2 py-1 text-xs"
                  value={radarMode}
                  onChange={(e) => setRadarMode(e.target.value as "interval" | "daily")}
                >
                  <option value="daily">每日定时（北京时间）</option>
                  <option value="interval">按间隔分钟</option>
                </select>
                {radarMode === "interval" ? (
                  <input
                    type="number"
                    aria-label="热点雷达抓取间隔（分钟）"
                    min={1}
                    max={1440}
                    className="w-24 rounded-md border border-border bg-bg px-2 py-1 text-xs"
                    value={radarMinutes}
                    onChange={(e) => setRadarMinutes(Number(e.target.value))}
                  />
                ) : (
                  <input
                    aria-label="热点雷达每日定时时间"
                    placeholder="09:00, 18:00"
                    className="min-w-[110px] flex-1 rounded-md border border-border bg-bg px-2 py-1 text-xs"
                    value={radarTimes}
                    onChange={(e) => setRadarTimes(e.target.value)}
                  />
                )}
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-border/70 bg-bg/40 p-3">
              <div className="font-medium text-fg">数据回采间隔（分钟）</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  aria-label="数据回采间隔（分钟）"
                  min={15}
                  max={1440}
                  className="w-24 shrink-0 rounded-md border border-border bg-bg px-2 py-1 text-xs"
                  value={collectMinutes}
                  onChange={(e) => setCollectMinutes(Number(e.target.value))}
                />
                <span className="text-muted-foreground">默认 360 分钟（头 72h 每 6 小时）</span>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-border/70 bg-bg/40 p-3 sm:col-span-2 xl:col-span-1 2xl:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-fg">每周自动周报推送</span>
                <CheckField
                  checked={sched.schedules.weeklyDigest.enabled}
                  onCheckedChange={(enabled) =>
                    setSched({
                      ...sched,
                      schedules: {
                        ...sched.schedules,
                        weeklyDigest: { ...sched.schedules.weeklyDigest, enabled },
                      },
                    })
                  }
                  label="开启周报推送"
                  labelClassName="text-xs text-muted-foreground"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="每周周报推送星期"
                  className="rounded-md border border-border bg-bg px-2 py-1 text-xs"
                  value={sched.schedules.weeklyDigest.weekday}
                  onChange={(e) =>
                    setSched({
                      ...sched,
                      schedules: {
                        ...sched.schedules,
                        weeklyDigest: {
                          ...sched.schedules.weeklyDigest,
                          weekday: Number(e.target.value),
                        },
                      },
                    })
                  }
                >
                  {WEEKDAYS.map((label, idx) => (
                    <option key={idx} value={idx}>
                      每{label}
                    </option>
                  ))}
                </select>
                <input
                  type="time"
                  aria-label="每周周报推送时间"
                  className="rounded-md border border-border bg-bg px-2 py-1 text-xs"
                  value={sched.schedules.weeklyDigest.time}
                  onChange={(e) =>
                    setSched({
                      ...sched,
                      schedules: {
                        ...sched.schedules,
                        weeklyDigest: { ...sched.schedules.weeklyDigest, time: e.target.value },
                      },
                    })
                  }
                />
                <span className="text-muted-foreground">配合上方企微/飞书 Webhook 自动发出</span>
              </div>
            </div>
          </div>

          {/* 最近执行（借鉴麦田「已处理到：2026/11/29」）：把 cron 翻译成「到底跑到哪天」 */}
          <div className="rounded-xl border border-border/70 bg-bg/40 p-3 text-xs">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-fg">最近执行</span>
              <span className="text-[11px] text-muted-foreground">
                「上次成功」只在成功时更新，失败会标出原因
              </span>
            </div>
            {jobsState?.jobs?.length ? (
              <div className="space-y-1.5">
                {jobsState.jobs.map((j) => (
                  <div key={j.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-fg/80">{JOB_TYPE_LABELS[j.type] ?? j.type}</span>
                    <span className="tabular-nums text-muted-foreground">
                      上次成功 {fmtJobTime(j.lastRunAt)} · 下次 {fmtJobTime(j.nextRunAt)}
                    </span>
                    {j.error ? (
                      <div className="w-full text-[11px] text-attention-strong">
                        上次失败：{j.error}
                        {j.attempts > 1 ? `（已重试 ${j.attempts} 次）` : ""}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="leading-relaxed text-muted-foreground">
                {jobsState?.running
                  ? "调度器运行中，但还没有执行记录——第一轮跑完后会显示在这里。"
                  : "调度器当前已暂停，所以没有执行记录。勾选上方「启用后台周期调度」并保存后开始计时。"}
              </p>
            )}
          </div>

          <div className="flex justify-end border-t border-border pt-3">
            <Button size="sm" disabled={saving} onClick={() => void saveSchedules()}>
              {saving ? "保存并重载中…" : "保存调度配置并热重载"}
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
