import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * 热点广场数据源卡片的持久化排序（按账号隔离）。
 *
 * 设计说明：
 * 1. 排序粒度为「数据源卡片（sourceName）」，而不是卡片内部的热点条目。
 *    卡片内部条目严格按「最新批次 + 热榜排名升序」展示。
 * 2. 持久化存放在 localStorage（键名 `ws.radarSourceOrder.v1`），按账号 slug
 *    独立存储 `sourceName[]`，与主题、侧栏折叠等本地视图偏好保持一致。
 * 3. 新采集出现的数据源（不在已保存顺序内）会自动追加到末尾，保持相对顺序，
 *    不会打乱用户已排好的优先数据源。
 */
const STORAGE_KEY = "ws.radarSourceOrder.v1";

type SourceOrderMap = Record<string, string[]>;

function readStored(): SourceOrderMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: SourceOrderMap = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
            out[k] = v as string[];
          }
        }
        return out;
      }
    }
  } catch {
    /* 隐私模式或存储损坏时回退到默认顺序 */
  }
  return {};
}

/**
 * 按已保存的数据源顺序数组重排任意带 key 的数据源列表。
 * 未在保存顺序中的新数据源保持原相对顺序接在末尾。
 */
export function applySourceOrder<T>(
  list: T[],
  order: string[] | undefined,
  getKey: (item: T) => string,
): T[] {
  if (!order || order.length === 0) return list;
  const rank = new Map<string, number>();
  order.forEach((name, idx) => rank.set(name, idx));
  const inOrder: T[] = [];
  const notInOrder: T[] = [];
  for (const item of list) {
    if (rank.has(getKey(item))) inOrder.push(item);
    else notInOrder.push(item);
  }
  inOrder.sort((a, b) => (rank.get(getKey(a)) ?? 0) - (rank.get(getKey(b)) ?? 0));
  return [...inOrder, ...notInOrder];
}

export function useRadarSourceOrder(account: string) {
  const [orderMap, setOrderMap] = useState<SourceOrderMap>(readStored);

  const persist = useCallback((next: SourceOrderMap) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 存储受限时不影响当前会话 */
    }
  }, []);

  const sourceOrder = useMemo(() => orderMap[account], [orderMap, account]);
  const hasCustomOrder = Boolean(sourceOrder && sourceOrder.length > 0);

  const setSourceOrder = useCallback(
    (names: string[]) => {
      // 去重并保序，避免异常输入引入重复 key
      const seen = new Set<string>();
      const deduped = names.filter((n) => {
        if (seen.has(n)) return false;
        seen.add(n);
        return true;
      });
      setOrderMap((prev) => {
        const next = { ...prev, [account]: deduped };
        persist(next);
        return next;
      });
    },
    [account, persist],
  );

  const resetSourceOrder = useCallback(() => {
    setOrderMap((prev) => {
      if (!(account in prev)) return prev;
      const next = { ...prev };
      delete next[account];
      persist(next);
      return next;
    });
  }, [account, persist]);

  // 跨标签页同步
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setOrderMap(readStored());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return useMemo(
    () => ({ sourceOrder, hasCustomOrder, setSourceOrder, resetSourceOrder }),
    [sourceOrder, hasCustomOrder, setSourceOrder, resetSourceOrder],
  );
}
