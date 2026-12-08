import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { router } from "./router";
import { WorkspaceProvider } from "./state/workspace";
import { ConfirmProvider } from "./lib/useConfirm";
import "./index.css";

const qc = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <WorkspaceProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
          {/* toast 上移到 FAB（bottom-20 + 高约 42px）之上，避免与右下角小助手按钮重叠 */}
          <Toaster position="bottom-right" richColors offset={{ bottom: 140 }} />
        </ConfirmProvider>
      </WorkspaceProvider>
    </QueryClientProvider>
  </StrictMode>,
);
