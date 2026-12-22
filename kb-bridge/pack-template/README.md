# KB-Bridge 知识包模板（pack-template）

把本目录当作新包的起点。`kb-pack init <id>` 会自动复制它到 `packs/<id>` 并改写 `pack.json` 的 `id` 字段。

约定：
- `docs/*.md` —— 检索语料，文件名即标识；可用 front-matter `title` 指定展示标题。
- `faq.json` —— `{ "faqs": [{ "question", "answer" }] }`，用于问答模式。
- `pack.json` —— 必须符合 `schema/pack.schema.json`。

v1 仅要求 `search` 检索质量；`qna` 默认关闭，仅当 `faq.json` 存在且引擎开启 qna 时启用。
