export interface GatewayPreset {
  id: string;
  name: string;
  label: string;
  baseUrl: string;
  protocol: "openai" | "anthropic";
  requestProtocol: "chat_completions" | "responses";
  note: string;
  hint?: string;
  requiresKey: boolean;
}

export const GATEWAY_PRESETS: GatewayPreset[] = [
  {
    id: "magpie",
    name: "magpie",
    label: "Magpie (推荐)",
    baseUrl: "http://127.0.0.1:3425/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "本地聚合网关",
    hint: "NewMax 内置本地模型网关服务",
    requiresKey: false,
  },
  {
    id: "ollama",
    name: "ollama",
    label: "Ollama (本地)",
    baseUrl: "http://localhost:11434/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "本地离线模型",
    hint: "本地运行的开源大模型，通常无需填密钥",
    requiresKey: false,
  },
  {
    id: "deepseek",
    name: "deepseek-api",
    label: "DeepSeek 官方",
    baseUrl: "https://api.deepseek.com/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "DeepSeek 开放平台直连",
    hint: "需配置 sk- 开头的 DeepSeek API Key",
    requiresKey: true,
  },
  {
    id: "siliconflow",
    name: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "硅基流动国内云聚合",
    hint: "国内高可用多模型托管平台",
    requiresKey: true,
  },
  {
    id: "oneapi",
    name: "oneapi",
    label: "OneAPI / NewAPI",
    baseUrl: "https://your-oneapi-domain.com/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "中转转发聚合端点",
    hint: "第三方或自建的 OneAPI / NewAPI 渠道",
    requiresKey: true,
  },
  {
    id: "openai",
    name: "openai-official",
    label: "OpenAI 官方",
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    requestProtocol: "chat_completions",
    note: "OpenAI 官方直连 API",
    hint: "需自备国际网络环境与官方 API Key",
    requiresKey: true,
  },
];
