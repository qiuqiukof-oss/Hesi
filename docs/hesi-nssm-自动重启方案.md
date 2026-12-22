# Hesi 自动重启方案（NSSM 服务方式）

> 目标：Hesi 主服务（4264）与知识库桥（8900）注册为 Windows 服务，**开机自启 + 崩溃自动拉起**，无需人工干预。
> 适用：企业版（H:\Hesi-main，v0.9.6+）与个人版（H:\Hesi-Q-0.8.1，v0.8.1）各自独立注册。
> NSSM = Non-Sucking Service Manager（https://nssm.cc），把任意命令行程序托管为 Windows 服务。

---

## 一、为什么需要

- Hesi 是单进程服务，**崩溃后不会自动拉起**——断电/异常退出/内存问题都会导致长时间不可用。
- NSSM 以服务方式托管：开机自动启动、进程退出自动重启（可设延迟）、日志重定向、随系统账号运行。

## 二、前置准备

### 1. 下载 NSSM（首次）
- 官网：https://nssm.cc/download （Win64 版 `nssm-2.24.zip`）
- 解压后得到 `nssm.exe`，放到固定位置，例如 `C:\nssm\nssm.exe`（下文假设此路径；也可放任意目录并在脚本中修改）。
- 或复制到系统 PATH 目录（如 `C:\Windows\System32`）后可直接用 `nssm` 命令。

### 2. 确认各版本启动方式（本机实测）
| 版本 | 根目录 | Node | 启动 | 端口 | 环境 |
|------|--------|------|------|------|------|
| 企业版 | `H:\Hesi-main` | `node\node.exe` | `node server.js` | 4264（https） | `.env`：HOST=0.0.0.0 / AUTH_MODE=enterprise / HTTPS 证书 |
| 个人版 | `H:\Hesi-Q-0.8.1` | `node\node.exe` | `node server.js` | 4264 | 默认回环，无 .env |
| 知识库桥（企业版可选） | `H:\Hesi-main\kb-bridge` | `..\node\node.exe` | `node bin\kb-server.js` | 8900 | — |

## 三、注册服务（企业版）

以**管理员 PowerShell** 执行（一次注册，之后自动启停）：

```powershell
$nssm = "C:\nssm\nssm.exe"
$root = "H:\Hesi-main"

# 1) 主服务（4264）
& $nssm install HesiEnterprise "$root\node\node.exe" "$root\server.js"
& $nssm set HesiEnterprise AppDirectory "$root"
& $nssm set HesiEnterprise AppStdout "$root\nssm-server.out.log"
& $nssm set HesiEnterprise AppStderr "$root\nssm-server.err.log"
& $nssm set HesiEnterprise AppExit Default Restart   # 崩溃/异常退出 → 重启
& $nssm set HesiEnterprise AppRestartDelay 5000       # 5 秒后重启
& $nssm set HesiEnterprise Start SERVICE_AUTO_START   # 开机自启
& $nssm set HesiEnterprise AppRotateFiles 1
& $nssm set HesiEnterprise AppRotateOnline 1
& $nssm start HesiEnterprise

# 2) 知识库桥（8900，可选；不需要可跳过）
& $nssm install HesiKbBridge "$root\node\node.exe" "$root\kb-bridge\bin\kb-server.js"
& $nssm set HesiKbBridge AppDirectory "$root\kb-bridge"
& $nssm set HesiKbBridge AppStdout "$root\kb-bridge\nssm-kb.out.log"
& $nssm set HesiKbBridge AppStderr "$root\kb-bridge\nssm-kb.err.log"
& $nssm set HesiKbBridge AppExit Default Restart
& $nssm set HesiKbBridge AppRestartDelay 5000
& $nssm set HesiKbBridge Start SERVICE_AUTO_START
& $nssm start HesiKbBridge
```

> 若企业版需要额外环境变量（已在 `.env` 中，无需重复；如未用 .env 可加）：
> `& $nssm set HesiEnterprise AppEnvironmentExtra HOST=0.0.0.0 AUTH_MODE=enterprise`

## 四、注册服务（个人版 v0.8.1）

