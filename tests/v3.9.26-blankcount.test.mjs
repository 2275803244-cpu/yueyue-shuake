/**
 * 空数统计（countBlanks）的回归测试。
 *
 * 背景：填空题做不了的深层原因是「空数算错」。学习通新版填空题的编辑器藏在
 * iframe 里，editableControls 有时只拿到 1 个控件，导致：
 *   - payload.blanks 报错 → 模型返回的 textAnswers 长度不对
 *   - perBlankValuesFor 判为不匹配 → 整题放弃
 *
 * countBlanks 取三个来源的最大值：.blankItemDiv 数量、题干括号数、控件数。
 *
 * 运行：node tests/v3.9.26-blankcount.test.mjs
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

console.log('\ncountBlanks 源码约束');
const body = extractFunction(content, 'countBlanks');
check('统计 .blankItemDiv', /blankItemDiv/.test(body));
check('统计题干括号', /（\|\(|＿/.test(body) || /\[（\(\]/.test(body));
check('取三者最大值', /Math\.max/.test(body));
check('有上限保护', /Math\.min/.test(body));
check('最少返回 1', /,\s*1\)/.test(body));

console.log('\npayload 传参约束');
check('始终传 blanks（不再只在 >1 时传）', !/textControls\.length > 1 \? \{ blanks/.test(content));
check('文本题都带 blanks', /\{ blanks: blankCount \}/.test(content));

console.log('\n提示词约束');
check('多空时明确要求 N 个元素', /题干有 \$\{question\.blanks\} 个空/.test(background));
check('禁止合并多空答案', /禁止把多个空的答案合并/.test(background));
check('单空走 textAnswer', /只有一个空/.test(background));

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证');
const ctx = vm.createContext({});
vm.runInContext(`${body}\nthis.countBlanks = countBlanks;`, ctx);
const countBlanks = (container, stem, controlCount) =>
  vm.runInContext('countBlanks', ctx)(container, stem, controlCount);

function makeContainer(itemCount) {
  return {
    querySelectorAll(sel) {
      if (sel.includes('.blankItemDiv')) return new Array(itemCount).fill({});
      return [];
    },
  };
}

const scenarios = [
  {
    name: '3 个 blankItemDiv，题干 3 个（），控件只拿到 1 个 → 报 3',
    container: makeContainer(3),
    stem: '高校劳动教育实施系统模式"五个一"工程包括确立一项（）、开设一组（）、打造一项（）机制。',
    controlCount: 1,
    expect: 3,
  },
  {
    name: '2 个 blankItemDiv，题干无括号 → 报 2',
    container: makeContainer(2),
    stem: '没有括号的题干',
    controlCount: 1,
    expect: 2,
  },
  {
    name: '无 blankItemDiv，题干 4 个真空位 → 报 4',
    container: makeContainer(0),
    stem: '请填写（  ）（ ）（  ）（ ）四处',
    controlCount: 1,
    expect: 4,
  },
  {
    name: '无容器无括号，控件 1 个 → 报 1',
    container: makeContainer(0),
    stem: '普通简答题',
    controlCount: 1,
    expect: 1,
  },
  {
    name: '英文括号 + 下划线混用 → 正确计数',
    container: makeContainer(0),
    stem: 'The ( ) and ____ and ( )',
    controlCount: 1,
    expect: 3,
  },
  {
    name: '（1）（2）这类编号不算空位',
    container: makeContainer(0),
    stem: '（1）第一项（2）第二项（3）第三项',
    controlCount: 1,
    expect: 1,
  },
  {
    name: '题干空位爆炸 → 上限 20',
    container: makeContainer(0),
    stem: '（ ）'.repeat(25),
    controlCount: 1,
    expect: 20,
  },
];

for (const s of scenarios) {
  const got = countBlanks(s.container, s.stem, s.controlCount);
  check(s.name, got === s.expect, `得到 ${got}，期望 ${s.expect}`);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
