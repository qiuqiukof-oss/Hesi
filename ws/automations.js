/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Automation Registry — 用户定时任务 CRUD + 调度字段管理。
//
// 存储（方案 §2.2）：
//   data/automations/{id}.json           每任务一文件（单文件原子写）
//   data/automation-runs/{id}/{runId}.json + {runId}-result.json  运行历史
//
// rrule 子集（零依赖，方案 §5.1）：
//   FREQ=DAILY|WEEKLY|MONTHLY|MINUTELY|HOURLY
//   INTERVAL=n；BYDAY=MO,TU..；BYMONTHDAY=n；BYHOUR/BYMINUTE 多值=集合过滤；
//   BYSECOND 仅接受 0（其他值忽略，调度粒度到分钟）。解析失败 → 抛错（路由转 400 fail-fast）。
//
// 安全边界：执行身份 = owner.role（user 档），owner 过滤是路由内强制逻辑；
// 本模块只做数据与调度计算，不触碰文件系统之外的任何执行面。
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const storage = require('../lib/memory/storage');
const { dataPath } = require('../lib/config');

// G5 收敛：经 lib/config dataPath() 取路径（HESI_DATA_DIR 生效），不再手拼。
const DATA_DIR = dataPath('automations');
const RUNS_DIR = dataPath('automation-runs');

// ── rrule 常量 ──
const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'MINUTELY', 'HOURLY'];
const DAY_MAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

const STATUS_ACTIVE = 'ACTIVE';
const STATUS_PAUSED = 'PAUSED';
const STATUS_DONE = 'DONE';
const STATUS_FAILED = 'FAILED';
const STATUS_RUNNING = 'RUNNING';
const VALID_STATUSES = [STATUS_ACTIVE, STATUS_PAUSED, STATUS_DONE, STATUS_FAILED, STATUS_RUNNING];

const HISTORY_MAX = parseInt(process.env.HESI_AUTOMATION_HISTORY_MAX, 10) || 50;

// ──────────────────────────────────────────────
// rrule 解析
// ──────────────────────────────────────────────

/**
 * 解析 rrule 为结构化规则。非法输入抛错（fail-fast）。
 * @param {string} rrule
 * @returns {{freq:string, interval:number, byDay:Set<number>|null, byMonthDay:Set<number>|null, byHour:Set<number>|null, byMinute:Set<number>|null}}
 */
function parseRrule(rrule) {
  if (typeof rrule !== 'string' || !rrule.trim()) throw new Error('rrule 不能为空');
  const parts = rrule.split(';').map((s) => s.trim()).filter(Boolean);
  const rule = { freq: null, interval: 1, byDay: null, byMonthDay: null, byHour: null, byMinute: null };
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) throw new Error(`非法 rrule 片段: ${part}`);
    const key = part.slice(0, eq).trim().toUpperCase();
    const raw = part.slice(eq + 1).trim();
    const nums = () => raw.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n));
    if (key === 'FREQ') {
      const f = raw.toUpperCase();
      if (!FREQS.includes(f)) throw new Error(`不支持的 FREQ: ${raw}`);
      rule.freq = f;
    } else if (key === 'INTERVAL') {
      const n = parseInt(raw, 10);
      if (!Number.isFinite(n) || n < 1) throw new Error(`非法 INTERVAL: ${raw}`);
      rule.interval = n;
    } else if (key === 'BYDAY') {
      const days = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (days.length === 0) throw new Error('BYDAY 为空');
      const set = new Set();
      for (const d of days) {
        if (!(d in DAY_MAP)) throw new Error(`非法 BYDAY: ${d}`);
        set.add(DAY_MAP[d]);
      }
      rule.byDay = set;
    } else if (key === 'BYMONTHDAY') {
      const arr = nums();
      if (arr.length === 0) throw new Error('BYMONTHDAY 为空');
      for (const n of arr) if (n < 1 || n > 31) throw new Error(`非法 BYMONTHDAY: ${n}`);
      rule.byMonthDay = new Set(arr);
    } else if (key === 'BYHOUR') {
      const arr = nums();
      if (arr.length === 0) throw new Error('BYHOUR 为空');
      for (const h of arr) if (h < 0 || h > 23) throw new Error(`非法 BYHOUR: ${h}`);
      rule.byHour = new Set(arr);
    } else if (key === 'BYMINUTE') {
      const arr = nums();
      if (arr.length === 0) throw new Error('BYMINUTE 为空');
      for (const m of arr) if (m < 0 || m > 59) throw new Error(`非法 BYMINUTE: ${m}`);
      rule.byMinute = new Set(arr);
    } else if (key === 'BYSECOND') {
      // 仅接受 0，其他值忽略（调度粒度到分钟）
      const s = parseInt(raw, 10);
      if (Number.isFinite(s) && s !== 0) throw new Error(`BYSECOND 仅支持 0，收到: ${raw}`);
    } else {
      throw new Error(`不支持的 rrule 字段: ${key}`);
    }
  }
  if (!rule.freq) throw new Error('缺少 FREQ');
  return rule;
}

