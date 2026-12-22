#!/usr/bin/env bash
# ============================================================
# Hesi 一键拉起所有服务（Linux / WSL 测试用）
#
# 拉起内容：
#   1. server.js --with-mcp   —— 主服务（自动拉起 MCP 子进程 + CDP headless 浏览器）
#   2. kb-bridge              —— 知识库桥（默认启动，--no-kb 关闭）
#
# 用法：
#   ./scripts/start-all.sh              # 前台启动（Ctrl+C 全部优雅停止）
#   ./scripts/start-all.sh --daemon     # 后台启动（日志到 data/logs/，可用 stop 停止）
#   ./scripts/start-all.sh --no-kb      # 不启动 kb-bridge（默认会启动）
#   ./scripts/start-all.sh stop         # 停止后台模式拉起的所有服务
#   ./scripts/start-all.sh status       # 查看各服务状态
#   ./scripts/start-all.sh --install    # 自动 npm install（首次运行依赖缺失时）
#
# 环境要求：node >= 18（建议 20+），bash 4+
# ============================================================

set -euo pipefail

# ── 定位项目根（脚本在 <root>/scripts/ 下）──
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-4264}"
NODE_BIN="${NODE_BIN:-node}"

# ── 便携 node 自动检测 ──
# 项目自带便携包：node-linux/（Linux，x64）、node/（Windows）。
# 检测到便携包时优先使用（免安装系统 node），也可用 NODE_BIN=/path/to/node 覆盖。
if [ "$NODE_BIN" = node ] && [ -x "$ROOT/node-linux/bin/node" ]; then
  NODE_BIN="$ROOT/node-linux/bin/node"
fi
NODE_DIR="$(dirname "$NODE_BIN")"
# npm 的 shebang 是 #!/usr/bin/env node：把 NODE_BIN 所在目录放进 PATH 最前
case ":$PATH:" in
  *":$NODE_DIR:"*) ;;
  *) export PATH="$NODE_DIR:$PATH" ;;
esac
LOG_DIR="data/logs"
PID_DIR="data/run"
MAIN_LOG="$LOG_DIR/main.log"
KB_LOG="$LOG_DIR/kb.log"
MAIN_PID_FILE="$PID_DIR/main.pid"
KB_PID_FILE="$PID_DIR/kb.pid"

WITH_KB=1   # 默认拉起 kb-bridge（与 Windows 托盘行为一致），--no-kb 关闭
DAEMON=0
AUTO_INSTALL=0
KB_PORT="${KB_BRIDGE_PORT:-8900}"

# ── 参数解析 ──
for arg in "$@"; do
  case "$arg" in
    --with-kb)    WITH_KB=1 ;;   # 兼容：显式开启
    --no-kb)      WITH_KB=0 ;;
    --daemon)     DAEMON=1 ;;
    --install)    AUTO_INSTALL=1 ;;
    stop)         ACTION=stop ;;
    status)       ACTION=status ;;
    -h|--help)
      sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "未知参数: $arg（-h 查看帮助）"; exit 1 ;;
  esac
done
ACTION="${ACTION:-start}"

