# KB-Bridge 离线 Docker 镜像（零运行时依赖，仅可选解析依赖）。
FROM node:18-alpine

WORKDIR /app

# 仅拷贝源码（无构建步骤；webui 为原生 ESM 免打包）
COPY package.json ./
# 跳过可选依赖（pdf/docx/xlsx），保证完全离线构建；运行时如需要可另行安装
RUN npm install --omit=dev --omit=optional --no-audit --no-fund || true

COPY . .

# 索引与配置持久化；客户文档只读挂载到 /kb/sources
VOLUME ["/app/data", "/kb/sources"]
EXPOSE 8900

ENV KB_BRIDGE_HOST=0.0.0.0 \
    KB_BRIDGE_PORT=8900 \
    KB_BRIDGE_SOURCES=/kb/sources \
    KB_BRIDGE_DATA=/app/data

# 生产务必设置 KB_BRIDGE_TOKEN（启动会打印 WARN）
CMD ["node", "bin/kb-server.js"]
