/**
 * 页签式翻页的回归测试。
 *
 * 参考 Khihl-lucky/ChaoXing-AutoAnswer（25 星，v2.8.3，未混淆）的实现：
 *   学习通课件的分页不是「下一页」按钮，而是页签列表：
 *     .prev_ul > li / #prev_tab > li / #prevTabBox > li
 *   当前页带 active 类，翻页 = 点 active 的下一个 li。
 *   有无下一页 = activeIndex < tabs.length - 1。
 *
 * 这比「找下一页按钮并猜它 disabled 没」可靠得多，也是我们之前翻页卡住的根因。
 *
 * 运行：node tests/v3.9.27-tabs.test.mjs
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

console.log('\n源码约束');
check('存在 documentTabs 函数', /function documentTabs\s*\(/.test(content));
const tabsBody = extractFunction(content, 'documentTabs');
check('识别 .prev_ul > li', /\.prev_ul > li/.test(tabsBody));
check('识别 #prev_tab > li', /#prev_tab > li/.test(tabsBody));
check('识别 #prevTabBox > li', /#prevTabBox > li/.test(tabsBody));
check('找 active 页签', /classList.*contains\("active"\)/.test(tabsBody));
check('返回 hasNext', /hasNext:/.test(tabsBody));

const docBody = extractFunction(content, 'completeDocumentReader');
check('completeDocumentReader 优先走页签', /documentTabs\(reader\)/.test(docBody));
check('无下一页时判定完成', /!tabs\.hasNext[\s\S]{0,300}?return true;/.test(docBody));
check('点 active 的下一个页签', /tabs\.tabs\[tabs\.activeIndex \+ 1\]/.test(docBody));

console.log('\n空数统计（data-editorindex 优先）');
const blankBody = extractFunction(content, 'countBlanks');
check('优先数 [data-editorindex]', /data-editorindex/.test(blankBody));
check('byEditorIndex 参与取最大值', /Math\.max\(byEditorIndex/.test(blankBody));

console.log('\n答案不足时复用首个答案');
const perBlank = extractFunction(content, 'perBlankValuesFor');
check('不足时复用 firstUsable', /firstUsable/.test(perBlank));
check('不再填空字符串', !/perBlank\.push\(""\)/.test(perBlank));

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证（documentTabs）');
const ctx = vm.createContext({
  readerRoot: () => null,
  window: { top: null },
  document: {},
});
// documentTabs 用到 readerRoot 和 window.top，这里替换成可控的假实现
vm.runInContext(`${tabsBody}\nthis.documentTabs = documentTabs;`, ctx);

function makeDoc(tabSpecs) {
  const lis = tabSpecs.map((active) => ({
    classList: { contains: (c) => c === 'active' && active },
    clicked: false,
    click() { this.clicked = true; },
  }));
  return {
    querySelectorAll(sel) {
      if (/prev_ul|prev_tab|prevTabBox/.test(sel)) return lis;
      return [];
    },
    _lis: lis,
  };
}

function runTabs(doc) {
  ctx.document = doc;
  ctx.window = { top: null };
  return vm.runInContext('documentTabs(null)', ctx);
}

{
  const doc = makeDoc([true, false, false]);
  const r = runTabs(doc);
  check('第 1/3 页：hasNext=true', r && r.hasNext === true, JSON.stringify(r));
  check('activeIndex=0 total=3', r && r.activeIndex === 0 && r.total === 3, JSON.stringify(r));
}
{
  const doc = makeDoc([false, false, true]);
  const r = runTabs(doc);
  check('第 3/3 页：hasNext=false', r && r.hasNext === false, JSON.stringify(r));
}
{
  const doc = makeDoc([false, true, false]);
  const r = runTabs(doc);
  check('第 2/3 页：hasNext=true', r && r.hasNext === true && r.activeIndex === 1, JSON.stringify(r));
}
{
  const doc = makeDoc([false, false, false]);
  const r = runTabs(doc);
  check('无 active 页签 → 返回 null（退回滚动）', r === null, JSON.stringify(r));
}
{
  const doc = { querySelectorAll: () => [], _lis: [] };
  const r = runTabs(doc);
  check('没有页签 → 返回 null', r === null, JSON.stringify(r));
}

// ---------------------------------------------------------------- 翻页循环模拟
console.log('\n翻页循环模拟');
function simulate(total) {
  let active = 0;
  let clicks = 0;
  for (let guard = 0; guard < 300; guard += 1) {
    const hasNext = active < total - 1;
    if (!hasNext) return { done: true, clicks, pagesRead: active + 1 };
    active += 1;
    clicks += 1;
  }
  return { done: false, clicks, pagesRead: active + 1 };
}
for (const total of [1, 3, 10, 50, 120]) {
  const r = simulate(total);
  check(`${total} 页 → 读完 ${total} 页，点 ${total - 1} 次`, r.done && r.pagesRead === total && r.clicks === total - 1, JSON.stringify(r));
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