/** 候选时间是否命中规则（byDay/byMonthDay/byHour/byMinute 均为集合过滤）。 */
function matchesRule(rule, d) {
  if (rule.byMonthDay && !rule.byMonthDay.has(d.getDate())) return false;
  if (rule.byDay && !rule.byDay.has(d.getDay())) return false;
  if (rule.byHour && !rule.byHour.has(d.getHours())) return false;
  if (rule.byMinute && !rule.byMinute.has(d.getMinutes())) return false;
  return true;
}

/** MINUTELY 专用判定：分钟相位（epoch 起每 INTERVAL 分钟一个相位）+ 可选 BYHOUR/BYMINUTE 过滤。 */
function matchesMinutely(rule, d) {
  if (rule.byHour && !rule.byHour.has(d.getHours())) return false;
  if (rule.byMinute && !rule.byMinute.has(d.getMinutes())) return false;
  if (Math.floor(d.getTime() / 60000) % rule.interval !== 0) return false;
  return true;
}

/** 生成小时的候选集合（HOURLY 无 BYHOUR 时按 INTERVAL 步进；BYHOUR 存在时作为集合过滤）。 */
function candidateHours(rule) {
  if (rule.byHour && rule.byHour.size) {
    return Array.from(rule.byHour).sort((a, b) => a - b);
  }
  if (rule.freq === 'HOURLY') {
    const out = [];
    for (let h = 0; h < 24; h += rule.interval) out.push(h);
    return out;
  }
  return [0]; // DAILY/WEEKLY/MONTHLY 默认 0 点
}

/** 生成分钟的候选集合（BYMINUTE 存在时作为集合过滤，默认 0 分）。 */
function candidateMinutes(rule) {
  if (rule.byMinute && rule.byMinute.size) {
    return Array.from(rule.byMinute).sort((a, b) => a - b);
  }
  return [0];
}

const MAX_SEARCH_ITERATIONS = 50000;
const MAX_DAY_ITERATIONS = 4000; // 逐日推进上限（~11 年）

/**
 * 计算 recurring 任务的下一次触发时间（严格晚于 fromMs，本地时区语义）。
 * @param {string} rrule
 * @param {number} fromMs
 * @returns {number}
 */
