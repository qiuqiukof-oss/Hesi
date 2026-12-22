// 执行面安全加固回归（2026-08-12）
// 覆盖：P1-A 命令路径越界校验、P1-B 云元数据拦截、P2-B docker 逃逸、P3-3 rmdir 漏拦、
//       resolveToolBaseDir 对 'system'/undefined 回落全局（防误锁个人目录）。
const test = require('node:test');
const assert = require('node:assert');

const { commandPathTokens, isSystemPath } = require('../lib/command-path-tokens');
const { execScopeDecision, resolveTier } = require('../lib/permission-tier');
const { resolveToolBaseDir, getWorkspace } = require('../lib/workspace');
const { evaluateAiExec, splitShellSegments } = require('../mcp/security/policy');

test('commandPathTokens: 抽取绝对路径、排除系统路径与相对路径', () => {
  assert.deepStrictEqual(commandPathTokens('echo hi'), []);
  assert.deepStrictEqual(commandPathTokens('cat /etc/passwd'), ['/etc/passwd']);
  assert.deepStrictEqual(commandPathTokens('mkdir /tmp/test'), []); // /tmp 系统临时目录豁免
  assert.deepStrictEqual(commandPathTokens('/usr/bin/git status'), []); // 系统命令目录豁免
  assert.deepStrictEqual(commandPathTokens('cat /var/www/secret'), ['/var/www/secret']);
  assert.deepStrictEqual(commandPathTokens('ls src/components'), []); // 相对路径豁免
  assert.ok(isSystemPath('/tmp/x'));
  assert.ok(isSystemPath('/usr/bin/node'));
  assert.ok(!isSystemPath('/etc/passwd'));
});

test('commandPathTokens: Windows 反斜杠绝对路径（C:\\...）必须抽取（P1-A 反斜杠绕过修复）', () => {
  // 回归：`!t.includes('/')` 曾提前丢弃纯反斜杠路径，C:\Windows\win.ini 等整体绕过 scope 校验
  assert.deepStrictEqual(commandPathTokens('more C:\\Windows\\win.ini'), ['C:\\Windows\\win.ini']);
  assert.deepStrictEqual(commandPathTokens('type C:\\temp\\secret.txt'), ['C:\\temp\\secret.txt']);
  assert.deepStrictEqual(commandPathTokens('echo x > C:\\temp\\evil.txt', { includeRedirectTargets: true }), ['C:\\temp\\evil.txt']);
  // Windows 系统目录不在 isSystemPath 豁免（Unix 语义）；显式绝对路径被抽取后
  // 由 scope 层对非 admin 拒绝（防御方向正确；系统工具应裸名调用，如 cmd/node）。
  // 注：`/c` 等带斜杠参数也会被抽取（既有行为，非本次修复引入）。
  const toks = commandPathTokens('C:\\Windows\\System32\\cmd.exe /c dir');
  assert.ok(toks.includes('C:\\Windows\\System32\\cmd.exe'), '显式系统 exe 绝对路径应被抽取');
});

test('P1-A execScopeDecision: 命令含工作区外绝对路径必须拒绝', () => {
  const cfg = resolveTier({ mode: 'default' });
  const ws = '/srv/workspace';
  // 工作区内命令放行
  const ok = execScopeDecision(cfg, { command: 'ls ./src', cwd: '', workspace: ws });
  assert.strictEqual(ok.allowed, true, JSON.stringify(ok));
  // 命令直接读工作区外文件 → 拒绝
  const bad = execScopeDecision(cfg, { command: 'cat /etc/passwd', cwd: '', workspace: ws });
  assert.strictEqual(bad.allowed, false, JSON.stringify(bad));
  assert.match(bad.reason, /工作区外绝对路径/);
  // echo 重定向写工作区外 → 拒绝
  const bad2 = execScopeDecision(cfg, { command: 'echo x > /var/www/secret', cwd: '', workspace: ws });
  assert.strictEqual(bad2.allowed, false, JSON.stringify(bad2));
});

test('P1-A execScopeDecision: open 档不限制命令路径（与现网一致）', () => {
  const cfg = resolveTier({ mode: 'open' });
  const ws = '/srv/workspace';
  const r = execScopeDecision(cfg, { command: 'cat /etc/passwd', cwd: '', workspace: ws });
  assert.strictEqual(r.allowed, true, JSON.stringify(r));
});

