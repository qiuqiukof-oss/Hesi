/**
 * KB-Bridge 知识包工具库：validate / lint / init / build / sign。
 * 零运行时依赖；schema 校验读取 schema/pack.schema.json（draft-07 子集：required/type/enum/pattern）。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { scanPack } = require('./scanner');
const { buildDoc } = require('./bm25');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schema', 'pack.schema.json'), 'utf8'));

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

// 极小 schema 校验器：支持 required / type / enum / pattern
function validateAgainstSchema(obj, schema) {
  const errors = [];
  for (const key of schema.required || []) {
    if (!(key in obj)) errors.push(`缺少必填字段 "${key}"`);
  }
  const props = schema.properties || {};
  for (const [key, spec] of Object.entries(props)) {
    if (!(key in obj)) continue;
    const val = obj[key];
    if (spec.type && typeOf(val) !== spec.type) {
      errors.push(`字段 "${key}" 应为 ${spec.type}，实际为 ${typeOf(val)}`);
    }
    if (spec.enum && !spec.enum.includes(val)) {
      errors.push(`字段 "${key}" 取值 "${val}" 不在允许集合 ${JSON.stringify(spec.enum)}`);
    }
    if (spec.pattern && typeof val === 'string' && !new RegExp(spec.pattern).test(val)) {
      errors.push(`字段 "${key}" 值 "${val}" 不匹配格式 ${spec.pattern}`);
    }
  }
  return errors;
}

function validatePack(packDir) {
  const errors = [];
  const packJson = path.join(packDir, 'pack.json');
  if (!fs.existsSync(packJson)) return { ok: false, errors: ['缺少 pack.json'] };
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(packJson, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`pack.json 不是合法 JSON: ${e.message}`] };
  }
  errors.push(...validateAgainstSchema(meta, SCHEMA));

  // docs 目录校验
  const docsDir = path.join(packDir, 'docs');
  if (!fs.existsSync(docsDir)) {
    errors.push('缺少 docs/ 目录');
  } else {
    const md = fs.readdirSync(docsDir).filter((f) => f.endsWith('.md'));
    if (md.length === 0) errors.push('docs/ 下没有任何 .md 文档');
  }

  // faq.json 可选，但若存在需合法 JSON 且含数组
  const faqPath = path.join(packDir, 'faq.json');
  if (fs.existsSync(faqPath)) {
    try {
      const fj = JSON.parse(fs.readFileSync(faqPath, 'utf8'));
      if (!Array.isArray(fj.faqs) && !Array.isArray(fj.items)) {
        errors.push('faq.json 需包含 faqs 或 items 数组');
      }
    } catch (e) {
      errors.push(`faq.json 不是合法 JSON: ${e.message}`);
    }
  }
  return { ok: errors.length === 0, errors, meta };
}

// 内容级 lint：空文档、重复标题、过短正文
function lintPack(packDir) {
  const { meta, docs, faqs } = scanPack(packDir);
  const warnings = [];
  const titles = new Set();
  for (const d of docs) {
    if (!d.text.trim()) warnings.push(`文档「${d.title}」(${d.source}) 内容为空`);
    if (d.text.trim().length < 40) warnings.push(`文档「${d.title}」(${d.source}) 正文过短（<40字）`);
    if (titles.has(d.title)) warnings.push(`文档标题重复：「${d.title}」`);
    titles.add(d.title);
  }
  for (const f of faqs) {
    if (!f.text.trim()) warnings.push(`FAQ「${f.title}」答案为空`);
  }
  return { warnings, meta, docCount: docs.length, faqCount: faqs.length };
}

// 为单包构建离线可分发包：dist/<id>@<ver>.kp/（整包拷贝 + manifest.json）。
// v1 用目录包（免 tar 依赖，离线友好）；v1.1 可切换为 tar.gz。
function buildPack(packDir, outDir) {
  const { meta, docs, faqs } = scanPack(packDir);
  const indexDocs = [...docs, ...faqs].map((d) => buildDoc(d));
  const packJsonRaw = fs.readFileSync(path.join(packDir, 'pack.json'), 'utf8');
  const digest = crypto.createHash('sha256').update(packJsonRaw).digest('hex');
  const target = outDir
    || path.join(packDir, '..', '..', 'dist', `${meta.id}@${meta.version}.kp`);
  fs.mkdirSync(target, { recursive: true });
  // 拷贝整包（排除产物目录），保证离线导入零摩擦
  fs.cpSync(packDir, target, {
    recursive: true,
    filter: (src) => !/(^|\/|\\)(node_modules|index|dist|\.sig\.json)$/.test(src),
  });
  const manifest = {
    id: meta.id,
    version: meta.version,
    name: meta.name,
    builtAt: new Date().toISOString(),
    digest,
    docCount: indexDocs.length,
  };
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return { target, docCount: indexDocs.length, digest };
}

// 软签名（v1 软闸）：写 .sig，记录 sha256 + 时间；commercial 模式建议携带但不强制校验
function signPack(packDir) {
  const packJson = fs.readFileSync(path.join(packDir, 'pack.json'));
  const hash = crypto.createHash('sha256').update(packJson).digest('hex');
  const sig = { algo: 'sha256', hash, signedAt: new Date().toISOString(), kind: 'soft' };
  fs.writeFileSync(path.join(packDir, 'pack.sig.json'), JSON.stringify(sig, null, 2), 'utf8');
  return sig;
}

// 从模板初始化新包：pack-template -> packs/<id>
function initPack(tplDir, packsRoot, id, opts = {}) {
  const target = path.join(packsRoot, id);
  if (fs.existsSync(target)) throw new Error(`目标已存在: ${target}`);
  fs.cpSync(tplDir, target, { recursive: true });
  const packJson = path.join(target, 'pack.json');
  const meta = JSON.parse(fs.readFileSync(packJson, 'utf8'));
  meta.id = id;
  if (opts.name) meta.name = opts.name;
  if (opts.scale) meta.scale = opts.scale;
  if (opts.industry) meta.industry = opts.industry;
  meta.version = opts.version || '0.1.0';
  meta.description = opts.description || meta.description;
  fs.writeFileSync(packJson, JSON.stringify(meta, null, 2), 'utf8');
  return target;
}

module.exports = { validatePack, lintPack, buildPack, signPack, initPack, SCHEMA };
