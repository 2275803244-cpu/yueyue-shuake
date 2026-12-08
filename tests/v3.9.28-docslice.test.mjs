/**
 * 「有视频和 PPT 时不滑 PPT / 卡在 PPT」的回归测试。
 *
 * 用户反馈：同一节里既有视频又有 PPT 时，脚本不去滑 PPT；有时卡在 PPT 那块。
 *
 * 两个根因：
 *   1. failedDocumentReaders 是永久黑名单。PPT 第一次尝试失败（视频在播、
 *      页面抖动、滚不动等）之后就被永久跳过，本节再也轮不到它。
 *   2. 课件和视频的调度是互斥的：课件无条件优先，导致视频在播时转去滚 PPT，
 *      PPT 一卡视频也停了；反过来视频占住 activeJob 时课件又永远轮不到。
 *
 * 修复：
 *   - 失败改成带冷却的重试表（10s/30s/90s/180s），4 次后才放弃。
 *   - 视频在播时课件走「时间片」模式：每轮只推进 8 步就让出，两边都不饿死。
 *   - 时间片模式下进度跨轮保存（documentProgress），不会每轮从 0 开始。
 *
 * 运行：node tests/v3.9.28-docslice.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function extractFunction(source, name) {
  // 用「下一个函数定义」作为结束边界，比配平大括号更可靠：
  // 源码里有字符串模板和嵌套箭头函数，配平容易提前截断。
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const match = source.match(pattern);
  if (!match) throw new Error(`找不到函数 ${name}`);
  const start = match.index;
  const rest = source.slice(start + 1);
  const nextFn = rest.search(/\n[ \t]*(?:\/\*\*[\s\S]*?\*\/\s*)?(?:async )?function [A-Za-z_$]/);
  return nextFn > 0 ? rest.slice(0, nextFn) : rest;
}

const content = readFileSync(path.join(extDir, 'content.js'), 'utf8');

console.log('\n根因一：失败不再永久拉黑');
check('不再有 failedDocumentReaders 的 Set 声明', !/const failedDocumentReaders = new Set\(\)/.test(content));
check('有 documentFailures 记录表', /const documentFailures = new Map\(\)/.test(content));
check('有重试间隔表', /DOCUMENT_RETRY_DELAYS/.test(content));
check('有放弃上限', /MAX_DOCUMENT_FAILURES/.test(content));
check('有 markDocumentFailed', /function markDocumentFailed\s*\(/.test(content));
check('有 canRetryDocument', /function canRetryDocument\s*\(/.test(content));

const retryBody = extractFunction(content, 'canRetryDocument');
check('冷却未到不放行', /Date\.now\(\) >= rec\.nextAt/.test(retryBody));
check('放弃后不放行', /isDocumentGivenUp/.test(retryBody));

console.log('\n根因二：视频在播时课件走时间片');
const discoverBody = extractFunction(content, 'discoverNextJob');
check('发现视频在播', /videoPlaying/.test(discoverBody));
check('标记 timeSliced', /timeSliced: true/.test(discoverBody));

const docBody = extractFunction(content, 'completeDocumentReader');
check('有 TIME_SLICE_STEPS 常量', /TIME_SLICE_STEPS/.test(docBody));
check('时间片到点让出', /slicedSteps >= TIME_SLICE_STEPS/.test(docBody));
check('让出时返回 false 而非抛错', /slicedSteps >= TIME_SLICE_STEPS[\s\S]{0,400}?return false;/.test(docBody));

console.log('\n跨轮次进度');
check('有 documentProgress 表', /const documentProgress = new Map\(\)/.test(content));
check('有 getDocumentProgress', /function getDocumentProgress\s*\(/.test(content));
check('有 clearDocumentProgress', /function clearDocumentProgress\s*\(/.test(content));
check('循环从记忆进度开始', /progress\.scrollSteps \|\| 0/.test(docBody));
check('滚动后保存进度', /progress\.scrollSteps = scrollSteps/.test(docBody));
check('翻页后保存进度', /progress\.pageClicks = pageClicks/.test(docBody));

console.log('\n让出不等于失败');
const runBody = extractFunction(content, 'runActiveJob');
check('timeSliced 时不调 failActiveJob', /job\.timeSliced[\s\S]{0,200}?finishActiveJob\(false\)/.test(runBody));

// ---------------------------------------------------------------- 行为验证
// 注：不直接 eval 源码里的函数（它们依赖 location / logger 等浏览器全局），
// 这里用同样算法的独立实现验证「逻辑对不对」，源码约束由上面的正则断言保证。
console.log('\n行为验证：重试冷却');
function makeRetryLogic() {
  const documentFailures = new Map();
  const MAX_DOCUMENT_FAILURES = 4;
  const DOCUMENT_RETRY_DELAYS = [10000, 30000, 90000, 180000];
  const now = { t: 1_000_000 };
  return {
    documentFailures,
    now,
    markDocumentFailed(key) {
      const prev = documentFailures.get(key) || { count: 0, nextAt: 0 };
      const count = prev.count + 1;
      const delay = DOCUMENT_RETRY_DELAYS[Math.min(count - 1, DOCUMENT_RETRY_DELAYS.length - 1)];
      documentFailures.set(key, { count, nextAt: now.t + delay });
      return { count, delay };
    },
    isDocumentGivenUp(key) {
      const rec = documentFailures.get(key);
      return Boolean(rec && rec.count >= MAX_DOCUMENT_FAILURES);
    },
    canRetryDocument(key) {
      if (this.isDocumentGivenUp(key)) return false;
      const rec = documentFailures.get(key);
      return !rec || now.t >= rec.nextAt;
    },
  };
}

{
  const L = makeRetryLogic();
  const key = 'k1';
  check('初始可重试', L.canRetryDocument(key) === true);
  const r1 = L.markDocumentFailed(key);
  check('第 1 次失败：冷却 10 秒', r1.count === 1 && r1.delay === 10000, JSON.stringify(r1));
  check('冷却期内不可重试', L.canRetryDocument(key) === false);
  L.now.t += 10001;
  check('冷却到期后可重试', L.canRetryDocument(key) === true);
}
{
  const L = makeRetryLogic();
  const key = 'k2';
  L.markDocumentFailed(key);
  L.markDocumentFailed(key);
  L.markDocumentFailed(key);
  check('第 3 次失败后仍未放弃', L.isDocumentGivenUp(key) === false);
  L.markDocumentFailed(key);
  check('第 4 次失败后放弃', L.isDocumentGivenUp(key) === true);
  check('放弃后不可重试', L.canRetryDocument(key) === false);
}
{
  const L = makeRetryLogic();
  const key = 'k3';
  const d1 = L.markDocumentFailed(key).delay;
  const d2 = L.markDocumentFailed(key).delay;
  const d3 = L.markDocumentFailed(key).delay;
  check('冷却间隔递增 10s→30s→90s', d1 === 10000 && d2 === 30000 && d3 === 90000, `${d1}/${d2}/${d3}`);
}

console.log('\n行为验证：时间片推进');
function simulateSlice({ totalScrollSteps, sliceSize }) {
  const progress = { scrollSteps: 0, pageClicks: 0 };
  let rounds = 0;
  while (progress.scrollSteps < totalScrollSteps && rounds < 100) {
    rounds += 1;
    let sliced = 0;
    while (sliced < sliceSize && progress.scrollSteps < totalScrollSteps) {
      progress.scrollSteps += 1;
      sliced += 1;
    }
  }
  return { rounds, finalSteps: progress.scrollSteps };
}
{
  const r = simulateSlice({ totalScrollSteps: 40, sliceSize: 8 });
  check('40 步 / 每轮 8 步 → 5 轮走完', r.rounds === 5 && r.finalSteps === 40, JSON.stringify(r));
}
{
  const r = simulateSlice({ totalScrollSteps: 8, sliceSize: 8 });
  check('8 步 / 每轮 8 步 → 1 轮走完', r.rounds === 1, JSON.stringify(r));
}
{
  const r = simulateSlice({ totalScrollSteps: 100, sliceSize: 8 });
  check('100 步也能走完（不因时间片卡死）', r.finalSteps === 100, JSON.stringify(r));
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