```powershell
$nssm = "C:\nssm\nssm.exe"
$root = "H:\Hesi-Q-0.8.1"

& $nssm install HesiQ081 "$root\node\node.exe" "$root\server.js"
& $nssm set HesiQ081 AppDirectory "$root"
& $nssm set HesiQ081 AppStdout "$root\nssm-server.out.log"
& $nssm set HesiQ081 AppStderr "$root\nssm-server.err.log"
& $nssm set HesiQ081 AppExit Default Restart
& $nssm set HesiQ081 AppRestartDelay 5000
& $nssm set HesiQ081 Start SERVICE_AUTO_START
& $nssm start HesiQ081
```

## 五、日常管理

| 操作 | 命令 |
|------|------|
| 查看服务状态 | `nssm status HesiEnterprise` / `sc query HesiEnterprise` |
| 启动 / 停止 | `nssm start HesiEnterprise` / `nssm stop HesiEnterprise` |
| 重启服务 | `nssm restart HesiEnterprise` |
| 查看配置 | `nssm get HesiEnterprise AppDirectory` |
| 修改配置后生效 | `nssm set ...` 后 `nssm restart HesiEnterprise` |
| 卸载服务 | 先 `nssm stop <名>` 再 `nssm remove <名> confirm` |
| 打开服务管理器 | `services.msc`（服务名 HesiEnterprise / HesiQ081 / HesiKbBridge） |

## 六、验证清单

1. 注册后 `sc query HesiEnterprise` 显示 `RUNNING`；
2. 浏览器访问 `https://127.0.0.1:4264`（企业版）或 `http://127.0.0.1:4264`（个人版）正常；
3. **崩溃拉起验证**：任务管理器结束 `node.exe`（主服务进程）→ 5 秒后服务自动重启 → 页面恢复；
4. **开机自启验证**：重启电脑 → 服务自动运行，无需手动启动；
5. 看日志：`nssm-server.err.log` 无致命错误；`server.log` 正常滚动。

## 七、注意事项

1. **必须管理员权限**执行注册命令（PowerShell 以管理员打开）。
2. **服务账号**：默认 `LocalSystem`（最高权限，与当前以 Administrator 运行一致）；如需低权账号运行，见 L5 低权账号部署指南（`nssm set <名> ObjectName <账号> <密码>`）。
3. **端口冲突**：注册前确保 4264/8900 未被占用（先停止现有手动启动的 Hesi，否则服务启动失败）。
4. **.env 生效**：NSSM 的 `AppDirectory` 必须指向版本根目录（Hesi 的 dotenv 从进程 cwd 读 .env）。
5. **日志轮转**：已开启 `AppRotateFiles`（按大小轮转），避免日志无限增长。
6. **HTTPS 证书**：企业版证书有效期至 2028-11，到期前需重新 `hesi-certs\gen-cert.bat <IP>` 生成并更新。
7. **kb-bridge 非必需**：企业版知识库桥（8900）单独注册；如不用知识库可跳过（AI 的 kb_search 会提示未启动，不影响主功能）。
8. **个人版无 .env**：如个人版后续需要 HOST/AUTH 配置，用 `AppEnvironmentExtra` 注入或补 .env。
9. **卸载后**：`nssm remove` 会删除服务注册；日志文件需手动清理。

## 八、一键脚本（scripts/nssm-hesi.bat）

仓库提供 `scripts/nssm-hesi.bat`，支持：
```
nssm-hesi.bat install-enterprise   # 注册+启动企业版主服务与知识库桥
nssm-hesi.bat install-personal     # 注册+启动个人版主服务
nssm-hesi.bat stop-enterprise      # 停止企业版服务（不卸载）
nssm-hesi.bat stop-personal
nssm-hesi.bat remove-enterprise    # 卸载企业版服务
nssm-hesi.bat remove-personal
nssm-hesi.bat status               # 查看全部 Hesi 服务状态
```
> 脚本纯 ASCII（NSSM 注册命令），首次运行前把脚本顶部的 `NSSM` 变量改为你的 nssm.exe 实际路径。
