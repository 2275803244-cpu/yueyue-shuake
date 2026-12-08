/**
 * 填空题填充 + 分页 PPT 翻页的回归测试。
 *
 * 用户反馈两个问题：
 *   1. 「她有时候做不了填空题」——空数与 AI 答案数不符时整题放弃，一个都不填
 *   2. 「翻页那个 PPT 会卡」——最后一页按钮没置灰时反复空转到步数上限
 *
 * 运行：node tests/v3.9.25-blank-page.test.mjs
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
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const start = source.search(pattern);
  if (start < 0) throw new Error(`找不到函数 ${name}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start + 1, i + 1);
    }
  }
  throw new Error(`函数 ${name} 大括号不配平`);
}

const content = readFileSync(path.join(extDir, 'content.js'), 'utf8');
const background = readFileSync(path.join(extDir, 'background.js'), 'utf8');

// ---------------------------------------------------------------- 填空题
console.log('\n填空题（perBlankValuesFor）');
const perBlankBody = extractFunction(content, 'perBlankValuesFor');
const ctx = vm.createContext({});
vm.runInContext(`${perBlankBody}\nthis.perBlankValuesFor = perBlankValuesFor;`, ctx);

function blanks(count, answer) {
  const question = { textControls: new Array(count).fill({}) };
  return vm.runInContext('perBlankValuesFor', ctx)(question, answer);
}

// 正常情况：答案数 = 空数
{
  const r = blanks(2, { textAnswers: ['第一个', '第二个'] });
  check('2 空 2 答案 → 原样返回', r.length === 2 && r[0] === '第一个', JSON.stringify(r));
}

// 关键修复：答案少于空数，不能整题放弃
// v3.9.27 起改为复用第一个可用答案（参考 ChaoXing-AutoAnswer 的 answers[i] || answers[0]），
// 而不是填空字符串——留空会让整题被判未完成。
{
  const r = blanks(3, { textAnswers: ['只有一', '只有二'] });
  check('3 空 2 答案 → 补齐到 3 且复用首个答案', r.length === 3 && r[0] === '只有一' && r[2] === '只有一', JSON.stringify(r));
}

// 关键修复：只有一个整句答案 + 多空，至少填第一个
{
  const r = blanks(3, { textAnswer: '这是完整答案' });
  check('3 空 1 整句 → 填进第一个空而不是全放弃', r.length === 3 && r[0] === '这是完整答案', JSON.stringify(r));
}

// 分隔符切分
{
  const r = blanks(2, { textAnswer: '甲、乙' });
  check('整句用顿号切分 → 2 空各一个', r.length === 2 && r[0] === '甲' && r[1] === '乙', JSON.stringify(r));
}

// 答案多于空数：合并进最后一个
{
  const r = blanks(2, { textAnswers: ['a', 'b', 'c'] });
  check('2 空 3 答案 → 合并到 2 个', r.length === 2, JSON.stringify(r));
}

// 单空单答案
{
  const r = blanks(1, { textAnswer: '答案' });
  check('1 空 1 答案 → 直接返回', r.length === 1 && r[0] === '答案', JSON.stringify(r));
}

// 完全没有答案
{
  const r = blanks(2, {});
  check('无答案 → 返回空数组', r.length === 0, JSON.stringify(r));
}

// ---------------------------------------------------------------- qid 兜底
console.log('\n填空题 qid 兜底（collectTextPayload）');
const collectBody = extractFunction(content, 'collectTextPayload');
check('拿不到 qid 时用 idx- 序号兜底', /idx-\$\{/.test(collectBody), '');
check('不再因为 qid 为空就 continue', !/if \(!qid\) continue;/.test(collectBody));

check(
  '主世界支持 idx- 前缀定位',
  /qid\.startsWith\("idx-"\)/.test(background),
);
check(
  '主世界按容器序号取题',
  /containers\[index\]/.test(background),
);

// ---------------------------------------------------------------- 分页 PPT
console.log('\n分页 PPT（completeDocumentReader）');
const docBody = extractFunction(content, 'completeDocumentReader');

check('检查翻页按钮是否 disabled', /deadButton/.test(docBody));
check('检查 aria-disabled', /aria-disabled/.test(docBody));
check('按钮已禁用时直接判定完成', /deadButton[\s\S]{0,400}?return true;/.test(docBody));
check('翻页前后对比页面指纹', /pageSignature\(reader\)/.test(docBody));
check('连续无变化计数', /stalledPageClicks/.test(docBody));
check('无变化达 3 次就收工', /stalledPageClicks >= 3/.test(docBody));
check('换页成功重置计数', /stalledPageClicks = 0/.test(docBody));

check('存在 pageSignature 函数', /function pageSignature\s*\(/.test(content));
const sigBody = extractFunction(content, 'pageSignature');
check('指纹含页码', /page-num|pageNum|page-indicator/.test(sigBody));
check('指纹含滚动位置', /scrollTop/.test(sigBody));
check('指纹含首屏文字', /slice\(0, 80\)/.test(sigBody));

// ---------------------------------------------------------------- 行为模拟
console.log('\n行为模拟（翻页判定）');
function simulatePageTurn({ pages, buttonDisabledOnLast, buttonStaysAfterLast }) {
  let current = 0;
  let clicks = 0;
  let stalled = 0;
  let scrollSteps = 0;
  const MAX_SCROLL_STEPS = 40;
  const MAX_PAGE_CLICKS = 200;
  while (scrollSteps < MAX_SCROLL_STEPS || clicks < MAX_PAGE_CLICKS) {
    scrollSteps += 1; // 每页滚一次到底
    if (scrollSteps > MAX_SCROLL_STEPS) {
      // 滚动预算用完，但翻页预算还在：允许继续翻（模拟真实实现）
      if (clicks >= MAX_PAGE_CLICKS) break;
    }
    const isLast = current >= pages - 1;
    const hasButton = !isLast || buttonStaysAfterLast;
    if (!hasButton) return { done: true, clicks, reason: 'no-button' };
    const disabled = isLast && buttonDisabledOnLast;
    if (disabled) return { done: true, clicks, reason: 'disabled' };
    const before = current;
    clicks += 1;
    if (!isLast) current += 1;
    if (current === before) {
      stalled += 1;
      if (stalled >= 3) return { done: true, clicks, reason: 'stalled' };
    } else {
      stalled = 0;
    }
    if (clicks >= MAX_PAGE_CLICKS) break;
  }
  return { done: false, clicks, reason: 'max-steps' };
}

{
  const r = simulatePageTurn({ pages: 5, buttonDisabledOnLast: true, buttonStaysAfterLast: true });
  check('5 页 + 末页禁用 → 正常收工', r.done && r.reason === 'disabled', JSON.stringify(r));
}
{
  const r = simulatePageTurn({ pages: 5, buttonDisabledOnLast: false, buttonStaysAfterLast: true });
  check('5 页 + 末页不禁用 → 靠无变化检测收工', r.done && r.reason === 'stalled', JSON.stringify(r));
}
{
  const r = simulatePageTurn({ pages: 50, buttonDisabledOnLast: true, buttonStaysAfterLast: true });
  // 50 页从第 1 页翻到第 50 页需要 49 次点击，末页按钮禁用后收工
  check('50 页超长 PPT → 能翻完（翻页预算独立于滚动）', r.done && r.clicks >= 49, JSON.stringify(r));
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