test('P1-B evaluateAiExec: 云元数据端点必须拒绝', () => {
  assert.strictEqual(evaluateAiExec('curl http://169.254.169.254/latest/meta-data/').allowed, false);
  assert.strictEqual(evaluateAiExec('wget http://metadata.google.internal/').allowed, false);
  assert.strictEqual(evaluateAiExec('curl http://169.254.170.2/').allowed, false);
});

test('P2-B evaluateAiExec: docker 宿主挂载逃逸必须拒绝', () => {
  assert.strictEqual(evaluateAiExec('docker run -v /:/host alpine cat /host/etc/shadow').allowed, false);
  assert.strictEqual(evaluateAiExec('podman create --privileged img').allowed, false);
  // 普通 docker 用法仍放行
  assert.strictEqual(evaluateAiExec('docker ps').allowed, true);
});

test('P3-3 evaluateAiExec: rmdir /s /q 递归删除必须拒绝', () => {
  assert.strictEqual(evaluateAiExec('rmdir /s /q build').allowed, false);
  assert.strictEqual(evaluateAiExec('rmdir /q tmp').allowed, false);
  // 普通 rmdir（无 /s /q）放行
  assert.strictEqual(evaluateAiExec('rmdir emptydir').allowed, true);
});

// ── 批次C（审查v4 #7）：AI_EXEC 绕行面收口 ──
test('C-1 evaluateAiExec: docker --mount 宿主根挂载必须拒绝（-v 之外的形态）', () => {
  assert.strictEqual(evaluateAiExec('docker run --mount type=bind,source=/,target=/host alpine sh').allowed, false, '--mount source=/ 应拒');
  assert.strictEqual(evaluateAiExec('docker run --mount type=bind,source=C:\\,target=/x img').allowed, false, 'Windows 盘符根 source 应拒');
  // 普通 --mount（非宿主根）仍放行
  assert.strictEqual(evaluateAiExec('docker run --mount type=volume,src=vol,dst=/data img').allowed, true);
});

test('C-1 evaluateAiExec: kubectl 写操作拒绝、只读放行', () => {
  assert.strictEqual(evaluateAiExec('kubectl exec -it pod-1 -- sh').allowed, false, 'kubectl exec 应拒');
  assert.strictEqual(evaluateAiExec('kubectl apply -f deploy.yaml').allowed, false, 'kubectl apply 应拒');
  assert.strictEqual(evaluateAiExec('kubectl delete pod x').allowed, false, 'kubectl delete 应拒');
  // 只读保留
  assert.strictEqual(evaluateAiExec('kubectl get pods').allowed, true);
  assert.strictEqual(evaluateAiExec('kubectl logs pod-1').allowed, true);
});

test('C-2 evaluateAiExec: $()/反引号内嵌命令递归校验（echo "$(ls /etc)" 不得绕过）', () => {
  assert.strictEqual(evaluateAiExec('echo "$(ls /etc)"').allowed, false, '内嵌 ls 绝对路径应拒');
  assert.strictEqual(evaluateAiExec('echo `ls /usr/bin`').allowed, false, '内嵌枚举命令绝对路径应拒');
  assert.strictEqual(evaluateAiExec('echo $(rm -rf /tmp/x)').allowed, false, '内嵌破坏性命令应拒');
  assert.strictEqual(evaluateAiExec('echo $(kubectl delete pod x)').allowed, false, '内嵌 kubectl 写操作应拒');
  // 合法内嵌（allowlist 内、无越界/无破坏）放行
  assert.strictEqual(evaluateAiExec('echo "$(git describe)"').allowed, true, '内嵌 git describe 应放行');
  assert.strictEqual(evaluateAiExec('echo "version: $(node --version)"').allowed, true, '内嵌 node --version 应放行');
  // 注：cat /etc/passwd 内嵌放行属设计——cat 不在枚举集，绝对路径由 scope 层（execScopeDecision）兜底
});

test('C-2 splitShellSegments: 双引号内 \\" 转义不再误断 quote', () => {
  const segs = splitShellSegments('echo "a\\"b" && git status');
  assert.strictEqual(segs.length, 2, '应切为 echo 段与 git 段');
  assert.strictEqual(segs[0].trim(), 'echo "a\\"b"', 'echo 段应保留转义引号');
});

test('resolveToolBaseDir: userId=system 回落全局，不误锁个人目录', () => {
  const r = resolveToolBaseDir({ role: 'guest', userId: 'system' });
  assert.strictEqual(r, getWorkspace());
  assert.ok(!r.includes('user-workspaces/system'));
  // undefined userId 同样回落全局
  const r2 = resolveToolBaseDir({ role: 'guest' });
  assert.strictEqual(r2, getWorkspace());
});
