# 数据备份与恢复（BACKUP）

适用：企业单实例部署（Hesi 全部资产都在服务端一个数据目录里，备份=备份这一个目录）。

## 1. 数据都在哪里

所有公司资产统一存放在 **数据目录**（`data/`），可用环境变量 `HESI_DATA_DIR` 重定向到数据盘 / 共享盘：

| 内容 | 路径 |
|---|---|
| 账号 / 审批 / 审计日志 | `data/accounts.json`、`data/approvals.json`、`data/audit.jsonl` |
| 多维表格 / 工作区文档 | `data/tables/`、`data/workspace/` |
| 记忆 / 偏好 | `data/memory/`（preferences.json、facts.json、sessions/） |
| 计划任务 | `data/pending-plans/`、`data/plan-outputs/` |
| 机器人 / 插件 / 技能 | `data/bots-config.json`、`data/plugin-data/`、`data/skills/` |
| Mesh 通讯密钥 | `data/mesh/` |

> 推荐：部署时把 `HESI_DATA_DIR` 直接指到 NAS / RAID / 共享盘，底层已有硬件冗余；备份脚本只是再兜一层"误删 / 误改 / 勒索"防线。

## 2. 备份脚本（操作系统层每日自动）

Hesi 不做内置定时备份，交给**操作系统计划任务**执行（更可靠、不占服务进程资源）。仓库已提供两个脚本：

- Windows：`scripts/backup-data.bat`（robocopy 增量镜像到 `%HESI_BACKUP_DIR%\<日期>`，保留最近 N 份）
- Linux：`scripts/backup-data.sh`（tar.gz 打包到 `%HESI_BACKUP_DIR%/hesi-data-<日期>.tar.gz`，保留最近 N 份）

### Windows：注册为"任务计划程序"每日执行

```bat
rem 一次性设置环境变量（永久）
setx HESI_BACKUP_DIR "D:\backups\hesi"
setx HESI_DATA_DIR  "H:\Hesi-main\data"   rem 或你的 HESI_DATA_DIR
setx HESI_BACKUP_KEEP "14"

rem 注册每日 03:00 任务（一次性执行）
schtasks /Create /TN "HesiDailyBackup" /SC DAILY /ST 03:00 /TR "cmd /c \"H:\Hesi-main\scripts\backup-data.bat\""
```

验证：`schtasks /Run /TN "HesiDailyBackup"` 手动跑一次，然后看 `D:\backups\hesi` 是否出现当天的日期文件夹。

### Linux：注册 cron 每日执行

```bash
# 编辑 crontab
crontab -e
# 加入（每日 03:00 备份）
0 3 * * * HESI_BACKUP_DIR=/backups/hesi HESI_DATA_DIR=/srv/hesi/data /srv/hesi/scripts/backup-data.sh >> /var/log/hesi-backup.log 2>&1
```

### 备份脚本行为

- 增量：robocopy / rsync 只复制变化文件，每日开销很小。
- 保留：默认保留最近 14 份（`HESI_BACKUP_KEEP` 可调），旧的自动清理。
- 安全：robocopy 失败（退出码 ≥8）脚本返回非 0，方便任务计划/cron 告警。

## 3. 一致性说明（重要）

- Hesi 所有 JSON 写入都是**原子写**（先写临时文件再 rename）并保留 `.bak`——单个文件即使备份时正被写入（复制到半截），恢复时也能用 `.bak` 或损坏容错兜底，不会整库不可用。
- 备份建议在**低峰期**执行（默认 03:00）。若企业数据量很大（GB 级），`HESI_DATA_DIR` 指向的网络盘本身有快照功能时可改用存储快照，效果等同。

## 4. 恢复流程

1. 停服（关闭 Hesi）。
2. 把备份目录（Windows 日期文件夹 / Linux tar.gz）解压回 `HESI_DATA_DIR` 指向的位置。
3. 检查关键文件：`accounts.json`（账号）、`audit.jsonl`（审计）能被读取。
4. 起服，验证登录与数据可见。

## 5. 环境变量清单（本功能相关）

| 变量 | 默认 | 说明 |
|---|---|---|
| `HESI_DATA_DIR` | 仓库内 `data/` | 数据目录重定向（备份源） |
| `HESI_BACKUP_DIR` | 无（必填） | 备份目标目录 |
| `HESI_BACKUP_KEEP` | `14` | 保留的备份份数 |
