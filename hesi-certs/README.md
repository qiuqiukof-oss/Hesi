# Hesi 内置 HTTPS 证书工具

本目录用于在本机生成 Hesi 自签 HTTPS 证书（TLS 由 Hesi 自己终结，ws 自动变为 wss）。

> **开源仓库不附带任何证书、私钥或 `mkcert.exe`。** 请在部署机器上按下面步骤自行生成；
> 生成的 `server.pem`、`server-key.pem`、`rootCA.pem` 已被 `.gitignore` 忽略，请勿提交。

## 1. 准备 mkcert

- 从 [mkcert Releases](https://github.com/FiloSottile/mkcert/releases) 下载对应平台的
  可执行文件，放到本目录并命名为 `mkcert.exe`（Linux/macOS 命名为 `mkcert` 并 `chmod +x`）；
- 或者使用系统已安装的 `mkcert`，按 `gen-cert.bat` 中的命令手动执行。

## 2. 生成证书

在 Windows 上（管理员权限 cmd）：

```bat
hesi-certs\gen-cert.bat <部署机器的局域网IP>
```

例如 `hesi-certs\gen-cert.bat 192.168.1.10`。Linux/macOS 等价命令：

```bash
mkcert -install
mkcert -cert-file hesi-certs/server.pem -key-file hesi-certs/server-key.pem 127.0.0.1 localhost <部署机器的局域网IP>
```

脚本会：

1. 执行 `mkcert -install`，把本地根 CA 装进当前机器的信任库；
2. 生成 `server.pem`（证书）与 `server-key.pem`（私钥），SAN 包含 `127.0.0.1`、`localhost` 与你的局域网 IP；
3. 提示根 CA 的位置（`mkcert -CAROOT` 下的 `rootCA.pem`），分发到员工电脑「受信任的根证书颁发机构」即可消除浏览器警告。

## 3. 配置 `.env`

```ini
HESI_SSL_CERT=hesi-certs/server.pem
HESI_SSL_KEY=hesi-certs/server-key.pem
```

重启 Hesi，日志出现 `-> https://...` 与 `-> WebSocket: wss://...` 即生效。

## 4. 安全提示

- `server-key.pem` 是**私钥**，泄露后证书可被伪造用于中间人攻击；请勿提交、勿外传。
- 证书绑定 IP/域名，更换地址后重新生成即可。
- 仅内网使用即可；不要把服务直接暴露到公网。