function computeNextRunAt(rrule, fromMs) {
  const rule = parseRrule(rrule);
  const from = new Date(fromMs || Date.now());
  from.setSeconds(0, 0);
  from.setMilliseconds(0);

  if (rule.freq === 'MINUTELY') {
    from.setMinutes(from.getMinutes() + 1);
    for (let i = 0; i < MAX_SEARCH_ITERATIONS; i += 1) {
      if (matchesMinutely(rule, from)) return from.getTime();
      from.setMinutes(from.getMinutes() + 1);
    }
    throw new Error('无法计算下一次运行时间（规则可能导致无限循环）');
  }

  // DAILY / WEEKLY / MONTHLY / HOURLY：逐日推进，每天枚举 (小时,分钟) 候选对
  const hours = candidateHours(rule);
  const minutes = candidateMinutes(rule);
  const fromMs0 = from.getTime();
  // 从 from 当天零点开始逐日
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0, 0);
  for (let i = 0; i < MAX_DAY_ITERATIONS; i += 1) {
    for (const h of hours) {
      for (const m of minutes) {
        const cand = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
        const ts = cand.getTime();
        if (ts <= fromMs0) continue; // 必须严格晚于 from
        if (matchesRule(rule, cand)) return ts;
      }
    }
    day.setDate(day.getDate() + 1);
  }
  throw new Error('无法计算下一次运行时间（规则可能导致无限循环）');
}

// ──────────────────────────────────────────────
// 调度校验
// ──────────────────────────────────────────────

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 校验定时任务字段；返回错误数组（空 = 合法）。
 * @param {object} dto
 * @returns {string[]}
 */
function validateSchedule(dto) {
  const errors = [];
  if (!dto) return ['请求体为空'];
  const scheduleType = String(dto.scheduleType || '').trim();
  if (scheduleType !== 'recurring' && scheduleType !== 'once') {
    errors.push('scheduleType 必须是 recurring 或 once');
    return errors;
  }
  if (scheduleType === 'recurring') {
    if (!dto.rrule || !String(dto.rrule).trim()) errors.push('recurring 任务必须提供 rrule');
    else {
      try { parseRrule(String(dto.rrule)); } catch (e) { errors.push(`rrule 非法: ${e.message}`); }
    }
    if (dto.scheduledAt) errors.push('recurring 任务不应携带 scheduledAt');
  } else {
    const sa = String(dto.scheduledAt || '').trim();
    if (!sa) errors.push('once 任务必须提供 scheduledAt');
    else if (Number.isNaN(Date.parse(sa))) errors.push(`scheduledAt 非法: ${sa}`);
    if (dto.rrule) errors.push('once 任务不应携带 rrule');
  }
  if (dto.status && !VALID_STATUSES.includes(String(dto.status).toUpperCase())) {
    errors.push(`status 非法: ${dto.status}`);
  }
  if (dto.validFrom && !ISO_DATE_RE.test(String(dto.validFrom))) errors.push(`validFrom 需为 YYYY-MM-DD: ${dto.validFrom}`);
  if (dto.validUntil && !ISO_DATE_RE.test(String(dto.validUntil))) errors.push(`validUntil 需为 YYYY-MM-DD: ${dto.validUntil}`);
  if (dto.validFrom && dto.validUntil && String(dto.validFrom) > String(dto.validUntil)) {
    errors.push('validFrom 不能晚于 validUntil');
  }
  if (dto.connectorIds != null && !Array.isArray(dto.connectorIds)) errors.push('connectorIds 必须是数组');
  return errors;
}

/**
 * 校验任务基础字段（name/prompt）。
 * @param {object} dto
 * @returns {string[]}
 */
function validateBasics(dto) {
  const errors = [];
  if (!dto.name || !String(dto.name).trim()) errors.push('name 不能为空');
  else if (String(dto.name).trim().length > 200) errors.push('name 过长（≤200）');
  if (!dto.prompt || !String(dto.prompt).trim()) errors.push('prompt 不能为空');
  return errors;
}

// ──────────────────────────────────────────────
// 工具
// ──────────────────────────────────────────────

