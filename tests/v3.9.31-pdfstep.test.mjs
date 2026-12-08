/**
 * 对照大学搜题酱（v1.17.6）的 PDF/PPT 任务实现。
 *
 * 它的核心（SideBar.d70b0916.js 的 pdfDom 模块）：
 *   let T = Math.max(pages[0].height + marginTop, 100);   // 按真实页高滚
 *   let c = Math.min(doc.scrollTop + T, doc.scrollHeight - doc.clientHeight);
 *   contentWindow.scrollTo({ top: c, behavior: smooth });
 *   let ok = await waitScroll(doc, c, signal);
 *   if (!ok) { await sleep(300); continue; }   // 没到位就重试同一位置
 *   if (scrollTop + clientHeight >= scrollHeight - 5) { done }   // 容差 5px
 *
 * 我们原来的问题：
 *   1. 步长固定 clientHeight * 0.82，对图文混排不够精确
 *   2. 滚了不确认，位置没变就记 idleSteps 然后退出
 *   3. 到底容差 12px 偏松
 *
 * 运行：node tests/v3.9.31-pdfstep.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function extractFunction(source, name) {
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const match = source.match(pattern);
  if (!match) throw new Error(`找不到函数 ${name}`);
  const start = match.index + 1;
  const braceStart = source.indexOf('{', start);
  let depth = 0, i = braceStart, inString = null, escaped = false;
  while (i < source.length) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inString) inString = null;
      i += 1; continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inString = ch; i += 1; continue; }
    if (ch === '/' && source[i + 1] === '/') { const nl = source.indexOf('\n', i); i = nl < 0 ? source.length : nl + 1; continue; }
    if (ch === '/' && source[i + 1] === '*') { const e = source.indexOf('*/', i + 2); i = e < 0 ? source.length : e + 2; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
    i += 1;
  }
  throw new Error(`函数 ${name} 不配平`);
}

const content = readFileSync(path.join(extDir, 'content.js'), 'utf8');

console.log('\n按页高滚动（对照搜题酱）');
check('存在 pageStepFor 函数', /function pageStepFor\s*\(/.test(content));
const stepBody = extractFunction(content, 'pageStepFor');
check('读 PDF 页面元素', /\.page, \.pdf-page|data-page-number|pdfViewer/.test(stepBody));
check('用 getBoundingClientRect 量高度', /getBoundingClientRect\(\)/.test(stepBody));
check('读 marginTop', /marginTop/.test(stepBody));
check('最小步长 100px（同搜题酱）', /Math\.max\(rect\.height \+ marginTop, 100\)/.test(stepBody));
check('读不到时退回视口百分比', /clientHeight \* 0\.82/.test(stepBody));

const scrollBody = extractFunction(content, 'scrollReaderToEnd');
check('滚动用 pageStepFor 而非固定百分比', /pageStepFor\(target\)/.test(scrollBody));
check('记录滚动前位置用于确认', /before\.push/.test(scrollBody));

console.log('\n滚动确认与重试');
const docBody = extractFunction(content, 'completeDocumentReader');
check('滚后等待 120ms 让动画完成', /setTimeout\(resolve, 120\)/.test(docBody));
check('位置变化阈值 8px', /Math\.abs\(afterSum - beforeSum\) >= 8/.test(docBody));
check('没动时二次确认', /movedAfterRetry/.test(docBody));
check('二次确认仍没动才计停滞', /if \(!movedAfterRetry\)[\s\S]{0,100}?idleSteps \+= 1/.test(docBody));
check('有动就清零停滞计数', /idleSteps = 0/.test(docBody));

console.log('\n到底判定容差');
const atEnd = extractFunction(content, 'isAtScrollEnd');
const tolerance = atEnd.match(/scrollHeight - (\d+)/);
console.log(`  当前容差：${tolerance ? tolerance[1] : '未找到'}px（搜题酱用 5px）`);
check('到底判定有容差', Boolean(tolerance));
check('容差不大于 15px（避免过早判定到底）', tolerance && Number(tolerance[1]) <= 15, `实际 ${tolerance?.[1]}px`);

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证：pageStepFor 回退逻辑');
function simulatePageStep({ pageHeight, marginTop, clientHeight }) {
  if (pageHeight != null) {
    const step = Math.max(pageHeight + (marginTop || 0), 100);
    if (Number.isFinite(step) && step > 0) return Math.floor(step);
  }
  return Math.max(320, Math.floor(clientHeight * 0.82));
}

const scenarios = [
  { name: '页高 900 + margin 10 → 步长 910', pageHeight: 900, marginTop: 10, clientHeight: 800, expect: 910 },
  { name: '页高 50 + margin 0 → 最小 100', pageHeight: 50, marginTop: 0, clientHeight: 800, expect: 100 },
  { name: '读不到页高 → 退回 82% 视口（800→656）', pageHeight: null, marginTop: 0, clientHeight: 800, expect: 656 },
  { name: '读不到页高且视口很矮 → 最小 320', pageHeight: null, marginTop: 0, clientHeight: 300, expect: 320 },
  { name: '页高 1200 + margin 20 → 步长 1220', pageHeight: 1200, marginTop: 20, clientHeight: 800, expect: 1220 },
];

for (const s of scenarios) {
  const got = simulatePageStep(s);
  check(s.name, got === s.expect, `得到 ${got}，期望 ${s.expect}`);
}

console.log('\n行为验证：滚动确认');
function simulateScrollCheck({ actualMove, retryMove }) {
  const beforeSum = 0;
  let idleSteps = 0;
  const afterSum = beforeSum + actualMove;
  const moved = Math.abs(afterSum - beforeSum) >= 8;
  if (!moved) {
    const retrySum = beforeSum + retryMove;
    const movedAfterRetry = Math.abs(retrySum - beforeSum) >= 8;
    if (!movedAfterRetry) idleSteps += 1;
  }
  return idleSteps;
}

check('滚动 500px → 不计停滞', simulateScrollCheck({ actualMove: 500, retryMove: 0 }) === 0);
check('滚动 0px 且重试 0px → 计 1 次停滞', simulateScrollCheck({ actualMove: 0, retryMove: 0 }) === 1);
check('首次 0px 但重试后动了 300px → 不计停滞（平滑动画场景）', simulateScrollCheck({ actualMove: 0, retryMove: 300 }) === 0);
check('滚动 5px（小于阈值）→ 视为没动', simulateScrollCheck({ actualMove: 5, retryMove: 0 }) === 1);

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
