/**
 * KB-Bridge 许可证软闸（v1）。
 *
 * 设计（见方案 §9）：v1 仅做「文件激活 + 企业数计数」，超量时记录告警并
 * **软阻断**新增同步/新包导入，但**不拒绝启动**（避免现场 brick 客户）。
 * 强校验（签名校验、加密包）推迟到 v1.1。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class License {
  /**
   * @param {object} opts
   * @param {string} opts.dataDir 持久化目录
   * @param {number} [opts.maxEnterprises] 许可企业数上限（undefined=开发模式不限）
   */
  constructor({ dataDir, maxEnterprises } = {}) {
    this.dataDir = dataDir;
    this.licensePath = dataDir ? path.join(dataDir, 'license.json') : null;
    this.maxEnterprises = maxEnterprises;
    this.records = { activated: false, maxEnterprises: maxEnterprises || null, enterprises: [], warnings: [] };
    if (this.licensePath && fs.existsSync(this.licensePath)) {
      try {
        this.records = { warnings: [], ...JSON.parse(fs.readFileSync(this.licensePath, 'utf8')) };
      } catch {
        /* 损坏则按未激活处理 */
      }
    }
  }

  /** 是否处于超量软阻断状态（仅阻断"新增"，不影响已加载检索）。 */
  isOverLimit() {
    if (this.maxEnterprises == null) return false;
    return this.records.enterprises.length >= this.maxEnterprises;
  }

  /**
   * 登记一个企业（导入包 / 新同步时调用）。超量返回 { allowed:false } 并记告警。
   * @param {string} id 企业标识
   */
  registerEnterprise(id) {
    const key = String(id || 'default');
    if (!this.records.enterprises.includes(key)) {
      if (this.isOverLimit()) {
        const msg = `许可企业数已达上限 ${this.maxEnterprises}，新增企业「${key}」被软阻断（不拒绝服务，但请升级许可）`;
        this.records.warnings.push({ at: new Date().toISOString(), msg });
        this._persist();
        return { allowed: false, reason: msg };
      }
      this.records.enterprises.push(key);
      this._persist();
    }
    return { allowed: true };
  }

  activate(enterpriseId, maxEnterprises) {
    this.records.activated = true;
    if (maxEnterprises != null) {
      this.maxEnterprises = maxEnterprises;
      this.records.maxEnterprises = maxEnterprises;
    }
    if (enterpriseId && !this.records.enterprises.includes(enterpriseId)) {
      this.records.enterprises.push(enterpriseId);
    }
    this._persist();
    return this.status();
  }

  status() {
    return {
      activated: this.records.activated,
      maxEnterprises: this.maxEnterprises,
      enterpriseCount: this.records.enterprises.length,
      overLimit: this.isOverLimit(),
      warnings: this.records.warnings.slice(-10),
    };
  }

  _persist() {
    if (!this.licensePath) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.licensePath, JSON.stringify(this.records, null, 2), 'utf8');
    } catch {
      /* 持久化失败不致命 */
    }
  }
}

/** 生成离线激活文件内容（v1：明文 JSON + sha256 摘要，v1.1 起改用签名）。 */
function issueLicense({ enterpriseId = 'default', maxEnterprises = 5, secret = process.env.KB_LICENSE_SECRET } = {}) {
  if (!secret) throw new Error('KB_LICENSE_SECRET is required to issue a license');
  const payload = {
    activated: true,
    enterpriseId,
    maxEnterprises,
    issuedAt: new Date().toISOString(),
  };
  const digest = crypto.createHash('sha256').update(JSON.stringify(payload) + secret).digest('hex');
  return { ...payload, digest };
}

module.exports = { License, issueLicense };
