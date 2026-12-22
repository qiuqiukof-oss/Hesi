'use strict';
// 护栏回归：人设字符上限 / 审计轮转 / 读审计仅企业模式
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-guard-'));
process.env.HESI_DATA_DIR = TMP;
process.env.AUTH_MODE = 'local'; // 默认非企业：read() 应 no-op

const profile = require('../lib/assistant-profile');
const audit = require('../lib/audit');

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

(async () => {
  let pass = 0, fail = 0;
  const ok = (name, cond) => { if (cond) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}`); } };

  // 1) 人设字符上限
  const s = profile.sanitize({ customInstructions: 'x'.repeat(9000), role: 'a'.repeat(200) });
  ok('customInstructions 截断到 2000', s.customInstructions.length === profile.MAX_CUSTOM_INSTRUCTIONS);
  ok('role 截断到 64', s.role.length === profile.MAX_ROLE);
  const s2 = profile.sanitize({ customInstructions: 'y'.repeat(9000), role: 'r'.repeat(60) });
  ok('整档硬上限 4000 生效', (s2.role.length + s2.customInstructions.length) <= profile.MAX_TOTAL);
  ok('导出常量存在', profile.MAX_ROLE === 64 && profile.MAX_TOTAL === 4000);

  // 2) 读审计仅企业模式（local → null）
  const r = audit.read('alice', 'table', 't1');
  ok('local 模式 read() 返回 null', r === null);

  // 3) 审计轮转：写入超 5MB 假数据，触发一次 log 后体积应被裁剪
  const auditPath = audit.AUDIT_LOG;
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  const bigLine = JSON.stringify({ t: new Date().toISOString(), type: 'noise', pad: 'z'.repeat(500) });
  const lines = new Array(12000).fill(bigLine).join('\n') + '\n';
  fs.writeFileSync(auditPath, lines, 'utf-8');
  const before = fs.statSync(auditPath).size;
  audit.log({ type: 'probe', action: 'test' });
  // 等待异步 flush + maybeRotate
  for (let i = 0; i < 40; i++) { await wait(50); if (fs.existsSync(auditPath) && fs.statSync(auditPath).size < before) break; }
  const after = fs.existsSync(auditPath) ? fs.statSync(auditPath).size : 0;
  ok('轮转前体积 > 5MB', before > 5 * 1024 * 1024);
  ok('轮转后体积被裁剪', after < before);

  console.log(`\n# tests ${pass + fail}`);
  console.log(`# pass  ${pass}`);
  console.log(`# fail  ${fail}`);
  process.exit(fail ? 1 : 0);
})();
