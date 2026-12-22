// @ts-check
// 内置 HTTPS（v0.9.5.1）：lib/server-factory 三态回归——
//   ① 无 HESI_SSL_CERT/KEY → http server（向后兼容）
//   ② 配了且文件可读 → https server，TLS 握手可用（ws 挂同 server 自动 wss）
//   ③ 配了但文件缺失 → 警告并回退 http（不阻断启动）
//   ④ session cookie 的 secure 标志与 HTTPS 模式联动
const { test } = require('node:test');
const assert = require('assert');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { createServerFactory, isHttpsConfigured, createHttpRedirectServer } = require('../lib/server-factory');
const { sessionCookieOptions } = require('../lib/auth/session');

// 保存/恢复 env，避免污染其他测试
const SAVED = { cert: process.env.HESI_SSL_CERT, key: process.env.HESI_SSL_KEY };
function restoreEnv() {
  if (SAVED.cert === undefined) delete process.env.HESI_SSL_CERT; else process.env.HESI_SSL_CERT = SAVED.cert;
  if (SAVED.key === undefined) delete process.env.HESI_SSL_KEY; else process.env.HESI_SSL_KEY = SAVED.key;
}

/** openssl 生成临时自签证书（测试专用，内网部署用 mkcert 带 IP SAN）。 */
function makeTempCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-ssl-test-'));
  const cert = path.join(dir, 'cert.pem');
  const key = path.join(dir, 'key.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=localhost',
  ], { stdio: 'ignore' });
  return { cert, key, dir };
}

test('无证书 env + 无内置证书 → http server（彻底无证书的裁剪发行回退 http）', () => {
  delete process.env.HESI_SSL_CERT;
  delete process.env.HESI_SSL_KEY;
  // 指向空目录：绕过内置证书兜底（v0.9.5.1+ 默认内置证书存在 → https）
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-no-certs-'));
  process.env.HESI_CERTS_DIR = emptyDir;
  try {
    assert.strictEqual(isHttpsConfigured(), false);
    const f = createServerFactory();
    assert.strictEqual(f.kind, 'http');
    const srv = f.create((req, res) => res.end('ok'));
    assert.ok(srv instanceof http.Server);
    assert.ok(!(srv instanceof https.Server));
  } finally {
    delete process.env.HESI_CERTS_DIR;
    restoreEnv();
  }
});

test('配证书（可读）→ https server，TLS 握手成功', async () => {
  const t = makeTempCert();
  try {
    process.env.HESI_SSL_CERT = t.cert;
    process.env.HESI_SSL_KEY = t.key;
    assert.strictEqual(isHttpsConfigured(), true);
    const f = createServerFactory();
    assert.strictEqual(f.kind, 'https');
    const srv = f.create((req, res) => res.end('hello-tls'));
    assert.ok(srv instanceof https.Server);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    // 自签证书 rejectUnauthorized:false（浏览器信任问题由 CA 分发解决，见 commit msg）
    const body = await new Promise((resolve, reject) => {
      https.get({ host: '127.0.0.1', port, path: '/', rejectUnauthorized: false }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve(data));
      }).on('error', reject);
    });
    assert.strictEqual(body, 'hello-tls');
    await new Promise((resolve) => srv.close(resolve));
  } finally {
    fs.rmSync(t.dir, { recursive: true, force: true });
    restoreEnv();
  }
});

test('配证书但文件缺失 → 回退 http 不阻断', () => {
  process.env.HESI_SSL_CERT = path.join(os.tmpdir(), 'hesi-no-cert.pem');
  process.env.HESI_SSL_KEY = path.join(os.tmpdir(), 'hesi-no-key.pem');
  const f = createServerFactory();
  assert.strictEqual(f.kind, 'http', '证书不可读应回退 http');
  restoreEnv();
});

test('session cookie secure 与 HTTPS 模式联动', () => {
  delete process.env.HESI_SSL_CERT;
  delete process.env.HESI_SSL_KEY;
  // 无证书目录（绕过内置证书兜底）→ http 模式 secure=false
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-no-certs-'));
  process.env.HESI_CERTS_DIR = emptyDir;
  assert.strictEqual(sessionCookieOptions().secure, false, 'http 模式 secure=false（维持现状）');
  delete process.env.HESI_CERTS_DIR;
  process.env.HESI_SSL_CERT = 'x.pem';
  process.env.HESI_SSL_KEY = 'y.pem';
  assert.strictEqual(sessionCookieOptions().secure, true, 'https 模式 secure=true');
  restoreEnv();
});

test('HTTP 引导端口：301 跳转 https 同源同路径（路径保持）', async () => {
  const srv = createHttpRedirectServer(4264);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    const res = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/login.html', headers: { Host: '192.168.1.10:80' } }, (r) => {
        let body = '';
        r.on('data', (c) => { body += c; });
        r.on('end', () => resolve({ status: r.statusCode, loc: r.headers.location, body }));
      }).on('error', reject);
    });
    assert.strictEqual(res.status, 301, '应 301');
    assert.strictEqual(res.loc, 'https://192.168.1.10:4264/login.html', 'Host 去端口 + 主端口 + 原路径');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('HTTP 引导端口：Host 头保留（HTTP/1.1 客户端自动带 Host）', async () => {
  const srv = createHttpRedirectServer(4264);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/' }, (r) => resolve({ status: r.statusCode, loc: r.headers.location }));
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(res.status, 301);
    // Node 客户端按规范自动带 Host: 127.0.0.1:<port> → 去端口后保留访问地址
    assert.strictEqual(res.loc, 'https://127.0.0.1:4264/', 'Host 保留并指向主端口');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
