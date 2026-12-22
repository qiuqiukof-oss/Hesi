// 工作区实时同步 WS 客户端（P4）
// 复用主服务同一 WebSocket（与 agent/terminal/mesh 同连接），消息以 wsync: 前缀区分。
// 仅做订阅/广播中继；接收端据此重新拉取内容（last-write-wins，由 REST 取最新）。
(function () {
  'use strict';
  let ws = null;
  let queue = [];
  const handlers = {}; // channel -> fn(updateMsg)

  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host;
  }

  function ensure() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return ws;
    try { ws = new WebSocket(wsUrl()); } catch { return null; }
    ws.onopen = function () {
      queue.forEach(function (m) { try { ws.send(m); } catch {} });
      queue = [];
      // 断线重连后，服务端 WorkspaceHub.removeClient 已清掉本端订阅；
      // 必须把所有活跃 channel 重放 subscribe，否则实时协作静默失效。
      Object.keys(handlers).forEach(function (ch) {
        try { ws.send(JSON.stringify({ type: 'wsync:subscribe', channel: ch })); } catch {}
      });
    };
    ws.onmessage = function (e) {
      try {
        const m = JSON.parse(e.data);
        if (m.type === 'wsync:update' && handlers[m.channel]) handlers[m.channel](m);
      } catch { /* ignore malformed */ }
    };
    ws.onclose = function () { ws = null; setTimeout(ensure, 1500); };
    ws.onerror = function () { try { ws.close(); } catch {} };
    return ws;
  }

  function send(obj) {
    const s = ensure();
    const j = JSON.stringify(obj);
    if (s && s.readyState === WebSocket.OPEN) { try { s.send(j); } catch {} }
    else queue.push(j);
  }

  window.Wsync = {
    subscribe: function (channel, fn) {
      handlers[channel] = fn;
      send({ type: 'wsync:subscribe', channel: channel });
    },
    unsubscribe: function (channel) {
      delete handlers[channel];
      send({ type: 'wsync:unsubscribe', channel: channel });
    },
    publish: function (channel, hint) {
      send({ type: 'wsync:update', channel: channel, hint: hint == null ? null : hint });
    },
  };
})();
