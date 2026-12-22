// inject-narrate.mjs — 给 HTML 幻灯片 deck 注入 TTS 旁白朗读模块
//
// 用法:
//   node inject-narrate.mjs <index.html 路径> [--out <输出路径>] [--json <narration.json>]
//
//   --out   默认覆盖原文件(自动备份 index.orig.html);可指定输出路径
//   --json  narration 映射文件(JSON 对象: {"slideKey": "旁白文案", ...});
//           不传则使用下方内置 NARRATION(示例文案)
//
// 流程:备份原文件 -> 幂等移除旧模块 -> 注入新模块 -> 导出 narration-copy.md
// 关键点:
//   - 页序从 <script id="deck-view-model"> 的 slides 数组自动解析
//   - swiss-slide-change 由 deck 用裸 dispatchEvent() 派发(= window 级别),
//     模块必须监听 window.addEventListener,监听 document 收不到
//   - 默认语音优先中文男声 Yunjian -> Yunyang -> Kangkang,语速 1.25
//   - Online (Natural) 神经语音在无音频输出(headless/CDP)环境下可能挂起
//     不触发 onend,模块内置 90s watchdog 强制翻页兜底
//   - 验证:node verify-inject.mjs <index.html> 检查注入完整性
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const htmlIdx = args.findIndex(a => !a.startsWith('--'));
const HTML = htmlIdx >= 0 ? path.resolve(args[htmlIdx]) : path.resolve('index.html');
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : HTML;
const jsonIdx = args.indexOf('--json');
const JSON_PATH = jsonIdx >= 0 && args[jsonIdx + 1] ? path.resolve(args[jsonIdx + 1]) : null;

// ---------------------------------------------------------------- narration copy
// 占位示例:Hesi 15 页旁白。正式使用请改文案或传 --json,不要带长文案占位。
const NARRATION = JSON_PATH
  ? JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'))
  : {
      theme01_page001: 'Hesi 合思——装在电脑里的企业 AI 中枢。AI 助手、多维表格、通讯、自动化，一个页面全部搞定。本地优先，数据不出门，不用养 IT。',
      theme01_page002: '这是一个占位文案，请使用 --json 提供实际旁白映射。',
    };

