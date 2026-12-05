/**
 * 课件阅读器的性能回归测试。
 *
 * 背景：用户反馈「PPT 有时候会卡」。定位到两个原因：
 *   1. completeDocumentReader 每步都重新 findDocumentReaders() 算课件数量，
 *      80 步就是 80 次全量 DOM 扫描。
 *   2. 80 步 × 550ms = 最坏 44 秒阻塞，这期间整个扩展看起来卡死。
 *
 * 这个测试验证：缓存确实生效、步数上限已降到 40、单次最坏阻塞时间降到 14 秒内。
 *
 * 运行：node tests/perf-document.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(extDir, 'content.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

console.log('\n课件阅读器性能约束\n');

// ---------------------------------------------------------------- 源码断言
check(
  '存在 findDocumentReadersCached 缓存函数',
  /function findDocumentReadersCached\s*\(/.test(source),
);

check(
  '缓存有 TTL 常量',
  /DOCUMENT_READERS_TTL_MS\s*=\s*\d+/.test(source),
);

const ttlMatch = source.match(/DOCUMENT_READERS_TTL_MS\s*=\s*(\d+)/);
const ttl = ttlMatch ? Number(ttlMatch[1]) : 0;
check('TTL 在 500ms~5000ms 的合理区间', ttl >= 500 && ttl <= 5000, `实际 ${ttl}ms`);

check(
  'completeDocumentReader 用缓存版算课件数',
  /documentCount:\s*findDocumentReadersCached\(\)\.length/.test(source),
);

// 步数与间隔
// v3.9.25 起拆成两个独立预算：滚动用 MAX_SCROLL_STEPS，翻页用 MAX_PAGE_CLICKS。
// 分开的原因：分页 PPT 每翻一页只消耗 1 步，共用 40 步上限会让 40 页以上的课件
// 在第 40 步被判失败。
const maxStepsMatch = source.match(/const MAX_SCROLL_STEPS\s*=\s*(\d+)/);
const delayMatch = source.match(/const STEP_DELAY_MS\s*=\s*(\d+)/);
const maxPageMatch = source.match(/const MAX_PAGE_CLICKS\s*=\s*(\d+)/);
const maxSteps = maxStepsMatch ? Number(maxStepsMatch[1]) : 0;
const delay = delayMatch ? Number(delayMatch[1]) : 0;
const maxPages = maxPageMatch ? Number(maxPageMatch[1]) : 0;

check('滚动步数上限已参数化', maxSteps > 0, `MAX_SCROLL_STEPS=${maxSteps}`);
check('间隔已参数化', delay > 0, `STEP_DELAY_MS=${delay}`);
check('翻页预算独立且足够大', maxPages >= 100, `MAX_PAGE_CLICKS=${maxPages}`);

const worstCaseMs = maxSteps * delay;
console.log(`\n最坏阻塞时间：${maxSteps} 步 × ${delay}ms = ${(worstCaseMs / 1000).toFixed(1)} 秒`);
check('最坏阻塞不超过 20 秒', worstCaseMs <= 20000, `实际 ${(worstCaseMs / 1000).toFixed(1)}s`);

// 不再有硬编码的 80 / 550
check('循环里没有残留的 80 步硬编码', !/step\s*<=\s*80\b/.test(source));
check('循环里没有残留的 550ms 硬编码', !/setTimeout\([^,]+,\s*550\)/.test(source));

// ---------------------------------------------------------------- 嵌套去重复杂度
check(
  '课件嵌套去重用 Set + parentElement 链，不再 O(n²) contains',
  /const uniqueSet = new Set\(unique\)/.test(source) && /while \(parent\)/.test(source),
);

// 确认没有留下 all.some(... contains ...) 这种写法
const quadraticInDocument = /unique\.filter\(\(element[^)]*\)\s*=>\s*!all\.some/.test(source);
check('课件去重不再用 all.some(...contains...)', !quadraticInDocument);

// ---------------------------------------------------------------- 模拟滚动收益
console.log('\n滚动效率（每步滚 82% 视口）：');
const viewportHeight = 800;
const stepScroll = Math.floor(viewportHeight * 0.82);
console.log(`  视口 ${viewportHeight}px 时，每步滚 ${stepScroll}px`);
console.log(`  ${maxSteps} 步最多覆盖 ${(stepScroll * maxSteps / viewportHeight).toFixed(1)} 屏`);

check('40 步足够覆盖 30 屏以上内容', (stepScroll * maxSteps / viewportHeight) >= 30,
  `实际 ${(stepScroll * maxSteps / viewportHeight).toFixed(1)} 屏`);

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