# ── 工具函数 ──
say()  { printf '\033[1;32m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

# 端口是否被占用（存在监听即真）
port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -q "[:.]$1\$"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -ltn 2>/dev/null | awk '{print $4}' | grep -q "[:.]$1\$"
  else
    # 兜底：直接尝试连接
    (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null && { exec 3>&-; return 0; } || return 1
  fi
}

is_running() { # $1 = pid 文件
  [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null
}

# 主服务是否健康（/health 不要求鉴权；https 用 -k）
health_ok() {
  local url proto
  if grep -qE '^\s*HESI_HTTPS=0\s*$' .env 2>/dev/null; then
    proto=http
  elif [ -f hesi-certs/server.pem ] && [ -f hesi-certs/server-key.pem ]; then
    proto=https
  else
    proto=http
  fi
  command -v curl >/dev/null 2>&1 || return 0  # 无 curl 则跳过健康检查（不阻塞）
  curl -sk -o /dev/null -w '%{http_code}' --max-time 3 "${proto}://127.0.0.1:${PORT}/health" 2>/dev/null | grep -qE '^(200|404)$'
}

# ── stop：停止后台模式的所有服务 ──
if [ "$ACTION" = stop ]; then
  for pair in "$MAIN_PID_FILE:主服务" "$KB_PID_FILE:kb-bridge"; do
    f="${pair%%:*}"; name="${pair##*:}"
    if is_running "$f"; then
      pid="$(cat "$f")"
      say "停止 $name (pid $pid)..."
      # SIGTERM → server.js 的 shutdown 会优雅回收 MCP 子进程与 CDP 浏览器
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.5
      done
      kill -9 "$pid" 2>/dev/null || true
      rm -f "$f"
    fi
  done
  # 兜底：清理可能残留的 CDP headless 浏览器（仅当 9222 是我们的）
  if port_in_use 9222; then
    warn "检测到 9222 仍有监听（可能是 CDP 浏览器），如非 Hesi 启动请忽略"
  fi
  say "已停止。"
  exit 0
fi

# ── status：查看状态 ──
if [ "$ACTION" = status ]; then
  if is_running "$MAIN_PID_FILE"; then
    say "主服务     : 运行中 (pid $(cat "$MAIN_PID_FILE"))，端口 $PORT $(health_ok && echo '健康 ✓' || echo '未就绪')"
  else
    echo "主服务     : 未运行"
  fi
  if is_running "$KB_PID_FILE"; then
    say "kb-bridge  : 运行中 (pid $(cat "$KB_PID_FILE"))"
  else
    echo "kb-bridge  : 未运行"
  fi
  if port_in_use 9222; then echo "CDP 浏览器 : 9222 监听中"; else echo "CDP 浏览器 : 未启动"; fi
  exit 0
fi

# ── start：前置检查 ──
command -v "$NODE_BIN" >/dev/null 2>&1 || die "未找到 node（可用 NODE_BIN=/path/to/node 指定）"
"$NODE_BIN" --version | grep -qE '^v(1[89]|[2-9][0-9])\.' || die "node 版本过低，需要 >= 18"

# 依赖检查（node_modules 缺失或为空 → 提示/自动安装）
if [ ! -d node_modules ] || [ -z "$(ls -A node_modules 2>/dev/null)" ]; then
  warn "node_modules 缺失或为空。"
  if [ "$AUTO_INSTALL" = 1 ]; then
    say "开始 npm install（可能需要几分钟）..."
    npm install --no-audit --no-fund
    say "npm install 完成。"
  else
    die "请先运行: npm install（或加 --install 参数自动安装）"
  fi
fi

if port_in_use "$PORT"; then
  die "端口 $PORT 已被占用（已有 Hesi 实例？）。可用 PORT=<其他端口> 启动，或先 ./scripts/start-all.sh stop"
fi

mkdir -p "$LOG_DIR" "$PID_DIR"

# ── 启动主服务 ──
say "启动主服务: node server.js --with-mcp (端口 $PORT)"
if [ "$DAEMON" = 1 ]; then
  "$NODE_BIN" server.js --with-mcp >>"$MAIN_LOG" 2>&1 &
  MAIN_PID=$!
  echo "$MAIN_PID" > "$MAIN_PID_FILE"
  say "  后台运行，pid $MAIN_PID，日志 $MAIN_LOG"
else
  "$NODE_BIN" server.js --with-mcp 2>&1 | tee -a "$MAIN_LOG" &
  MAIN_PID=$!
  echo "$MAIN_PID" > "$MAIN_PID_FILE"
fi

# ── kb-bridge（默认启动，--no-kb 关闭）──
if [ "$WITH_KB" = 1 ]; then
  if port_in_use "$KB_PORT"; then
    warn "端口 $KB_PORT 已被占用（已有 kb-bridge？），跳过 kb-bridge 启动"
  else
  say "启动 kb-bridge: node kb-bridge/bin/kb-server.js (端口 $KB_PORT)"
  if [ "$DAEMON" = 1 ]; then
    "$NODE_BIN" kb-bridge/bin/kb-server.js >>"$KB_LOG" 2>&1 &
    KB_PID=$!
    echo "$KB_PID" > "$KB_PID_FILE"
    say "  后台运行，pid $KB_PID，日志 $KB_LOG"
  else
    "$NODE_BIN" kb-bridge/bin/kb-server.js 2>&1 | tee -a "$KB_LOG" &
    KB_PID=$!
    echo "$KB_PID" > "$KB_PID_FILE"
  fi
  fi
fi

# ── 优雅清理（前台 Ctrl+C / 脚本退出）──
cleanup() {
  say ""
  say "正在停止所有服务..."
  for pid in "$MAIN_PID" "${KB_PID:-}"; do
    [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null || true
  done
  # 等主服务优雅退出（回收 MCP/CDP），最多 15s
  for _ in $(seq 1 30); do
    kill -0 "$MAIN_PID" 2>/dev/null || break
    sleep 0.5
  done
  kill -9 "$MAIN_PID" 2>/dev/null || true
  [ -n "${KB_PID:-}" ] && kill -9 "$KB_PID" 2>/dev/null || true
  rm -f "$MAIN_PID_FILE" "$KB_PID_FILE"
  say "已全部停止。"
  exit 0
}
trap cleanup INT TERM

# ── 健康检查（最多等 60s）──
say "等待服务就绪 (端口 $PORT)..."
for i in $(seq 1 120); do
  if ! kill -0 "$MAIN_PID" 2>/dev/null; then
    warn "主服务进程已退出，查看日志: $MAIN_LOG"
    tail -n 30 "$MAIN_LOG" 2>/dev/null || true
    exit 1
  fi
  if health_ok; then
    say "主服务就绪 ✓（${i} 次探测）"
    break
  fi
  sleep 0.5
  [ "$i" = 120 ] && { warn "60s 内未就绪，查看日志: $MAIN_LOG"; exit 1; }
done

proto=https
grep -qE '^\s*HESI_HTTPS=0\s*$' .env 2>/dev/null && proto=http
say ""
say "════════════════════════════════════════════"
say "  Hesi 已启动"
say "  访问: ${proto}://127.0.0.1:${PORT}"
say "  健康: ${proto}://127.0.0.1:${PORT}/health"
say "  MCP : 已随主服务拉起 (--with-mcp)，无需单独启动"
say "  CDP : 9222（浏览器自动化，自动拉起）"
[ "$WITH_KB" = 1 ] && say "  KB  : kb-bridge 运行中 (端口 $KB_PORT)"
[ "$DAEMON" = 1 ] && say "  停止: ./scripts/start-all.sh stop"
say "  日志: $MAIN_LOG"
say "════════════════════════════════════════════"
say ""

# 前台模式：保持前台等待 Ctrl+C；后台模式：立即返回
if [ "$DAEMON" != 1 ]; then
  wait "$MAIN_PID"
fi