// ---------------------------------------------------------------- injected module
const MODULE = `
<script id="hesi-narrate" data-narrate-v="1">
(function () {
  'use strict';
  if (!('speechSynthesis' in window)) return;

  var NARR = '${JSON.stringify(NARRATION)}';
  var MAP = {};
  try { MAP = JSON.parse(NARR); } catch (e) {}
  var ORDER = [];
  try {
    var vmEl = document.getElementById('deck-view-model');
    if (vmEl) {
      var vm = JSON.parse(vmEl.textContent);
      if (vm && vm.slides) ORDER = vm.slides.map(function (s) { return s.key || s.layout || ''; });
    }
  } catch (e) {}
  var total = ORDER.length || 15;

  var token = 0;          // epoch token: cancels stale onerror/onend
  var runState = 'idle';  // idle | speaking | paused
  var zhVoice = null;
  var curIndex = 0;
  var advanceTimer = null;
  var watchTimer = null;  // watchdog: force-advance if utterance hangs

  // ---- voice pick: prefer zh-CN Yunjian (male), fallback male neural, then any zh-CN
  function pickVoice() {
    var vs = window.speechSynthesis.getVoices();
    var zh = vs.filter(function (v) { return /^zh(-|_)?CN/i.test(v.lang); });
    var byName = function (rx) { return zh.find(function (v) { return rx.test(v.name); }); };
    zhVoice =
      byName(/yunjian/i) ||                        // 云健 (preferred male)
      byName(/yunyang/i) ||                        // 云扬 (male neural fallback)
      byName(/kangkang/i) ||                       // 小康 (local male)
      byName(/xiaoxiao|xiaoyi|xiaobei|yunxi|huihui|yaoyao|neural/i) ||
      zh[0] || null;
  }
  if ('onvoiceschanged' in window.speechSynthesis) window.speechSynthesis.onvoiceschanged = pickVoice;
  pickVoice();
  if (!window.speechSynthesis.getVoices().length) setTimeout(pickVoice, 300);

  function currentIndex() {
    if (typeof window.__currentSlideIndex === 'number') return window.__currentSlideIndex;
    return curIndex;
  }
  function slideKey(idx) {
    if (ORDER[idx]) return ORDER[idx];
    var slides = document.querySelectorAll('#deck .slide, #root .slide');
    var el = slides[idx];
    return (el && (el.dataset.layout || el.dataset.vmLayout)) || '';
  }
  function narrateFor(idx) {
    var k = slideKey(idx);
    if (MAP[k]) return MAP[k];
    var fallback = Object.values(MAP)[idx];
    return fallback || '';
  }

  function textFor(idx) { return narrateFor(idx); }

  // ---- speak one slide
  function speak(idx) {
    if (runState === 'idle') return;
    curIndex = idx;
    var t = token;            // capture current epoch
    var txt = textFor(idx);
    try { window.speechSynthesis.cancel(); } catch (e) {}
    clearTimeout(advanceTimer); advanceTimer = null;
    clearTimeout(watchTimer); watchTimer = null;
    if (!txt) { scheduleAdvance(idx); return; }
    var u = new SpeechSynthesisUtterance(txt);
    u.lang = 'zh-CN';
    u.rate = 1.25;      // user preference: default 1.25x
    u.pitch = 1.0;
    if (zhVoice) u.voice = zhVoice;
    u.onend = function () { if (t !== token) return; clearTimeout(watchTimer); watchTimer = null; scheduleAdvance(idx); };
    u.onerror = function (ev) { if (t !== token) return; clearTimeout(watchTimer); watchTimer = null; if (ev && ev.error === 'interrupted') return; scheduleAdvance(idx); };
    // watchdog: Online (Natural) voices can hang without onend in headless/no-audio
    // environments; longest narration ~25s at 1.25x, 90s cap is generous and safe.
    watchTimer = setTimeout(function () {
      watchTimer = null;
      if (t !== token || runState !== 'speaking') return;
      try { window.speechSynthesis.cancel(); } catch (e) {}
      scheduleAdvance(idx);
    }, 90000);
    try { window.speechSynthesis.speak(u); runState = 'speaking'; } catch (e) { clearTimeout(watchTimer); watchTimer = null; scheduleAdvance(idx); }
    updateBar();
  }

  // ---- auto-advance after narration (350ms easing gap)
  function scheduleAdvance(idx) {
    if (runState === 'idle') return;
    var nxt = idx + 1;
    if (nxt >= total) { stop(true); return; }
    advanceTimer = setTimeout(function () {
      advanceTimer = null;
      if (typeof window.go === 'function') {
        try { window.go(nxt, { animate: true }); }
        catch (e) { if (runState !== 'idle') speak(nxt); }
      } else { speak(nxt); }
    }, 350);
  }

  // ---- stop / pause / resume
  function stop(force) {
    token++;                     // invalidate pending callbacks
    runState = 'idle';
    clearTimeout(advanceTimer); advanceTimer = null;
    try { window.speechSynthesis.cancel(); } catch (e) {}
    if (!force && typeof window.__exitPresentMode === 'function') {
      try { window.__exitPresentMode(); } catch (e) {}
    }
    updateBar();
  }
  function pause() {
    if (runState !== 'speaking') return;
    runState = 'paused';
    try { window.speechSynthesis.pause(); } catch (e) {}
    updateBar();
  }
  function resume() {
    if (runState !== 'paused') return;
    runState = 'speaking';
    try { window.speechSynthesis.resume(); } catch (e) {}
    updateBar();
  }
  function start() {
    token++;
    runState = 'speaking';
    if (typeof window.__enterPresentMode === 'function') {
      try { window.__enterPresentMode(); } catch (e) {}
    }
    curIndex = currentIndex();
    speak(curIndex);
  }

  // ---- deck already dives slide changes: speak the new slide live
  // NOTE: deck dispatches via bare dispatchEvent() = window.dispatchEvent,
  //       and deck's own listeners use window.addEventListener — must listen on window too.
  window.addEventListener('swiss-slide-change', function (e) {
    var d = e.detail || {};
    var idx = typeof d.index === 'number' ? d.index : currentIndex();
    if (runState === 'speaking' && idx !== curIndex) speak(idx);
  });

  // ---- UI: floating control bar
  var bar = document.createElement('div');
  bar.id = 'hesi-narrate-bar';
  bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99999;display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;background:rgba(15,18,28,.82);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.12);box-shadow:0 6px 24px rgba(0,0,0,.35);font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#eef1ff;user-select:none;';
  function mkBtn(label, act) {
    var b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'min-width:56px;padding:6px 12px;border:0;border-radius:999px;cursor:pointer;font-size:13px;font-weight:600;background:#5b7cfa;color:#fff;transition:filter .15s;';
    b.addEventListener('mouseenter', function () { b.style.filter = 'brightness(1.15)'; });
    b.addEventListener('mouseleave', function () { b.style.filter = 'none'; });
    b.addEventListener('click', act);
    return b;
  }
  var btnPlay = mkBtn('▶ 解说', start);
  var btnPause = mkBtn('⏸ 暂停', pause);
  var btnStop = mkBtn('⏹ 停止', function () { stop(false); });
  var prog = document.createElement('span');
  prog.style.cssText = 'font-size:12px;color:#aab2d8;margin:0 4px;min-width:58px;text-align:center;';
  bar.appendChild(btnPlay);
  bar.appendChild(btnPause);
  bar.appendChild(btnStop);
  bar.appendChild(prog);
  document.body.appendChild(bar);

  function updateBar() {
    var i = currentIndex() + 1;
    prog.textContent = i + ' / ' + total;
    if (runState === 'speaking') { btnPlay.textContent = '▶ 解说'; btnPlay.style.opacity = '.55'; btnPlay.disabled = true; }
    else { btnPlay.textContent = '▶ 解说'; btnPlay.style.opacity = '1'; btnPlay.disabled = false; }
    if (runState === 'idle') { btnPause.textContent = '⏸ 暂停'; btnPause.disabled = true; btnPause.style.opacity = '.4'; }
    else { btnPause.disabled = false; btnPause.style.opacity = '1'; btnPause.textContent = runState === 'paused' ? '▶ 继续' : '⏸ 暂停'; }
  }
  document.addEventListener('swiss-slide-change', updateBar);
  window.addEventListener('swiss-slide-change', updateBar);
  updateBar();
  window.__hesiNarrate = { start: start, pause: pause, resume: resume, stop: stop, index: currentIndex, state: function () { return runState; } };

  // safety: kill speech when page hides
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && runState === 'speaking') pause();
  });
})();
</script>`;

