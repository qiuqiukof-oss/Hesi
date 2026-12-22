/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Hesi — 新手引导（Onboarding）v4
// 1) 左栏「新手指南」按钮 → 弹出菜单：🚀 快速引导 / 🔍 深度游（均启动气泡指引）
// 2) 首次启动（localStorage 未标记）自动播放「快速引导」气泡（coach marks）
//    锚定关键点（含刷新CLI/安装Agent/AI讨论⭐/全局工作空间⭐/附件），可下一步 / 跳过 / Esc 关闭
// 3) 深度游：额外 3 个「藏得最深」的能力气泡（右侧工作台面板 / 语音 / 自定义CSS），由菜单手动触发
// 4) 气泡末步提供「📖 完整介绍」链接 → 打开 /onboarding-guide.html（占位页，后续替换）
//    气泡时机策略（A+B 混合）：
//      - B：聊天相关步骤（⭐AI讨论 / 📎附件）自动开 #chat-drawer，讲完自动关回
//      - A：目标不可见且无面板关联 → 静默跳过该步
//      - 方位偏好 prefer：欢迎页/Agent 步骤气泡置上方，避免遮挡下方卡片
// 命名空间：localStorage['hesi_onboarding_v2']（v2 版本号，旧 v1 用户重新看）
// 对外暴露：window.QCLI.Onboarding.startTour() / startDeepTour()
// ============================================================
import { getSeen, setSeen } from './onboarding-state.js';

