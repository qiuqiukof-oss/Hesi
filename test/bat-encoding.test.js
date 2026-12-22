'use strict';
// 防回归：Windows CMD 的「chcp 65001 + 非 ASCII 字节」陷阱。
//
// 现象（v0.9.2 实测，tray.bat）：
//   执行 `chcp 65001` 切换控制台代码页后，cmd.exe 仍按【字节】推进它在本 .bat
//   里的读取游标，而文本按 UTF-8 解码。只要文件含多字节字符，游标就会失步，
//   cmd 从后面某一行的【中间】恢复解析并执行垃圾命令。真实现场是这行注释
//       REM 逻辑集中在 lib/doctor.js，避免 bat 与 JS 两处各写一份检查（v0.8.8 教训）。
//   被解析成了  `at 与 JS 两处各写一份检查（v0.8.8 教训）。`
//   于是 Windows 打印：
//       The AT command has been deprecated. Please use schtasks.exe instead.
//       Invalid command.
//
// 修法只有一个可靠选项：**让这些 .bat 保持纯 ASCII**。
//   · 加 UTF-8 BOM 不行 —— 实测 cmd.exe 不认 BOM，反而把首行变成 `锘緻echo off`
//     导致 `@echo off` 失效；它只是把后续字节整体偏移 3 位，错位点换个地方照样触发。
//   · 去掉 chcp 也不行 —— Node 侧输出的 UTF-8 中文会在 936 代码页下变乱码。
//   面向用户的中文提示改由 Node 打印（bin/hesi.js、lib/doctor.js、tray/tray.js），
//   那里在代码页 65001 下渲染正常。
//
// 附带约束：.bat 必须用 CRLF。LF-only 的批处理在 `if (...)` 括号块上解析异常，
// start.bat 曾经就是 LF-only。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// node/ 是便携 Node 发行包自带的官方脚本，不归本仓维护；vendor/ 同理不碰。
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'vendor', 'node', 'data', 'dist', 'coverage', '.smoke-data-tmp',
]);

function collectBatFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      collectBatFiles(path.join(dir, e.name), out);
    } else if (e.isFile() && /\.(bat|cmd)$/i.test(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

function inspect(file) {
  const buf = fs.readFileSync(file);
  const latin = buf.toString('latin1');
  const crlf = (latin.match(/\r\n/g) || []).length;
  const lf = (latin.match(/\n/g) || []).length;

  const nonAscii = [];
  const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/[^\x00-\x7F]/.test(line)) nonAscii.push(`${i + 1}: ${line.trim().slice(0, 60)}`);
  });

  return {
    rel: path.relative(ROOT, file).replace(/\\/g, '/'),
    hasBom: buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
    hasChcp65001: /chcp\s+65001/i.test(latin),
    nonAscii,
    pureCrlf: crlf === lf,
  };
}

const batFiles = collectBatFiles(ROOT).map(inspect);
const chcpFiles = batFiles.filter((f) => f.hasChcp65001);

test('守卫：确实扫描到了项目自有的 .bat 启动脚本（防止扫描逻辑失效造成假绿）', () => {
  const names = batFiles.map((f) => f.rel);
  for (const must of ['tray.bat', 'start.bat', 'scripts/build-tray-exe.bat']) {
    assert.ok(names.includes(must), `未扫描到 ${must}，扫描逻辑可能失效`);
  }
  assert.ok(chcpFiles.length >= 3, `只找到 ${chcpFiles.length} 个含 chcp 65001 的 .bat`);
});

test('含 chcp 65001 的 .bat 必须是纯 ASCII（否则 cmd 行游标错位 → 触发 AT 命令报错）', () => {
  const offenders = chcpFiles
    .filter((f) => f.nonAscii.length > 0)
    .map((f) => `${f.rel}\n      ` + f.nonAscii.join('\n      '));

  assert.strictEqual(
    offenders.length, 0,
    '以下 .bat 含非 ASCII 字符，会触发 "The AT command has been deprecated"。\n' +
    '请改成 ASCII，并把中文提示交给 Node 端打印：\n    ' + offenders.join('\n    ')
  );
});

test('这些 .bat 不得带 UTF-8 BOM（cmd.exe 不认 BOM，会让 @echo off 失效）', () => {
  const withBom = chcpFiles.filter((f) => f.hasBom).map((f) => f.rel);
  assert.deepStrictEqual(withBom, [], 'BOM 会被 cmd 当作命令的一部分，输出 锘緻echo off');
});

test('.bat 必须使用 CRLF 换行（LF-only 会让 if (...) 括号块解析异常）', () => {
  const lfOnly = batFiles.filter((f) => !f.pureCrlf).map((f) => f.rel);
  assert.deepStrictEqual(lfOnly, [], '请把这些 .bat 转成 CRLF 换行');
});