function makeId() {
  return `atm-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeOwner(owner) {
  if (!owner || typeof owner !== 'object') return { id: 'local', username: 'local', role: 'admin' };
  return {
    id: String(owner.id || 'local'),
    username: String(owner.username || owner.id || 'local'),
    role: String(owner.role || 'user'),
  };
}

function sanitizeCwds(raw) {
  if (!raw) return '';
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean).join(',');
}

function isOwner(owner, automation) {
  return !!(automation.owner && automation.owner.id && automation.owner.id === owner.id);
}

function isManagerRole(role) {
  return role === 'admin' || role === 'leader';
}

// ──────────────────────────────────────────────
// Registry
// ──────────────────────────────────────────────

class AutomationRegistry {
  constructor() {
    this._cache = null; // { id: automation }
    this._cacheLoadedAt = 0;
  }

  _ensureLoaded() {
    const now = Date.now();
    if (this._cache && now - this._cacheLoadedAt < 1000) return this._cache;
    this._cache = new Map();
    if (fs.existsSync(DATA_DIR)) {
      for (const f of storage.listJSON(DATA_DIR)) {
        const a = storage.readJSON(f, null);
        if (a && a.id && a.name) this._cache.set(a.id, a);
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
    if (this._cache && this._cache.has(id)) return this._cache.get(id);
    const a = storage.readJSON(this._file(id), null);
    return a && a.id ? a : null;
  }

  _write(a) {
    storage.ensureDir(DATA_DIR);
    storage.writeJSON(this._file(a.id), a);
    if (this._cache) this._cache.set(a.id, a);
  }

  _remove(id) {
    storage.removeFile(this._file(id));
    if (this._cache) this._cache.delete(id);
  }

  /**
   * 列表（owner 过滤由路由强制；这里返回全部原始数据，路由做可见性裁剪）。
   * @returns {object[]}
   */
  list() {
    return Array.from(this._ensureLoaded().values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  /**
   * 获取单个。
   * @param {string} id
   * @returns {object|null}
   */
  get(id) {
    if (!id) return null;
    return this._read(id);
  }

  /**
   * 当前用户可见性判定（路由内强制逻辑）：admin/leader 看全部；其余仅自己。
   * @param {object} user
   * @param {object} automation
   * @returns {boolean}
   */
  canRead(user, automation) {
    if (!automation) return false;
    if (isManagerRole(user.role)) return true;
    return isOwner(user, automation);
  }

  /**
   * 写操作可见性判定：admin 全部；leader/用户 仅自己。
   * @param {object} user
   * @param {object} automation
   * @returns {boolean}
   */
  canWrite(user, automation) {
    if (!automation) return false;
    if (user.role === 'admin') return true;
    return isOwner(user, automation);
  }

  /**
   * 创建任务。owner=创建者快照。默认 status=ACTIVE（真实任务）；fromTemplate 走 createFromTemplate 默认 PAUSED。
   * @param {object} dto
   * @param {object} owner
   * @returns {object}
   */
  create(dto, owner) {
    const basics = validateBasics(dto);
    if (basics.length) throw new Error(basics.join('；'));
    const sched = validateSchedule(dto);
    if (sched.length) throw new Error(sched.join('；'));
    const now = Date.now();
    const status = dto.status ? String(dto.status).toUpperCase() : STATUS_ACTIVE;
    const a = {
      id: makeId(),
      name: String(dto.name).trim(),
      prompt: String(dto.prompt),
      scheduleType: String(dto.scheduleType).trim(),
      rrule: dto.rrule ? String(dto.rrule).trim() : '',
      scheduledAt: dto.scheduledAt ? String(dto.scheduledAt).trim() : '',
      status,
      cwds: sanitizeCwds(dto.cwds),
      validFrom: dto.validFrom ? String(dto.validFrom).trim() : '',
      validUntil: dto.validUntil ? String(dto.validUntil).trim() : '',
      expertId: dto.expertId ? String(dto.expertId) : '',
      connectorIds: Array.isArray(dto.connectorIds) ? dto.connectorIds.map(String) : [],
      owner: normalizeOwner(owner),
      createdAt: now,
      updatedAt: now,
      nextRunAt: 0,
      lastRunAt: null,
      lastRunId: null,
      lastStatus: null,
      runCount: 0,
      failCount: 0,
      _schedRetries: 0,
    };
    a.nextRunAt = this.computeNextRunAt(a, now);
    this._write(a);
    return a;
  }

  /**
   * 更新任务（字段可部分覆盖）。非法调度字段 400 fail-fast。
   * @param {string} id
   * @param {object} dto
   * @returns {object}
   */
  update(id, dto) {
    const a = this._read(id);
    if (!a) return null;
    const merged = { ...a };
    const allowed = ['name', 'prompt', 'scheduleType', 'rrule', 'scheduledAt', 'status', 'cwds', 'validFrom', 'validUntil', 'expertId', 'connectorIds'];
    for (const k of allowed) {
      if (dto[k] !== undefined) merged[k] = dto[k];
    }
    const basics = validateBasics(merged);
    if (basics.length) throw new Error(basics.join('；'));
    const sched = validateSchedule(merged);
    if (sched.length) throw new Error(sched.join('；'));
    if (merged.connectorIds != null && !Array.isArray(merged.connectorIds)) throw new Error('connectorIds 必须是数组');
    merged.name = String(merged.name).trim();
    merged.prompt = String(merged.prompt);
    merged.cwds = sanitizeCwds(merged.cwds);
    if (merged.status && VALID_STATUSES.includes(String(merged.status).toUpperCase())) {
      merged.status = String(merged.status).toUpperCase();
    }
    merged.updatedAt = Date.now();
    // 更新后重算 nextRunAt（若状态为 ACTIVE/PAUSED 且非 RUNNING）
    if (merged.status !== STATUS_RUNNING) {
      merged.nextRunAt = this.computeNextRunAt(merged, Date.now());
      if (merged.status !== STATUS_ACTIVE) merged.nextRunAt = merged.nextRunAt; // 保留计算值，调度器按 ACTIVE 判定
    }
    this._write(merged);
    return merged;
  }

  /**
   * 删除任务。
   * @param {string} id
   * @returns {boolean}
   */
  remove(id) {
    const a = this._read(id);
    if (!a) return false;
    this._remove(id);
    return true;
  }

  /**
   * 计算任务下一次触发时间。
   * @param {object} a
   * @param {number} fromMs
   * @returns {number}
   */
  computeNextRunAt(a, fromMs) {
    if (a.scheduleType === 'once') {
      const t = Date.parse(a.scheduledAt);
      return Number.isFinite(t) ? t : 0;
    }
    return computeNextRunAt(a.rrule, fromMs || Date.now());
  }

  /**
   * 到期任务（ACTIVE + nextRunAt<=now + 有效期判定）。
   * @param {number} nowMs
   * @returns {object[]}
   */
  dueAutomations(nowMs) {
    const now = nowMs || Date.now();
    const today = new Date(now);
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return this.list().filter((a) => {
      if (a.status !== STATUS_ACTIVE) return false;
      if (!a.nextRunAt || a.nextRunAt > now) return false;
      if (a.validFrom && todayStr < a.validFrom) return false;
      if (a.validUntil && todayStr > a.validUntil) return false;
      return true;
    });
  }

  /**
   * 标记运行中（防重复触发）。
   * @param {string} id
   * @param {number} nowMs
   */
  markRunning(id, nowMs) {
    const a = this._read(id);
    if (!a) return;
    a.status = STATUS_RUNNING;
    a.lastRunAt = nowMs || Date.now();
    a.updatedAt = a.lastRunAt;
    this._write(a);
  }

  /**
   * 运行完成回调：更新状态/计数/下次触发。
   * @param {string} id
   * @param {{status:string, runId:string, nextRunAt?:number, _schedRetries?:number}} patch
   */
  finalizeRun(id, patch) {
    const a = this._read(id);
    if (!a) return;
    const now = Date.now();
    const status = String((patch && patch.status) || 'done').toUpperCase();
    const lastStatus = String((patch && patch.lastStatus) || (status === STATUS_FAILED ? STATUS_FAILED : 'done')).toUpperCase();
    a.status = status;
    a.lastRunId = (patch && patch.runId) || a.lastRunId;
    a.lastStatus = lastStatus;
    a.lastRunAt = now;
    a.runCount += 1;
    if (lastStatus === STATUS_FAILED || status === STATUS_FAILED) a.failCount += 1;
    if (patch && typeof patch._schedRetries === 'number') a._schedRetries = patch._schedRetries;
    a.updatedAt = now;
    if (a.scheduleType === 'once' && status === STATUS_DONE) {
      a.status = STATUS_DONE; // once 执行完成后置 DONE
      a.nextRunAt = 0;
    } else if (status === STATUS_FAILED) {
      // 失败（once 达重试上限）：保留现场，人工可重试（POST /:id/run）
      if (patch && patch.nextRunAt) a.nextRunAt = patch.nextRunAt;
    } else if (status === STATUS_ACTIVE || status === STATUS_RUNNING) {
      a.status = STATUS_ACTIVE;
      a.nextRunAt = (patch && patch.nextRunAt) || this.computeNextRunAt(a, now);
    }
    this._write(a);
  }

  // ── 运行历史 ──

  _runFile(id, runId) {
    return path.join(RUNS_DIR, id, `${runId}.json`);
  }

  _runResultFile(id, runId) {
    return path.join(RUNS_DIR, id, `${runId}-result.json`);
  }

  /**
   * 记录一次运行（含结果）。
   * @param {string} id
   * @param {object} record
   * @param {object|null} result
   */
  saveRunRecord(id, record, result) {
    const dir = path.join(RUNS_DIR, id);
    storage.ensureDir(dir);
    storage.writeJSON(this._runFile(id, record.runId), record);
    if (result) storage.writeJSON(this._runResultFile(id, record.runId), result);
    this._pruneHistory(dir, id);
  }

  _pruneHistory(dir, _id) {
    try {
      const files = fs.readdirSync(dir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('-result.json') && !f.endsWith('.bak'))
        .sort();
      while (files.length > HISTORY_MAX) {
        const oldest = files.shift();
        storage.removeFile(path.join(dir, oldest));
        storage.removeFile(path.join(dir, oldest.replace(/\.json$/, '-result.json')));
      }
    } catch { /* ignore */ }
  }

  /**
   * 运行历史（倒序）。
   * @param {string} id
   * @returns {object[]}
   */
  listHistory(id) {
    const dir = path.join(RUNS_DIR, id);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('-result.json') && !f.endsWith('.bak'))
      .map((f) => storage.readJSON(path.join(dir, f), null))
      .filter(Boolean)
      .sort((a, b) => (b.triggeredAt || 0) - (a.triggeredAt || 0));
  }

  // ── 从模板创建 ──

  /**
   * 从模板创建任务（status 继承 PAUSED 防误触发；overrides 可覆盖字段）。
   * @param {object} template
   * @param {object} overrides
   * @param {object} owner
   * @returns {object}
   */
  createFromTemplate(template, overrides = {}, owner) {
    const now = Date.now();
    const dto = {
      name: overrides.name !== undefined ? overrides.name : template.name,
      prompt: overrides.prompt !== undefined ? overrides.prompt : template.prompt,
      scheduleType: template.scheduleType,
      rrule: template.rrule || '',
      scheduledAt: template.scheduledAt || '',
      status: STATUS_PAUSED, // 恒默认 PAUSED，防误触发
      cwds: overrides.cwds !== undefined ? overrides.cwds : '',
      validFrom: overrides.validFrom !== undefined ? overrides.validFrom : '',
      validUntil: overrides.validUntil !== undefined ? overrides.validUntil : '',
      expertId: overrides.expertId !== undefined ? overrides.expertId : '',
      connectorIds: overrides.connectorIds !== undefined ? overrides.connectorIds : [],
    };
    const basics = validateBasics(dto);
    if (basics.length) throw new Error(basics.join('；'));
    const sched = validateSchedule(dto);
    if (sched.length) throw new Error(sched.join('；'));
    const a = {
      id: makeId(),
      name: String(dto.name).trim(),
      prompt: String(dto.prompt),
      scheduleType: String(dto.scheduleType).trim(),
      rrule: dto.rrule ? String(dto.rrule).trim() : '',
      scheduledAt: dto.scheduledAt ? String(dto.scheduledAt).trim() : '',
      status: STATUS_PAUSED,
      cwds: sanitizeCwds(dto.cwds),
      validFrom: dto.validFrom ? String(dto.validFrom).trim() : '',
      validUntil: dto.validUntil ? String(dto.validUntil).trim() : '',
      expertId: dto.expertId ? String(dto.expertId) : '',
      connectorIds: Array.isArray(dto.connectorIds) ? dto.connectorIds.map(String) : [],
      owner: normalizeOwner(owner),
      createdAt: now,
      updatedAt: now,
      nextRunAt: 0,
      lastRunAt: null,
      lastRunId: null,
      lastStatus: null,
      runCount: 0,
      failCount: 0,
      _schedRetries: 0,
    };
    a.nextRunAt = this.computeNextRunAt(a, now);
    this._write(a);
    return a;
  }

  // ── 调度人话描述（前端展示用）──

  /**
   * 生成调度字段的人话描述（如「每天 08:00」「工作日 09,11,13,15,17 点」）。
   * @param {object} a
   * @returns {string}
   */
  describeSchedule(a) {
    if (!a) return '';
    if (a.scheduleType === 'once') return `单次 ${a.scheduledAt || ''}`;
    try {
      const rule = parseRrule(a.rrule);
      const hh = rule.byHour ? Array.from(rule.byHour).sort((x, y) => x - y).join(',') : '';
      const mm = rule.byMinute ? Array.from(rule.byMinute).sort((x, y) => x - y).join(',') : '0';
      const time = (hh ? `${hh}点` : '') + (mm && mm !== '0' ? ` ${mm}分` : '');
      const dayNames = {
        DAILY: rule.byDay ? `每周 ${Array.from(rule.byDay).map((d) => `周${'日一二三四五六'[d]}`).join('/')}` : '每天',
        WEEKLY: rule.byDay ? `每周 ${Array.from(rule.byDay).map((d) => `周${'日一二三四五六'[d]}`).join('/')}` : '每周',
        MONTHLY: rule.byMonthDay ? `每月 ${Array.from(rule.byMonthDay).sort((x, y) => x - y).join('/')} 日` : '每月',
        HOURLY: rule.byDay ? `工作日/指定日 每 ${rule.interval} 小时` : `每 ${rule.interval} 小时`,
        MINUTELY: `每 ${rule.interval} 分钟`,
      };
      return `${dayNames[rule.freq] || rule.freq}${time ? ` ${time}` : ''}`.trim();
    } catch {
      return a.rrule || '';
    }
  }
}

module.exports = new AutomationRegistry();
// 注意：不要把自由函数 computeNextRunAt 直接挂到实例上（会遮蔽实例方法）。
// 自由函数版本（输入 rrule 字符串）以 rruleNextRunAt 导出。
module.exports.parseRrule = parseRrule;
module.exports.rruleNextRunAt = computeNextRunAt;
module.exports.validateSchedule = validateSchedule;
module.exports.DATA_DIR = DATA_DIR;
module.exports.RUNS_DIR = RUNS_DIR;
module.exports.STATUS_ACTIVE = STATUS_ACTIVE;
module.exports.STATUS_PAUSED = STATUS_PAUSED;
module.exports.STATUS_DONE = STATUS_DONE;
module.exports.STATUS_FAILED = STATUS_FAILED;
module.exports.STATUS_RUNNING = STATUS_RUNNING;
