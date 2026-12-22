---
title: 如何使用本知识包模板
---

# 知识包模板使用说明

这是一个 KB-Bridge 知识包的最小骨架，用于快速创建你的行业知识包。

## 目录结构

```
your-pack/
├── pack.json        # 包元数据（必填，见 schema/pack.schema.json）
├── docs/            # 知识文档（Markdown，支持可选 front-matter 标题）
│   └── *.md
└── faq.json         # 问答对（可选，用于 qna 模式）
```

## 步骤

1. 复制本目录为 `packs/<你的id>`（kebab-case）。
2. 修改 `pack.json`：填写 `id` / `name` / `scale` / `description` / `industry`。
3. 在 `docs/` 中新增 Markdown 文件，文件名即文档标识；可在文件顶部用 front-matter 指定展示标题：
   ```
   ---
   title: 员工手册
   ---
   正文……
   ```
4. （可选）在 `faq.json` 写入 `{ "faqs": [ { "question": "...", "answer": "..." } ] }`。
5. 校验与索引：
   ```
   node bin/kbpack.js validate packs/<你的id>
   node bin/kbpack.js build   packs/<你的id>
   ```

内容全部为模拟/公开素材，不含有敏感真实数据。