(function () {
  'use strict';

  /**
   * 左栏「新手指南」按钮 → 弹出菜单：🚀 快速引导 / 🔍 深度游
   * 两者均启动气泡指引（coach marks），不再打开独立网页。
   */
  let tourActive = false; // 防重入：避免重复触发（首跑自动 + 手动 / 连点菜单）导致双实例互相遮挡

  function bindGuideButton() {
    const btn = document.getElementById('onboarding-guide-btn');
    if (!btn) return;
    let menu = null;

    function closeMenu() {
      if (menu) { menu.remove(); menu = null; }
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick, true);
    }
    function onDocClick(e) {
      if (menu && e.target !== btn && !btn.contains(e.target) && !menu.contains(e.target)) {
        closeMenu();
      }
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menu) { closeMenu(); return; }
      menu = document.createElement('div');
      menu.className = 'og-menu';
      menu.setAttribute('role', 'menu');
      menu.innerHTML =
        '<button type="button" class="og-menu-item" role="menuitem" data-act="quick">🚀 快速引导</button>' +
        '<button type="button" class="og-menu-item" role="menuitem" data-act="deep">🔍 深度游（藏得最深的功能）</button>';
      document.body.appendChild(menu);
      const r = btn.getBoundingClientRect();
      menu.style.top = (r.bottom + 6) + 'px';
      menu.style.left = Math.max(8, r.left) + 'px';
      menu.querySelector('[data-act="quick"]').addEventListener('click', () => { closeMenu(); startTour(); });
      menu.querySelector('[data-act="deep"]').addEventListener('click', () => { closeMenu(); startDeepTour(); });
      btn.setAttribute('aria-expanded', 'true');
      setTimeout(() => document.addEventListener('click', onDocClick, true), 0);
    });
  }

  /**
   * 气泡步骤定义（按出现顺序）—— v2: 新增刷新CLI / 安装Agent / AI讨论(着重)
   *  panel: 'chat' 表示该步骤目标在聊天抽屉内，需先开抽屉
   *  prefer: 首选气泡方位（'up'|'down'|'left'|'right'），空间足够则优先用
   *  align: 水平对齐方式（'center'|'start'|'end'），默认 'center'
   *        'start'=气泡左边缘对齐目标左边缘（适合宽目标如 discuss-bar）
   *  offset: { x, y } 像素偏移（正=右/下，负=左/上），用于微调气泡最终位置
   *  highlightTarget: 高亮框精确指向的子元素 ID（默认用 target 本身；宽目标如 discuss-bar 可指定内部按钮）
   */
  const STEPS = [
    {
      target: 'onboarding-guide-btn',
      title: '🚀 新手指南',
      text: '点这里重播新手引导（快速引导 / 深度游）。想看图文版，气泡最后一步有「📖 完整介绍」入口。',
    },
    {
      target: 'preset-selector',
      title: '🎭 先选个预设',
      text: '选择运行环境（Node / Python /Go 等），让 Hesi 知道用哪个环境执行你的命令。',
    },
    {
      target: 'discuss-bar',
      title: '⭐ AI 讨论（核心功能）',
      text: '开启后，你的指令会由 AI 与所选 CLI Agent 按回合协作讨论，过程实时可见。这是 Hesi 最强大的功能之一——多智能体圆桌辩论，比你单聊 AI 强十倍。',
      highlight: true,
      panel: 'chat',
      prefer: 'down',  // 气泡在 discuss-bar 上方（箭头向下指）
      align: 'start',  // 气泡左对齐 🤝 开关
      highlightTarget: 'discuss-switch',  // 高亮框只圈🤝开关本身
      offset: { x: 0, y: 68 },  // AI讨论：气泡下移 68px
    },
    {
      target: 'plan-switch',
      title: '⚡ 自动执行（v0.7 协作工作流）',
      text: '同时勾选 🤝 AI讨论 + ⚡ 自动执行 = 全自动协作工作流。<br>AI 助手 + CLI Agent 先讨论再制定方案、实施、审核、交付——一条指令从头跑到底。<br>单独勾选 ⚡ 则不走讨论，直接拆解执行。',
      highlight: true,
      panel: 'chat',
      prefer: 'down',
      align: 'start',
      offset: { x: -30, y: 30 },  // 自动执行：在 y:-38 基础上再下移 68px（净 +30）
      highlightTarget: 'plan-switch',
    },
    {
      target: 'category-chips',
      title: '💬 对话模式（新增）',
      text: '选「日常开发 / 写作 / 研究」等模式，Hesi 会自动切换 AI 的行为风格与可用工具集，让每次对话都更对口。点这里展开选择，还能细分具体场景。',
      panel: 'chat',
      highlight: true,
      highlightTarget: 'category-chips',
      prefer: 'up',   // 气泡放 mode-pill 下方（聊天区方向），箭头朝上指 pill
      align: 'start',
      offset: { x: 0, y: 48 },  // 对话模式：气泡下移 48px
    },
    {
      target: 'llm-plaza-btn',
      title: '🤖 接入你的大模型（必做）',
      text: 'Hesi 的所有 AI 能力都依赖一个大模型。点侧栏的「模型服务」🤖：<br>• 云端：选 OpenAI / Anthropic，粘贴 API Key；<br>• 本地：选「OpenAI 兼容」，Base URL 填 http://localhost:11434/v1（Ollama），Key 留空；<br>• 或设环境变量 OPENAI_API_KEY / ANTHROPIC_API_KEY，连界面都不用填。<br>Key 只存在本机，绝不外传。',
      highlight: true,
      prefer: 'right',   // 侧栏在左 → 气泡放右侧主内容区，箭头朝左指向按钮
      align: 'start',
      offset: { x: 0, y: 0 },
    },
    {
      target: 'chat-attach-btn',
      title: '📎 发附件给 AI',
      text: '点对话框的 📎 发图片、视频或代码文件，AI 真能「看懂」图、读取文件内容。',
      panel: 'chat',
      prefer: 'down',  // 气泡在📎上方、箭头向下精确指向按钮（'down'=箭头朝下=气泡在目标上方）
      offset: { x: 0, y: -8 },  // 气泡略上提使箭头更贴近📎（仅影响气泡，蓝色高亮框始终钉死在按钮上）
    },
    {
      target: 'discover-btn',
      title: '⟳ 刷新 CLI 列表',
      text: '装了新命令行工具后点这里，Hesi 会重新扫描 PATH 并自动发现新工具。',
    },
    {
      target: 'sidebar-tools-grid',
      title: '🔧 发现工具',
      text: '插件广场 / WB广场 / 工具箱都在这里，按需求扩展 Hesi 的能力。',
    },
    {
      target: 'workspace-dir-btn',
      title: '📂 全局工作空间（核心功能）',
      text: '这里统一设置终端和 AI 的默认工作目录。选对项目文件夹后，新终端和 AI 执行命令都会在这个目录下运行，不用每次手动 cd。',
      highlight: true,
      prefer: 'down',  // 气泡在按钮上方，箭头向下
      offset: { x: 0, y: 98 },  // 全局工作空间：气泡下移 98px（仅影响气泡，高亮框钉死按钮上）
    },
    {
      target: 'welcome-agent-install',
      title: '🤖 安装 AI Agent',
      text: '在欢迎页可以一键安装预置的 AI Agent（如 OpenCode），让专业 Agent 替你干活。',
      prefer: 'down', // 气泡置上方（'down'=箭头朝下=气泡在目标上方），避免遮挡下方安装卡片/说明
      offset: { x: 0, y: -12 }, // 气泡略上提贴近按钮
    },
    {
      target: 'add-cli-btn',
      title: '+ 接入你的工具',
      text: '需要时把自定义命令行工具接入 Hesi，让它帮你跑和管理更多东西。',
      offset: { x: 0, y: -41 },  // 上移33px（仅影响气泡，高亮框钉死按钮上）
    },
  ];

  /**
   * 深度游气泡：藏得最深的 3 个能力，由「新手指南 → 🔍 深度游」手动触发，不进首跑引导。
   */
  const DEEP_STEPS = [
    {
      target: 'right-panel',
      title: '📊 右侧工作台（多面板）',
      text: '右侧栏是 Hesi 的「工作台」，可切换仪表盘、终端、浏览器、文件管理、进程监控等十多个功能面板。很多新用户都没注意到这块宝藏。',
      prefer: 'left',
      offset: { x: -12, y: 0 },
    },
    {
      target: 'personalization-btn',
      title: '⚙️ 个性化设置',
      text: '点聊天面板 header 的 👤 打开个性化设置：自定义昵称、AI 人格、界面主题（亮/暗/自动）、语言、字体大小等。让 Hesi 变成真正属于你的 AI 工作台。',
      highlight: true,
      panel: 'chat',
      prefer: 'up',   // 气泡在按钮下方，箭头朝上
      align: 'end',   // 按钮靠右 → 气泡右对齐
      offset: { x: 0, y: 68 },  // 个性化设置：气泡下移 68px
    },
    {
      target: 'voice-input-btn',
      title: '🎤 语音输入 / 🔊 语音播报',
      text: '点 🎤 用麦克风说话，实时转文字发给 AI，免打字；点状态栏的 🔇 可开启语音播报，AI 回复时自动朗读。AI 设置里能调发音人、语速、音高。',
      prefer: 'up',
      offset: { x: -10, y: -51 },  // 再上移10px（累计-51）
    },
    {
      target: 'custom-css-btn',
      title: '🖌️ 自定义 CSS',
      text: '点 🖌️ 打开自定义 CSS 编辑器，可改主题色、圆角、字体，打造你的专属 Hesi。写错也不怕，Reset 一键还原。',
      prefer: 'up',
      offset: { x: 0, y: -66 },  // 再上移25px（累计-66）
    },
  ];

  function markDone() {
    setSeen(true);
  }

  function hasSeen() {
    return getSeen();
  }

  /**
   * 目标是否真正可用（可见 + 在视口内 + 非 display:none 祖先）
   */
  function isElementUsable(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const inViewport = r.left < window.innerWidth && r.right > 0 && r.top < window.innerHeight && r.bottom > 0;
    if (!inViewport) return false;
    // display:none 祖先 → offsetParent 为 null（fixed 元素例外，本场景无）
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    return true;
  }

  /** 等待目标可见（处理抽屉开启动画），超时返回 false */
  function waitForVisible(el, timeout = 900) {
    return new Promise((resolve) => {
      if (isElementUsable(el)) return resolve(true);
      const start = Date.now();
      (function poll() {
        if (isElementUsable(el)) return resolve(true);
        if (Date.now() - start > timeout) return resolve(false);
        setTimeout(poll, 60);
      })();
    });
  }

  /** 等待元素 CSS transition / animation 稳定（监听 transitionend 或超时兜底）
   *  用途：打开聊天抽屉后必须等滑入动画结束再读坐标，否则 getBoundingClientRect
   *       返回动画中途的中间值 → 气泡偏移（实测 dy≈88px~200px+ 视觉脱节） */
  function waitForSettled(el, timeout = 700) {
    return new Promise((resolve) => {
      const done = () => resolve(true);
      el.addEventListener('transitionend', done, { once: true });
      // 兜底：若元素无 transition 或 transitionend 未触发（如 display:none→block 无动画）
      setTimeout(() => { el.removeEventListener('transitionend', done); resolve(true); }, timeout);
    });
  }

  /** 确保聊天抽屉打开（B 方案） */
  function ensureChatOpen() {
    const drawer = document.getElementById('chat-drawer');
    if (drawer && !isElementUsable(drawer)) {
      const Q = window.QCLI || {};
      if (Q.ChatUI && typeof Q.ChatUI.toggleChat === 'function') Q.ChatUI.toggleChat();
    }
  }

  /** 确保聊天抽屉关闭（讲完聊天步骤后关回，避免遮挡后续步骤） */
  function ensureChatClose() {
    const drawer = document.getElementById('chat-drawer');
    if (drawer && isElementUsable(drawer)) {
      const Q = window.QCLI || {};
      if (Q.ChatUI && typeof Q.ChatUI.toggleChat === 'function') Q.ChatUI.toggleChat();
    }
  }

  /**
   * 单步气泡：高亮目标 + 卡片 + 箭头
   * 改进定位：优先 prefer 方位，否则自动选择最佳方位（上/下/左/右），增加箭头指向目标
   * align: 水平对齐（'center'|'start'|'end'），影响 left/right 方位的气泡位置
   * offset: { x, y } 像素偏移（正=右/下，负=左/上），在边界钳位前应用
   */
  function buildBubble(step, onNext, onSkip, prefer, align, offset, isLast) {
    const el = document.getElementById(step.target);
    if (!el) return null;

    const rect0 = el.getBoundingClientRect();
    // 目标可能尚未布局完成（尺寸为 0）→ 视为不可见，气泡居中屏幕、不高亮
    const visible = rect0.width > 0 && rect0.height > 0;
    const rect = visible
      ? rect0
      : { left: window.innerWidth / 2, top: window.innerHeight / 2, right: window.innerWidth / 2, bottom: window.innerHeight / 2, width: 0, height: 0 };

    const overlay = document.createElement('div');
    overlay.className = 'og-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '新手引导：' + step.title);

    // ── 高亮框：仅当目标可见时紧贴目标 ──
    if (visible) {
      // 如果指定了 highlightTarget，用子元素做高亮（更精准）
      const hlEl = step.highlightTarget
        ? document.getElementById(step.highlightTarget)
        : el;
      const hlRect = hlEl ? hlEl.getBoundingClientRect() : rect;
      const hlVisible = hlEl && hlRect.width > 0 && hlRect.height > 0;
      if (hlVisible) {
        const pad = 6;
        const hl = document.createElement('div');
        hl.className = 'og-highlight' + (step.highlight ? ' og-highlight-star' : '');
        hl.style.left = (hlRect.left - pad) + 'px';
        hl.style.top = (hlRect.top - pad) + 'px';
        hl.style.width = (hlRect.width + pad * 2) + 'px';
        hl.style.height = (hlRect.height + pad * 2) + 'px';
        overlay.appendChild(hl);
      }
    }

    // ── 气泡卡片 ──
    const bubble = document.createElement('div');
    bubble.className = 'og-bubble' + (step.highlight ? ' og-bubble-star' : '');

    const starBadge = step.highlight ? '<div class="og-star-badge">⭐ 核心功能</div>' : '';

    bubble.innerHTML =
      // eslint-disable-next-line hesi/no-unsafe-html -- step.title/step.text/step.highlight 为 onboarding 步骤配置(开发者定义)，无用户输入
      '<h4>' + step.title + '</h4>' +
      starBadge +
      '<p>' + step.text + '</p>' +
      '<div class="og-actions">' +
      '  <button class="og-skip" type="button">跳过</button>' +
      '  <button class="og-next" type="button">下一步</button>' +
      '</div>';
    overlay.appendChild(bubble);

    // ── 末步「📖 完整介绍」链接（仅最后一步显示）──
    if (isLast) {
      const fullLink = document.createElement('button');
      fullLink.type = 'button';
      fullLink.className = 'og-full-link';
      fullLink.textContent = '📖 完整介绍';
      fullLink.title = '查看 Hesi 完整图文介绍（新标签页）';
      fullLink.addEventListener('click', () => window.open('/onboarding-guide.html', '_blank'));
      bubble.appendChild(fullLink);
    }

    // ── 智能定位：优先 prefer 方位，否则选空间最大的方位 ──
    // bh 预估：highlight 步骤文案可能很长（如 AI 设置），用宽松值避免误判空间不足
    const bw = 300, bh = step.highlight ? 320 : 160, gap = 12;

    const spaceBelow = window.innerHeight - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const spaceRight = window.innerWidth - rect.right - gap;
    const spaceLeft = rect.left - gap;

    let top, left, arrowDir; // arrowDir: 'up'|'down'|'left'|'right'

    // 在指定方位放置；空间不足返回 false
    function tryPlace(dir) {
      if (dir === 'up' && spaceBelow >= bh) {
        top = rect.bottom + gap;
        // 水平对齐：start=左对齐, end=右对齐, center=居中
        if (align === 'start') left = rect.left;
        else if (align === 'end') left = rect.right - bw;
        else left = rect.left + rect.width / 2 - bw / 2;
        arrowDir = 'up'; return true;
      }
      if (dir === 'down' && spaceAbove >= bh) {
        top = rect.top - gap - bh;
        if (align === 'start') left = rect.left;
        else if (align === 'end') left = rect.right - bw;
        else left = rect.left + rect.width / 2 - bw / 2;
        arrowDir = 'down'; return true;
      }
      if (dir === 'left' && spaceRight >= bw) {
        top = rect.top + rect.height / 2 - bh / 2;
        left = rect.right + gap;
        arrowDir = 'left'; return true;
      }
      if (dir === 'right' && spaceLeft >= bw) {
        top = rect.top + rect.height / 2 - bh / 2;
        left = rect.left - gap - bw;
        arrowDir = 'right'; return true;
      }
      return false;
    }

    let placed = false;
    if (prefer) placed = tryPlace(prefer);
    if (!placed) {
      placed = tryPlace('up') || tryPlace('down') || tryPlace('left') || tryPlace('right');
    }

    if (!placed) {
      // 兜底：居中屏幕
      top = window.innerHeight / 2 - bh / 2;
      left = window.innerWidth / 2 - bw / 2;
      arrowDir = 'up';
    }

    // ── 手动偏移（在边界钳位前应用）──
    if (offset) {
      if (offset.x) left += offset.x;
      if (offset.y) top += offset.y;
    }

    // 边界钳位
    top = Math.max(8, Math.min(top, window.innerHeight - bh - 8));
    left = Math.max(8, Math.min(left, window.innerWidth - bw - 8));
    bubble.style.top = top + 'px';
    bubble.style.left = left + 'px';

    // ── 箭头：作为气泡子元素，position:absolute 相对气泡定位 ──
    // 方向由 arrowDir 决定（控制三角朝向），精确位置在 append 后由 positionArrowOnTarget 锁定到目标锚点
    const arrow = document.createElement('div');
    arrow.className = 'og-arrow og-arrow-' + arrowDir;
    bubble.appendChild(arrow);

    bubble.querySelector('.og-next').addEventListener('click', onNext);
    bubble.querySelector('.og-skip').addEventListener('click', onSkip);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) onSkip();
    });

    document.body.appendChild(overlay);

    // ── 箭头锁定目标锚点（修复：气泡可经 offset 平移，箭头必须精确指向目标中心）──
    positionArrowOnTarget(arrow, bubble, step, el, arrowDir);
    return overlay;
  }

  /**
   * 箭头锁定目标：按 arrowDir 把箭头按在气泡「朝向目标」的那条边上，
   * 水平/垂直位置对准目标锚点中心。即使气泡因 offset 平移，箭头尖端仍精确指向目标。
   * @param {HTMLElement} arrow   箭头元素（气泡子元素，position:absolute）
   * @param {HTMLElement} bubble  气泡卡片
   * @param {object} step         当前步骤配置（取 highlightTarget 作为更精准锚点）
   * @param {HTMLElement} el      原始目标元素
   * @param {string} arrowDir     'up'|'down'|'left'|'right'
   */
  function positionArrowOnTarget(arrow, bubble, step, el, arrowDir) {
    const bubbleRect = bubble.getBoundingClientRect();
    if (!bubbleRect.width) return; // 尚未布局，放弃（兜底居中已生效）
    // 锚点：优先用 highlightTarget（更精准的高亮框），否则用原始目标
    const anchorEl = (step.highlightTarget && document.getElementById(step.highlightTarget)) || el;
    const a = anchorEl.getBoundingClientRect();
    const ax = a.left + a.width / 2;   // 目标中心 x
    const ay = a.top + a.height / 2;   // 目标中心 y
    const ARROW = 10;                  // 箭头容器尺寸（与 CSS 一致）
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    // 清旧定位，避免与上一次叠加
    arrow.style.top = arrow.style.bottom = arrow.style.left = arrow.style.right = '';
    if (arrowDir === 'down') {
      // 气泡在目标上方 → 箭头在气泡底边、朝下指目标；水平对准目标中心
      arrow.style.left = clamp(ax - bubbleRect.left - ARROW / 2, 10, bubbleRect.width - ARROW - 10) + 'px';
      arrow.style.bottom = '-5px';
    } else if (arrowDir === 'up') {
      // 气泡在目标下方 → 箭头在气泡顶边、朝上指目标
      arrow.style.left = clamp(ax - bubbleRect.left - ARROW / 2, 10, bubbleRect.width - ARROW - 10) + 'px';
      arrow.style.top = '-5px';
    } else if (arrowDir === 'left') {
      // 气泡在目标右侧 → 箭头在气泡左边、朝左指目标；垂直对准目标中心
      arrow.style.top = clamp(ay - bubbleRect.top - ARROW / 2, 10, bubbleRect.height - ARROW - 10) + 'px';
      arrow.style.right = '-5px';
    } else {
      // arrowDir === 'right'：气泡在目标左侧 → 箭头在气泡右边、朝右指目标
      arrow.style.top = clamp(ay - bubbleRect.top - ARROW / 2, 10, bubbleRect.height - ARROW - 10) + 'px';
      arrow.style.left = '-5px';
    }
  }

  function runTour(steps) {
    if (tourActive) return; // 防重入：已有一个引导在播放则忽略本次，避免双实例互相遮挡
    tourActive = true;
    let i = 0;
    let current = null;

    function cleanup() {
      if (current && current.parentNode) current.parentNode.removeChild(current);
      current = null;
      document.removeEventListener('keydown', onKey);
      tourActive = false; // 释放锁
      // 中途退出也确保聊天抽屉关回，不残留遮挡
      ensureChatClose();
    }
    function onKey(e) {
      if (e.key === 'Escape') { finish(); return; }
      if (e.key === 'Enter') {
        // 焦点在表单输入控件时不拦截 Enter，避免引导进行中误推进
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
        next();
      }
    }
    async function next() {
      if (current) { current.remove(); current = null; }
      if (i >= steps.length) { finish(); return; }
      const step = steps[i];
      const isLast = (i === steps.length - 1);

      // ── 面板协同（B 方案）──
      if (step.panel === 'chat') {
        // #chat-drawer(z-index:6) 天然在 #welcome-overlay(z-index:5) 之上，无需隐藏欢迎页
        ensureChatOpen();
        // 等待聊天抽屉滑入动画结束，避免在动画中途读坐标导致气泡偏移
        const drawer = document.getElementById('chat-drawer');
        if (drawer) await waitForSettled(drawer);
        const ok = await waitForVisible(document.getElementById(step.target), 900);
        if (!ok) {
          // 开不了抽屉（异常）→ A 降级静默跳过
          i++; next(); return;
        }
      } else {
        // 非 chat 步：若上一步是 chat 步，进入前关回抽屉
        const prev = steps[i - 1];
        if (prev && prev.panel === 'chat') { ensureChatClose(); }
      }

      const overlay = buildBubble(step, next, finish, step.prefer, step.align, step.offset, isLast);
      if (!overlay) { i++; next(); return; }
      current = overlay;
      i++;
      // 最后一步把「下一步」改为「完成」
      if (isLast) {
        const nb = overlay.querySelector('.og-next');
        if (nb) nb.textContent = '完成 ✓';
      }
    }
    function finish() {
      cleanup();
      markDone();
    }

    document.addEventListener('keydown', onKey);
    next();
  }

  function startTour() { runTour(STEPS); }
  function startDeepTour() { runTour(DEEP_STEPS); }

  // 对外暴露，供其他模块或控制台触发引导
  window.QCLI = window.QCLI || {};
  window.QCLI.Onboarding = { startTour: startTour, startDeepTour: startDeepTour };

  function initOnboarding() {
    bindGuideButton();
    if (hasSeen()) return;
    // 延迟挂载，确保 DOM 完全就绪（包括懒加载的右面板）
    setTimeout(startTour, 800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOnboarding);
  } else {
    initOnboarding();
  }
})();