// ---------------------------------------------------------------- write narration copy
const dir = path.dirname(OUT);
const MD = `# 幻灯片 AI 解说旁白（自动生成）

> 由 inject-narrate.mjs 生成。每页文案与幻灯片内容逐字对照，TTS 按页朗读，讲完自动翻页。
> 修改文案后重新运行注入命令即可重新注入。

| 页 | 幻灯片 Key | 旁白文案 |
|----|-----------|---------|
${Object.entries(NARRATION).map(([k, v], i) => `| ${i + 1} | \`${k}\` | ${v} |`).join('\n')}
`;

fs.writeFileSync(path.join(dir, 'narration-copy.md'), MD, 'utf8');
console.log('narration-copy.md written ->', path.join(dir, 'narration-copy.md'));

// ---------------------------------------------------------------- inject into html
let html = fs.readFileSync(HTML, 'utf8');

// 备份(仅当目标与原始不同,或备份不存在)
const backup = path.join(dir, 'index.orig.html');
if (OUT === HTML) {
  if (!fs.existsSync(backup)) {
    fs.writeFileSync(backup, html, 'utf8');
    console.log('backup -> index.orig.html');
  }
}

const block = MODULE + '\n';
if (html.includes('id="hesi-narrate"')) {
  html = html.replace(/<script id="hesi-narrate"[\s\S]*?<\/script>\s*/g, '');
  console.log('removed previous narrate block');
}
if (!html.includes('</body>')) {
  console.error('FATAL: no </body> found');
  process.exit(1);
}
html = html.replace('</body>', block + '</body>');
fs.writeFileSync(OUT, html, 'utf8');
console.log('injected narrate module ->', OUT);
console.log('DONE');