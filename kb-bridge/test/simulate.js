/**
 * KB-Bridge 模拟测试：加载全部知识包，跑代表性查询，验证 BM25 检索命中与归属。
 * 直接复用生产 Engine（与 kb-server / builtin 工具同一代码路径）。
 * 运行：node test/simulate.js
 */

'use strict';

const path = require('path');
const { Engine } = require('../lib/engine');

const ROOT = path.join(__dirname, '..');
const packsDir = path.join(ROOT, 'packs');

async function main() {
  const engine = new Engine({
    packsDir,
    sourcesDir: path.join(ROOT, 'sources', 'local'),
    dataDir: path.join(ROOT, 'data'),
  });
  const index = await engine.buildIndex();

  console.log('══════════════════════════════════════════════════════════');
  console.log(' KB-Bridge 模拟检索测试');
  console.log(` 已加载知识包 ${index.packCount} 个，文档+FAQ 共 ${index.docCount} 条`);
  console.log(' 包清单：');
  index.packs.forEach((p) => {
    console.log(`   - ${p.id}（scale=${p.scale}）${p.name}`);
  });
  console.log('════════════════════════════════════════════════════════════\n');

  // 每包的代表性查询：query -> 期望命中的文档标题关键字
  const cases = {
    'sme-medium': [
      ['差旅费报销标准', '财务报销制度'],
      ['年假怎么计算', '员工手册'],
      ['采购审批流程', '采购管理流程'],
      ['数据外发审批', '信息安全'],
      ['客户工单响应时间', '客户服务'],
    ],
    'sme-small': [
      ['发票怎么报销', '财务与报销须知'],
      ['试用期多久', '试用期'],
      ['客户投诉处理话术', '客户服务话术'],
    ],
    'sme-micro': [
      ['工资怎么发', '创始人'],
      ['开发票流程', '基础财务与税务'],
      ['客户微信沟通', '客户沟通规范'],
    ],
  };

  let pass = 0;
  let fail = 0;

  for (const [packId, queries] of Object.entries(cases)) {
    const packName = index.packs.find((p) => p.id === packId)?.name || packId;
    console.log(`── 包：${packId}（${packName}）──`);
    for (const [q, expect] of queries) {
      const res = engine.search(q, { packId, topK: 3 });
      const top = res[0];
      const hit = res.find((r) => r.title.includes(expect) || r.text.includes(expect));
      const ok = !!hit;
      if (ok) pass++;
      else fail++;
      console.log(`  Q: ${q}`);
      console.log(`     期望命中: ${expect}  | 实际 TOP1: ${top ? `${top.title} (score=${top.score})` : '无'}`);
      if (!ok) console.log(`     ❌ 未在前 3 命中「${expect}」`);
    }
    console.log('');
  }

  // 跨包检索：验证 scale / pack 归属正确
  console.log('── 跨包检索：关键词「报销」──');
  engine.search('报销', { topK: 6 }).forEach((r) => {
    console.log(`  [${r.scale}/${r.packId}] ${r.title}  score=${r.score}`);
  });

  // 按规模过滤
  console.log('\n── 仅 micro 规模检索「客户」──');
  engine.search('客户', { scale: 'micro', topK: 3 }).forEach((r) => {
    console.log(`  [${r.packId}] ${r.title}  score=${r.score}`);
  });

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(` 结果：通过 ${pass} / 失败 ${fail}`);
  console.log('══════════════════════════════════════════════════════════');
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
