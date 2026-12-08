import { useNavigate } from "@tanstack/react-router";
import { MyWorksView } from "@/components/MyWorksView";

/**
 * L1.2 自媒体账号页：只承载「我的作品」与平台主页绑定。
 *
 * 账号定位 / 写作风格 / 视觉与 IP 形象属于 L1.3 工作空间设置，
 * 已迁到 /workspace/settings，不再挂在作品页内。
 */
export function AccountsPage() {
  const navigate = useNavigate();
  return (
    <MyWorksView onSwitchConfig={() => void navigate({ to: "/workspace/settings" })} />
  );
}
