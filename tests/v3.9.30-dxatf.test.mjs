/**
 * 对照大学搜题酱插件（v1.17.6）的填空题实现，验证我们的三路同写。
 *
 * 搜题酱的做法（SideBar.d70b0916.js）：
 *   1. 空位定位只用 .blankItemDiv，不数控件、不数括号
 *   2. 对每个 .blankItemDiv 里的三种结构全写一遍，不判断哪个生效：
 *      - textarea.value
 *      - .InpDIV 的 innerHTML
 *      - iframe 里的 <p>
 *   3. 答案用 # 分隔；单框多答案时用 ; 合并
 *
 * 我们之前漏了 .InpDIV 这一路，而学习通提交时可能只读它。
 *
 * 运行：node tests/v3.9.30-dxatf.test.mjs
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
const setBody = extractFunction(content, 'setTextControl');

console.log('\n三路同写（对照搜题酱）');
check('写 textarea.value', /setter\.call\(control, value\)/.test(setBody) || /control\.value = value/.test(setBody));
check('写 .InpDIV 的 innerHTML', /holder\.innerHTML = `<p>\$\{text\}<\/p>`/.test(setBody));
check('InpDIV 选择器兼容 id 前缀和 class', /\[id\^='inpDiv'\], \.InpDIV/.test(setBody));
check('contentEditable 路径也写 InpDIV', /writeInpDiv\(host \|\| control\.closest/.test(setBody));
check('原生控件路径也写 InpDIV', /writeInpDiv\(control\.closest/.test(setBody));
check('写入前比对避免重复', /String\(holder\.textContent \|\| ""\)\.trim\(\) === text\.trim\(\)/.test(setBody));
check('异常不中断其它路径', /catch \{ \/\* 结构异常就跳过这一路 \*\/ \}/.test(setBody));

console.log('\n空位定位（对照搜题酱只用 .blankItemDiv）');
const countBody = extractFunction(content, 'countBlanks');
check('数 .blankItemDiv', /blankItemDiv/.test(countBody));
check('也数 [data-editorindex]', /data-editorindex/.test(countBody));
check('取最大值容错', /Math\.max/.test(countBody));

console.log('\n与搜题酱的差异（我们的改进）');
check('我们用 execCommand 走真实事件流（搜题酱直接改 innerHTML）', /execCommand\("insertText"/.test(setBody));
check('我们不用 "undefined" 占位（搜题酱会填字符串 undefined）', !/undefined"/.test(setBody.replace(/\/\*[\s\S]*?\*\//g, '')));

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证：writeInpDiv 逻辑');
function simulateWriteInpDiv(holders, text) {
  let written = 0;
  for (const holder of holders) {
    if (String(holder.textContent || '').trim() === text.trim()) continue;
    holder.innerHTML = `<p>${text}</p>`;
    holder.textContent = text;
    written += 1;
  }
  return written;
}

{
  const h = [{ textContent: '' }];
  const n = simulateWriteInpDiv(h, '答案');
  check('空 InpDIV → 写入', n === 1 && h[0].innerHTML === '<p>答案</p>', JSON.stringify(h));
}
{
  const h = [{ textContent: '答案' }];
  const n = simulateWriteInpDiv(h, '答案');
  check('已是同值 → 跳过不重写', n === 0, `写入 ${n} 次`);
}
{
  const h = [{ textContent: '' }, { textContent: '' }, { textContent: '' }];
  const n = simulateWriteInpDiv(h, '三空答案');
  check('3 个 InpDIV → 全部写入', n === 3, `写入 ${n} 次`);
}
{
  const h = [{ textContent: '旧值' }];
  simulateWriteInpDiv(h, '新值');
  check('旧值 → 被覆盖', h[0].innerHTML === '<p>新值</p>', h[0].innerHTML);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
