/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// LLM Provider 注册表（M0）
//
// 单一事实源：接入新 provider = 这里加一行 + env key，主链路零改动。
// 协议约定：
//   - apiType 'openai-compat' → OpenAI Chat Completions 兼容端点（事实标准，
//     DeepSeek/千问/GLM/Kimi/Ollama/LM Studio/vLLM 全部走这个）
//   - apiType 'anthropic'     → Anthropic Messages API（唯一非兼容大厂）
// baseURL 均可被 env 覆盖（HESI_LLM_<ID>_BASE_URL），杜绝硬编码红线。
// 旧环境变量自动映射见 provider-config.js（R5 零配置迁移）。
// ============================================================
'use strict';

/**
 * @typedef {Object} ProviderDef
 * @property {string} id
 * @property {string} name
 * @property {'cloud'|'local'} kind
 * @property {'openai-compat'|'anthropic'} apiType
 * @property {string} defaultBaseUrl
 * @property {string[]} envKeys — 读 key 的 env 变量名（本地无 key 为空数组）
 * @property {string[]} [models] — 云端 provider 静态模型列表
 * @property {string} [apiKeyEnv] — 显式 key env（openai 用 OPENAI_API_KEY 等）
 * @property {string} [docUrl] — 「获取 API Key / 官网文档」跳转地址（模型广场卡片显示）
 * @property {string} [keyHint] — key 获取的额外提醒（如权限勾选项、免费额度），卡片内小字展示
 */

/** @type {ProviderDef[]} */
const REGISTRY = [
  {
    id: 'openai', name: 'OpenAI', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3', 'o4-mini'],
    docUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic', name: 'Anthropic', kind: 'cloud', apiType: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'],
    docUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'deepseek', name: 'DeepSeek', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    docUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'qwen', name: '通义千问', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKeyEnv: 'QWEN_API_KEY',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long'],
    docUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
  },
  {
    // 与 qwen 同网关但定位不同：qwen = 通义千问模型直连；bailian = 百炼平台入口
    // （同一端点还挂着 DeepSeek 等第三方模型、以及用户自建/微调模型），key 各配各的互不干扰。
    // 国际站：HESI_LLM_BAILIAN_BASE_URL=https://dashscope-intl.aliyuncs.com/compatible-mode/v1
    id: 'bailian', name: '阿里云百炼', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKeyEnv: 'DASHSCOPE_API_KEY',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long', 'deepseek-v3', 'deepseek-r1', 'qwq-plus'],
    docUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    keyHint: '用百炼「API-KEY」页的模型服务 Key（sk- 开头）；勿填 AccessKey(LTAI 开头)。国际站/maas 用 HESI_LLM_BAILIAN_BASE_URL 覆盖端点，或「➕ 自定义 Provider」填地址',
  },
  {
    id: 'glm', name: '智谱GLM', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKeyEnv: 'GLM_API_KEY',
    models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
    docUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'kimi', name: 'Kimi', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1', apiKeyEnv: 'KIMI_API_KEY',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    docUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    // 免费额度：`:free` 后缀模型免费（20 req/min，200 req/day；余额 ≥$10 时 1000/day），无卡注册
    id: 'openrouter', name: 'OpenRouter(聚合·含免费)', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY',
    models: ['openai/gpt-oss-120b:free', 'meta-llama/llama-3.3-70b-instruct:free', 'deepseek/deepseek-chat-v3-0324:free', 'moonshotai/kimi-k2.5:free'],
    docUrl: 'https://openrouter.ai/keys',
    keyHint: ':free 后缀模型免费（20 次/分、200 次/天），无卡注册',
  },
  {
    // 免费额度：多个免费模型（deepseek-v4-flash-free / mimo-v2.5-free / qwen3.6-plus-free / nemotron-3-ultra-free 等）
    id: 'opencode-zen', name: 'OpenCode Zen(含免费)', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://opencode.ai/zen/v1', apiKeyEnv: 'OPENCODE_API_KEY',
    models: ['deepseek-v4-flash-free', 'mimo-v2.5-free', 'qwen3.6-plus-free', 'nemotron-3-ultra-free', 'big-pickle'],
    docUrl: 'https://opencode.ai/auth',
    keyHint: '带 -free 后缀的模型免费',
  },
  {
    // 免费额度：注册送 1000 credits（可扩 5000，永不过期），40 req/min，无卡
    id: 'nvidia-nim', name: 'NVIDIA NIM(免费credits)', kind: 'cloud', apiType: 'openai-compat',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1', apiKeyEnv: 'NVIDIA_API_KEY',
    models: ['moonshotai/kimi-k2.5', 'deepseek-ai/deepseek-v3.2', 'minimaxai/minimax-m2.7', 'z-ai/glm-5.2', 'nvidia/nemotron-3-ultra-550b-a55b'],
    docUrl: 'https://build.nvidia.com/',
    keyHint: '注册送 1000 credits，永不过期',
  },
  // ⚠️ GitHub Models 已于 2026-07-30 由 GitHub 官方全面退役（playground / 模型目录 /
  // inference API / BYOK 全部下线），实测端点返回 410 github_models_retirement_brownout。
  // 故不予接入；官方建议迁移 Microsoft(Azure) AI Foundry。本项目已有的
  // OpenRouter / OpenCode Zen / NVIDIA NIM 均含免费额度，可作平替。
  {
    id: 'ollama', name: 'Ollama(本地)', kind: 'local', apiType: 'openai-compat',
    defaultBaseUrl: 'http://localhost:11434/v1', models: [],
    docUrl: 'https://ollama.com/download',
  },
  {
    id: 'lmstudio', name: 'LM Studio(本地)', kind: 'local', apiType: 'openai-compat',
    // 维护者要求：base URL 不含 /v1（服务根地址）；buildApiUrl 会自动补 /v1
    defaultBaseUrl: 'http://localhost:1234', models: [],
    docUrl: 'https://lmstudio.ai/',
  },
  {
    id: 'vllm', name: 'vLLM(本地)', kind: 'local', apiType: 'openai-compat',
    defaultBaseUrl: 'http://localhost:8000/v1', models: [],
    docUrl: 'https://docs.vllm.ai/en/latest/getting_started/quickstart.html',
  },
];

/**
 * 取全部注册表（副本，防外部改坏）。
 * @returns {ProviderDef[]}
 */
function getRegistry() {
  return REGISTRY.map((p) => ({ ...p }));
}

/**
 * 按 id 取 provider 定义。
 * @param {string} id
 * @returns {ProviderDef|undefined}
 */
function getProvider(id) {
  return REGISTRY.find((p) => p.id === id);
}

// bug 修复（2026-08-04）：不再导出可变 REGISTRY 本体——外部统一走 getRegistry()
// （返回副本）/ getProvider()，防止运行时被外部修改注册表
module.exports = { getRegistry, getProvider };
