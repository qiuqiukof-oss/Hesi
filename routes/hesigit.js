/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

'use strict';

/**
 * Hesigit API 路由（P0：黑匣子查询 + P1 雏形）。
 *
 * 安全：本文件**不**自行做鉴权——由 server.js 在挂载处统一挂
 *   requireToken, requireAuth（企业版惯例，见 server.js）。
 * 只读查询接口，无写接口暴露给前端（采集由进程内埋点完成）。
 */

const express = require('express');
const store = require('../lib/hesigit/store');

function createHesigitRouter() {
  const router = express.Router();

  // 任务列表（最近活动优先）
  router.get('/tasks', (req, res) => {
    try {
      const type = req.query.type || undefined;
      const since = req.query.since ? Number(req.query.since) : undefined;
      const includeArchived = req.query.archived !== '0';
      const tasks = store.listTasks({ type, since, includeArchived });
      res.json({ ok: true, count: tasks.length, tasks });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // 某任务的事件（按时间排序）
  router.get('/events', (req, res) => {
    try {
      const taskId = req.query.taskId;
      if (!taskId) return res.status(400).json({ ok: false, error: 'taskId required' });
      const type = req.query.type || undefined;
      const since = req.query.since ? Number(req.query.since) : undefined;
      const until = req.query.until ? Number(req.query.until) : undefined;
      const limit = req.query.limit ? Math.min(Number(req.query.limit) || 200, 2000) : 500;
      const events = store.readEvents(taskId, { type, since, until, limit });
      res.json({ ok: true, taskId, count: events.length, events });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // 回放聚合（= 事件全集 + 基础统计）
  router.get('/replay', (req, res) => {
    try {
      const taskId = req.query.taskId;
      if (!taskId) return res.status(400).json({ ok: false, error: 'taskId required' });
      const events = store.readEvents(taskId, {});
      const types = [...new Set(events.map((e) => e.type))];
      const errorCount = events.filter((e) => e.type === 'error' || (e.payload && e.payload.ok === false)).length;
      res.json({
        ok: true,
        taskId,
        count: events.length,
        types,
        errorCount,
        firstTs: events.length ? events[0].ts : null,
        lastTs: events.length ? events[events.length - 1].ts : null,
        events,
      });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // 读取 side-file 原文（带防穿越，store 已 guard）
  router.get('/side', (req, res) => {
    try {
      const ref = req.query.ref;
      if (!ref) return res.status(400).json({ ok: false, error: 'ref required' });
      const content = store.readSideFile(String(ref));
      if (content == null) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, ref, content });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // 总览统计
  router.get('/stats', (req, res) => {
    try {
      const tasks = store.listTasks({});
      let events = 0;
      let archived = 0;
      for (const t of tasks) { events += t.count; if (t.archived) archived++; }
      const openIssues = store.listIssues({ state: 'open' }).length;
      const closedIssues = store.listIssues({ state: 'closed' }).length;
      res.json({
        ok: true,
        tasks: tasks.length,
        events,
        archivedTasks: archived,
        keepDays: Number(process.env.HESIGIT_KEEP_DAYS) || 10,
        enabled: store.enabled(),
        openIssues,
        closedIssues,
      });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // 手动触发保留策略（超期 gzip 归档 + keepMax 安全闸）。鉴权由 server.js 统一处理。
  router.post('/prune', (req, res) => {
    try {
      const r = store.prune(req.body || {});
      res.json({ ok: true, ...r });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // ========== P1: Labels ==========
  router.get('/labels', (req, res) => {
    try {
      res.json({ ok: true, labels: store.listLabels() });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.post('/labels', (req, res) => {
    try {
      const item = store.createLabel(req.body || {});
      if (!item) return res.status(400).json({ ok: false, error: 'invalid or duplicate label' });
      res.json({ ok: true, label: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // ========== P1: Milestones ==========
  router.get('/milestones', (req, res) => {
    try {
      res.json({ ok: true, milestones: store.listMilestones({ state: req.query.state }) });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.post('/milestones', (req, res) => {
    try {
      const item = store.createMilestone(req.body || {});
      if (!item) return res.status(400).json({ ok: false, error: 'invalid milestone' });
      res.json({ ok: true, milestone: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.patch('/milestones/:number', (req, res) => {
    try {
      const number = Number(req.params.number);
      const item = store.updateMilestone(number, req.body || {});
      if (!item) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, milestone: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // ========== P1: Issues ==========
  router.get('/issues', (req, res) => {
    try {
      res.json({
        ok: true,
        issues: store.listIssues({
          state: req.query.state || undefined,
          label: req.query.label || undefined,
          milestone: req.query.milestone != null ? Number(req.query.milestone) || null : undefined,
        }),
      });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.get('/issues/:number', (req, res) => {
    try {
      const number = Number(req.params.number);
      const item = store.getIssue(number);
      if (!item) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, issue: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.post('/issues', (req, res) => {
    try {
      const item = store.createIssue(req.body || {});
      if (!item) return res.status(400).json({ ok: false, error: 'invalid issue' });
      res.json({ ok: true, issue: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.patch('/issues/:number', (req, res) => {
    try {
      const number = Number(req.params.number);
      const item = store.updateIssue(number, req.body || {});
      if (!item) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, issue: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  // ========== P3: Lessons（失败库）==========
  router.get('/lessons', (req, res) => {
    try {
      res.json({ ok: true, lessons: store.listLessons({ tag: req.query.tag || undefined, state: req.query.state || undefined }) });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.get('/lessons/:number', (req, res) => {
    try {
      const number = Number(req.params.number);
      const item = store.getLesson(number);
      if (!item) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, lesson: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.post('/lessons', (req, res) => {
    try {
      const item = store.createLesson(req.body || {});
      if (!item) return res.status(400).json({ ok: false, error: 'invalid lesson' });
      res.json({ ok: true, lesson: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  router.patch('/lessons/:number', (req, res) => {
    try {
      const number = Number(req.params.number);
      const item = store.updateLesson(number, req.body || {});
      if (!item) return res.status(404).json({ ok: false, error: 'not found' });
      res.json({ ok: true, lesson: item });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  // 相似推荐：基于任意文本（或某任务回放）返回 topN lessons
  router.get('/lessons/suggest', (req, res) => {
    try {
      let query = req.query.q || '';
      const limit = req.query.limit ? Math.min(Number(req.query.limit) || 5, 20) : 5;
      if (!query && req.query.taskId) {
        const evs = store.readEvents(req.query.taskId, {});
        query = evs.map((e) => JSON.stringify(e.payload || {})).join(' ');
      }
      res.json({ ok: true, suggestions: store.suggestLessons(String(query), { limit }) });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });
  // 一次性导入旧 .workbuddy/memory 到失败库（幂等）
  router.post('/import-memory', (req, res) => {
    try {
      const result = store.importMemory();
      res.json({ ok: true, result });
    } catch (e) {
      res.json({ ok: false, error: String(e.message || e) });
    }
  });

  return router;
}

module.exports = { createHesigitRouter, store };
