/**
 * Hesi 核心能力清单 —— CLI Agent 提示词的单一事实源。
 *
 * 用途：agent-callbacks.js 的 buildHesiContextPrompt() 动态读取本清单，
 * 拼装「Hesi 运行环境 + 能力全景」提示词注入给 CLI Agent。
 * 同时作为「主聊天 AI（SELF_AWARE_PROMPT）」渲染「Hesi 内置功能」段的事实源，
 * 两处共用本文件，功能演进（新增 / 下线能力）只改本文件，无需改动 prompt 模板或注入点。
 *
 * 仅收录「已实现」的能力（对照 v0.6.4 核实），不含规划中功能（如 Scheduler）。
 */

const HESI_RUNTIME = {
  name: 'Hesi',
  desc: '浏览器内 AI 智能体中枢',
  loopback: true,
  offline: true,
};

/**
 * 运行时解析 Hesi 服务 URL —— 端口从 process.env.PORT 动态读取（兜底 4264），
 * 与 lib/ensure-agent-config.js / server.js 的端口解析口径一致。
 * 不在模块顶层快照，确保 PORT 变更后每次调用都取到最新值（规避 require 缓存）。
 * @returns {string} 例如 "http://127.0.0.1:4264"
 */
function resolveHesiUrl() {
  const port = parseInt(process.env.PORT, 10) || 4264;
  return `http://127.0.0.1:${port}`;
}

// 中枢 AI（Hesi 本体）已具备、CLI Agent 可借助（经由 <cliq:ask> 请求其替完成）的能力
const HESI_CORE_CAPABILITIES = [
  {
    id: 'chat',
    name: '多轮对话与推理',
    desc: '自然语言多轮对话、意图理解与推理。',
  },
  {
    id: 'plan',
    name: '全自动 Plan 执行器',
    desc: '将目标拆为步骤并真实执行（命令 / 文件操作），含审批闸、双轨执行（直接执行 / AI 管线）、失败反思与自动重规划、执行结果自动回流知识库。',
  },
  {
    id: 'roundtable',
    name: '圆桌多角色讨论',
    desc: '召集多个 AI 角色就议题展开多轮辩论并收敛结论。',
  },
  {
    id: 'rag',
    name: 'RAG 知识库',
    desc: '对话与执行沉淀可被检索召回，作为上下文复用。',
  },
  {
    id: 'browser',
    name: '浏览器自动化',
    desc: '基于 Hesi 托管的浏览器实例进行导航、点击、截图、读取页面。',
  },
  {
    id: 'terminal',
    name: '终端与会话托管',
    desc: 'CLI Agent 的命令即运行在 Hesi 托管的持久终端会话中。',
  },
];

// 一方功能（Hesi 自身提供的、可供 AI 直接调用的能力）。
// 同时服务于「主聊天 AI（SELF_AWARE_PROMPT 渲染精简引用做自动发现）」
// 与「CLI Agent（buildHesiContextPrompt 渲染为可借助能力）」，单一事实源避免漂移。
// invoke 字段描述主聊天 AI 如何直接调用；CLI Agent 不直接调用，改用 <cliq:ask> 求助中枢。
const HESI_FIRST_PARTY = [
  {
    id: 'bitable',
    name: '多维表格 (Bitable)',
    desc: '结构化数据表：建表、增删改查记录、表内全文检索（BM25）。适合需求清单、看板、配置表、数据集。',
    invoke:
      '通过内置 exec_terminal 工具对本机 Hesi 服务发请求（地址用 get_self_info 获取，默认 http://127.0.0.1:4264）：\n' +
      '  · 列/建表：GET/POST /api/tables\n' +
      '  · 读写记录：GET/POST/PUT/DELETE /api/tables/:id/records\n' +
      '  · 表内搜索：GET /api/tables/:id/search?q=<关键词>',
  },
  {
    id: 'workspace',
    name: '内容工作区 (Content Workspace)',
    desc: '长期内容资产：文档与知识图谱节点，支持检索、关联、导出。',
    invoke:
      'REST：\n' +
      '  · 入口信息：GET /api/workspace\n' +
      '  · 内容节点（文档/知识图谱）：GET /api/workspace-nodes、GET /api/workspace-nodes/search?q=、GET/POST/PUT /api/workspace-nodes/:id、GET/PUT /api/workspace-nodes/:id/content\n' +
      '  （/api/workspaces 是团队工作区，属另一套，勿混淆）',
  },
  {
    id: 'agnes',
    name: 'Agnes 创作台 (图像/视频生成)',
    desc: 'Agnes AI 驱动的图像与视频生成，已有专用工具，应优先用于任何图像/视频创作需求。',
    invoke: '直接调用内置工具（无需走 REST）：generate_image / generate_video。未配置 AGNES_API_KEY 时如实告知用户，勿伪造结果。',
  },
  {
    id: 'mesh',
    name: 'Mesh 加密通讯',
    desc: 'P2P 端到端加密通讯/协同网络，用于多设备安全互联与消息同步。',
    invoke:
      '当前无独立 REST 入口，由 Hesi 内部 Mesh 协议栈处理；AI 暂不能直接调用，可在对话中提示用户「在 Mesh 中发起/同步」。后续版本将提供专用接口。',
  },
];

module.exports = { HESI_RUNTIME, HESI_CORE_CAPABILITIES, HESI_FIRST_PARTY, resolveHesiUrl };
