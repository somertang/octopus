import { AlertTriangle } from "lucide-react";
import { getPlatformSpec, type Platform } from "@ws/shared";
import { Button } from "@/components/ui";
import { useWorkspace } from "@/state/workspace";

/**
 * 跨平台直达路由降级提示：
 * 当用户在公众号工作区直接访问小红书专属页面（或反之）时，
 * 提示当前工作区平台不匹配，并提供一键切换到对应平台工作区的按钮。
 */
export function PlatformMismatchBanner({
  expectedPlatform,
  featureName,
}: {
  expectedPlatform: Platform;
  featureName: string;
}) {
  const { accounts, currentAccount, currentPlatform, switchAccount } = useWorkspace();
  if (currentPlatform === expectedPlatform) return null;

  const expectedLabel = getPlatformSpec(expectedPlatform).label;
  const target = accounts.find((a) => a.platform === expectedPlatform);

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-attention/40 bg-attention-subtle px-4 py-2.5 text-xs text-attention-strong">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span>
          当前工作区为「<b>{currentAccount.name}</b>（{currentAccount.platformLabel}）」，
          「{featureName}」主要服务于{expectedLabel}工作区。
        </span>
      </div>
      {target ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => switchAccount(target.slug)}
        >
          切换到 {target.name} →
        </Button>
      ) : null}
    </div>
  );
}
