'use strict';

// Windows 命令输出字节解码单测（覆盖真实 GBK 字节 → UTF-8 还原）。
// 通过覆盖 process.platform 模拟 Windows 行为；非 Windows 平台走原路径，
// 故每项 Windows 用例前设 win32、后还原，避免污染其它测试。

const test = require('node:test');
const assert = require('node:assert');

const { decodeCommandOutput, isStrictUtf8, gbkDecode } = require('../lib/terminal-encoding');

// 渲染.glb 的真实 GBK 字节（Python 正向验证：'渲染'.encode('gbk') => e4 d6 c8 be）
const GBK_RENDER = Buffer.from([0xe4, 0xd6, 0xc8, 0xbe, 0x2e, 0x67, 0x6c, 0x62]);

function withWin32(fn) {
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    return fn();
  } finally {
    if (orig) Object.defineProperty(process, 'platform', orig);
    else delete process.platform;
  }
}

test('gbkDecode 还原真实 GBK 字节为 渲染.glb', () => {
  withWin32(() => {
    assert.strictEqual(gbkDecode(GBK_RENDER), '渲染.glb');
  });
});

test('decodeCommandOutput(auto)：真实 GBK 字节还原为 渲染.glb', () => {
  withWin32(() => {
    assert.strictEqual(decodeCommandOutput(GBK_RENDER), '渲染.glb');
  });
});

test('decodeCommandOutput：纯 ASCII 不误伤', () => {
  withWin32(() => {
    assert.strictEqual(decodeCommandOutput(Buffer.from('hello world')), 'hello world');
  });
});

test('decodeCommandOutput：合法 UTF-8 中文直过（不二次破坏）', () => {
  withWin32(() => {
    assert.strictEqual(decodeCommandOutput(Buffer.from('中文目录', 'utf8')), '中文目录');
  });
});

test('decodeCommandOutput(gbk 模式)：强制按 GBK 还原', () => {
  withWin32(() => {
    process.env.HESI_TERMINAL_DECODE = 'gbk';
    try {
      assert.strictEqual(decodeCommandOutput(GBK_RENDER), '渲染.glb');
    } finally {
      delete process.env.HESI_TERMINAL_DECODE;
    }
  });
});

test('decodeCommandOutput(off 开关)：原样退回 UTF-8 误解串，不崩溃', () => {
  withWin32(() => {
    process.env.HESI_TERMINAL_DECODE = 'off';
    try {
      const out = decodeCommandOutput(GBK_RENDER);
      // 退回串不可能是正确的 渲染.glb（原字节已被 UTF-8 误解）
      assert.notStrictEqual(out, '渲染.glb');
      assert.ok(out.includes('�') || out.length > 0);
    } finally {
      delete process.env.HESI_TERMINAL_DECODE;
    }
  });
});

test('decodeCommandOutput：非 Windows 平台零影响（原样 UTF-8）', () => {
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  try {
    assert.strictEqual(decodeCommandOutput(GBK_RENDER), GBK_RENDER.toString('utf8'));
  } finally {
    if (orig) Object.defineProperty(process, 'platform', orig);
    else delete process.platform;
  }
});

test('isStrictUtf8：合法 UTF-8 判定为真', () => {
  assert.strictEqual(isStrictUtf8(Buffer.from('中文目录', 'utf8')), true);
});

test('isStrictUtf8：真实 GBK 字节判定为假（含 U+FFFD）', () => {
  assert.strictEqual(isStrictUtf8(GBK_RENDER), false);
});
