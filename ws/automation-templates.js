/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Automation Template Registry — 自动化任务模板（内置 12 只读 + 用户自定义落盘）。
//
// 存储取舍（方案 §2.3.1 推荐 B）：
//   - 内置 12 个 = 代码常量（builtin:true, owner:null），随版本升级可更新，不做 data/ 播种；
//   - 用户自定义模板落盘 data/automation-templates/{id}.json（owner 隔离）；
//   - 读取时合并：内置全部 + 当前用户的自定义。
//
// 内置模板恒 status=PAUSED（防误触发）；从模板建任务默认继承 PAUSED。
// 内置模板只读：任何删除/修改返回 403（由路由映射）。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const storage = require('../lib/memory/storage');
const { dataPath } = require('../lib/config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const DATA_DIR = dataPath('automation-templates');

const CATEGORY_LABELS = {
  info: '资讯',
  study: '学习',
  work: '工作',
  life: '生活',
  health: '健康',
  fun: '趣味',
  other: '其他',
};

// ── 内置 12 个模板（name/prompt/scheduleType/rrule|scheduledAt 照抄数据源；status 恒 PAUSED）──
const BUILTIN_TEMPLATES = [
  {
    id: 'tpl:builtin:每日AI新闻推送',
    name: '每日 AI 新闻推送',
    description: '每日 08:00 推送 AI 领域 3-5 条高价值资讯（含标题/摘要/来源/解读）',
    category: 'info',
    prompt: '关注当天 AI 领域的重要动态，侧重 AI coding 与具身智能进展。筛选 3-5 条高价值资讯，给出标题、摘要、来源链接（如有）以及一条简短解读。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:每日5个英语单词',
    name: '每日5个英语单词',
    description: '每天 08:30 推荐 5 个高频实用英语单词（词义/音标/例句/记忆提示）',
    category: 'study',
    prompt: '每天推荐 5 个高频实用英语单词。每个单词包含：词义、音标、1 个例句、记忆提示。按易于记忆的格式输出。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=30;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:每日儿童睡前故事',
    name: '每日儿童睡前故事',
    description: '每天 20:30 生成一段 3-5 分钟温和睡前故事（情节完整/角色可爱/结尾寓意）',
    category: 'fun',
    prompt: '生成一段 3-5 分钟可读的温和睡前故事，情节完整，角色可爱，结尾附带一句简短寓意。语气舒缓，适合儿童睡前聆听。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=20;BYMINUTE=30;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:每周工作周报',
    name: '每周工作周报',
    description: '每周五 17:00 汇总仓库 PR 与 Issue 进展，输出关键变更/待办/下周计划',
    category: 'work',
    prompt: '每周五汇总当前工作空间相关的仓库 PR 与 Issue 进展，输出关键变更、已解决问题、待关注事项以及下周计划。请优先检查当前项目目录的 git 状态。',
    scheduleType: 'recurring',
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:经典电影推荐',
    name: '经典电影推荐',
    description: '每周六 20:00 推荐一部高分经典电影（剧情/亮点/理由/观看场景）',
    category: 'fun',
    prompt: '推荐一部高分经典电影。简要介绍剧情梗概、亮点、推荐理由，并给出适合观看的场景与一句话点评。',
    scheduleType: 'recurring',
    rrule: 'FREQ=WEEKLY;BYDAY=SA;BYHOUR=20;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:历史上的今天',
    name: '历史上的今天',
    description: '每天 08:15 介绍一件今日发生过的有趣历史事件（200-300 字）',
    category: 'info',
    prompt: '从科技、电影、音乐等领域挑选一件「今天发生过」的有趣历史事件，用 200-300 字介绍背景、经过与影响，语气轻松有趣。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=15;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:每日一个为什么',
    name: '每日一个为什么',
    description: '每天 09:00 抛出一个有趣问题并通俗解答（200 字内+生活化类比）',
    category: 'study',
    prompt: '每天抛出一个有趣的问题，先提问再解答。语气轻松、通俗易懂，答案控制在 200 字以内，可附带一个生活化类比。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:父母联系提醒',
    name: '父母联系提醒',
    description: '每周日 10:00 提醒联系家人，生成一句温暖的问候语建议',
    category: 'life',
    prompt: '每周日 10:00 提醒你给家人打电话或发消息，简单问候近况。生成一句温暖的问候语建议。',
    scheduleType: 'recurring',
    rrule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=10;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:体检预约提醒',
    name: '体检预约提醒',
    description: '单次提醒：确认体检时间、准备证件并注意空腹事项（请按自身时间改 scheduledAt）',
    category: 'health',
    prompt: '提醒你确认体检时间、准备证件，并注意空腹与相关注意事项。请根据自身预约时间修改 scheduledAt。',
    scheduleType: 'once',
    rrule: '',
    scheduledAt: '2026-04-08T07:00:00',
  },
  {
    id: 'tpl:builtin:面试准备提醒',
    name: '面试准备提醒',
    description: '工作日每 2 小时（9-17 点）提醒复习大模型面试内容并生成 3 个模拟题',
    category: 'work',
    prompt: '工作日每 2 小时提醒你复习大模型面试内容，并生成 3 个模拟问题及参考答案要点。',
    scheduleType: 'recurring',
    rrule: 'FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9,11,13,15,17;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:会议前准备',
    name: '会议前准备',
    description: '每天 09:00 输出一份会前准备清单（议题/目标/待确认/关键结论）',
    category: 'work',
    prompt: '在会议开始前提醒你整理议题、目标、待确认问题和关键结论。请检查今日日程/会议列表，并输出一份简洁的会前准备清单。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
  {
    id: 'tpl:builtin:可爱萌宠手机壁纸',
    name: '可爱萌宠手机壁纸',
    description: '每天 08:00 随机 7 种风格生成一张 9:16 竖版高清萌宠手机壁纸',
    category: 'fun',
    prompt: '随机从 7 种不同风格中挑选一种，为我生成一张 9:16 竖版高清萌宠手机壁纸。输出图片并说明所选风格。',
    scheduleType: 'recurring',
    rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0;BYSECOND=0',
    scheduledAt: '',
  },
].map((t) => ({
  ...t,
  status: 'PAUSED', // 模板恒默认 PAUSED 防误触发
  builtin: true,
  owner: null,
  createdAt: 0,
  updatedAt: 0,
}));

function makeId(owner) {
  const uid = (owner && owner.id) || 'local';
  return `tpl:${uid}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeOwner(owner) {
  if (!owner || typeof owner !== 'object') return { id: 'local', username: 'local', role: 'admin' };
  return {
    id: String(owner.id || 'local'),
    username: String(owner.username || owner.id || 'local'),
    role: String(owner.role || 'user'),
  };
}

class AutomationTemplateRegistry {
  constructor() {
    this._cache = null;
    this._cacheLoadedAt = 0;
  }

  _ensureLoaded() {
    const now = Date.now();
    if (this._cache && now - this._cacheLoadedAt < 1000) return this._cache;
    this._cache = new Map();
    if (fs.existsSync(DATA_DIR)) {
      for (const f of storage.listJSON(DATA_DIR)) {
        const t = storage.readJSON(f, null);
        if (t && t.id && t.name) this._cache.set(t.id, t);
      }
    }
    this._cacheLoadedAt = now;
    return this._cache;
  }

  invalidate() {
    this._cache = null;
  }

  _file(id) {
    return path.join(DATA_DIR, `${id}.json`);
  }

  _read(id) {
    const builtin = BUILTIN_TEMPLATES.find((t) => t.id === id);
    if (builtin) return builtin;
    if (this._cache && this._cache.has(id)) return this._cache.get(id);
    const t = storage.readJSON(this._file(id), null);
    return t && t.id ? t : null;
  }

  /**
   * 模板列表：内置全部 + 当前用户自定义。
   * @param {object} user
   * @returns {object[]}
   */
  list(user) {
    const custom = Array.from(this._ensureLoaded().values())
      .filter((t) => t.owner && t.owner.id === (user && user.id));
    return BUILTIN_TEMPLATES.concat(custom);
  }

  /**
   * 获取单个模板。
   * @param {string} id
   * @returns {object|null}
   */
  get(id) {
    if (!id) return null;
    return this._read(id);
  }

  /**
   * 保存用户自定义模板（status 恒 PAUSED；builtin:false；owner 快照）。
   * @param {object} dto
   * @param {object} owner
   * @returns {object}
   */
  create(dto, owner) {
    if (!dto || !dto.name || !String(dto.name).trim()) throw new Error('name 不能为空');
    if (!dto.prompt || !String(dto.prompt).trim()) throw new Error('prompt 不能为空');
    const scheduleType = String(dto.scheduleType || '').trim();
    if (scheduleType !== 'recurring' && scheduleType !== 'once') throw new Error('scheduleType 必须是 recurring 或 once');
    if (scheduleType === 'recurring' && !dto.rrule) throw new Error('recurring 模板必须提供 rrule');
    if (scheduleType === 'once' && !dto.scheduledAt) throw new Error('once 模板必须提供 scheduledAt');
    // 复用 automations 的 rrule 校验（fail-fast）
    const { validateSchedule } = require('./automations');
    const errors = validateSchedule({ ...dto, status: 'PAUSED' });
    if (errors.length) throw new Error(errors.join('；'));
    const now = Date.now();
    const t = {
      id: makeId(owner),
      name: String(dto.name).trim(),
      description: dto.description ? String(dto.description).trim() : '',
      category: dto.category && CATEGORY_LABELS[dto.category] ? String(dto.category) : 'other',
      prompt: String(dto.prompt),
      scheduleType,
      rrule: dto.rrule ? String(dto.rrule).trim() : '',
      scheduledAt: dto.scheduledAt ? String(dto.scheduledAt).trim() : '',
      status: 'PAUSED',
      builtin: false,
      owner: normalizeOwner(owner),
      createdAt: now,
      updatedAt: now,
    };
    storage.ensureDir(DATA_DIR);
    storage.writeJSON(this._file(t.id), t);
    if (this._cache) this._cache.set(t.id, t);
    return t;
  }

  /**
   * 删除模板。内置模板 → 抛错（路由映射 403）。
   * @param {string} id
   * @param {object} user
   * @returns {boolean}
   */
  remove(id, user) {
    const t = this._read(id);
    if (!t) return false;
    if (t.builtin) {
      const err = new Error('内置模板为只读，不可删除');
      err.code = 'BUILTIN_READONLY';
      throw err;
    }
    if (!t.owner || t.owner.id !== (user && user.id)) return false;
    storage.removeFile(this._file(id));
    if (this._cache) this._cache.delete(id);
    return true;
  }
}

module.exports = new AutomationTemplateRegistry();
module.exports.BUILTIN_TEMPLATES = BUILTIN_TEMPLATES;
module.exports.CATEGORY_LABELS = CATEGORY_LABELS;
