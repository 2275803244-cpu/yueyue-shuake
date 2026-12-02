/**
 * 死循环防护的回归测试。
 *
 * 用户反馈「卡住了」，诊断显示：
 *   任务点清单：没读到（左侧目录里没有活动章节或任务点）
 *   当前章节还有任务点未完成，已取消跳转并继续学习
 *
 * 而实际页面上 work 页有 5 道空白题。形成死循环：
 *   判定完成 → 跳下一节 → 平台弹「还有任务点」→ 点去完成 → 回本节 → 再跳 …
 *
 * 两个根因：
 *   1. readChapterTasks 只认 .posCatalog_active，新版学习通换成了 .chapter_item
 *   2. goNext 只看任务点标记，不看「本节还有没有空白题」
 *
 * 运行：node tests/v3.9.22-loopguard.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const extDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = [
  { label: '扩展版', file: 'content.js' },
  { label: '脚本版', file: 'userscript/yueyue-shuake.user.js' },
];

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function extractFunction(source, name) {
  const pattern = new RegExp(`\\n  (?:async )?function ${name}\\(`);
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

for (const target of TARGETS) {
  console.log(`\n${target.label}`);
  const source = readFileSync(path.join(extDir, target.file), 'utf8');

  // ---------------------------------------------------------------- 根因一
  check(
    'readChapterTasks 认新版 .chapter_item',
    /\.chapter_item/.test(extractFunction(source, 'readChapterTasks')),
  );

  check(
    'readChapterTasks 有多套选择器兜底',
    /ACTIVE_SELECTORS/.test(extractFunction(source, 'readChapterTasks')),
  );

  // ---------------------------------------------------------------- 根因二
  check(
    '存在 countBlankQuestionsInFrame',
    /function countBlankQuestionsInFrame\s*\(/.test(source),
  );

  const goNext = extractFunction(source, 'goNext');
  check(
    'goNext 在跳转前检查空白题',
    /countBlankQuestionsInFrame\(\)/.test(goNext),
  );

  check(
    '空白题存在时不跳转（有 return）',
    /const blank = countBlankQuestionsInFrame\(\);[\s\S]{0,600}?return;/.test(goNext),
  );

  check(
    '空白题闸门受 force 参数控制（手动跳转仍可强制）',
    /if \(!force\) \{[\s\S]{0,400}?countBlankQuestionsInFrame/.test(goNext),
  );

  // ---------------------------------------------------------------- qhy 的判法
  const detect = extractFunction(source, 'detectTaskFinished');
  check(
    'detectTaskFinished 检查 jobUnfinishCount',
    /jobUnfinishCount/.test(detect),
  );
  check(
    'detectTaskFinished 用「已完成」文字兜底',
    /已完成/.test(detect),
  );

  // ---------------------------------------------------------------- 空白题计数逻辑
  const counter = extractFunction(source, 'countBlankQuestionsInFrame');
  check('能识别选中的单选/多选', /input\[type="radio"\]:checked/.test(counter));
  check('能识别学习通新版 num_option 选中态', /num_option/.test(counter));
  check('能识别填空题已填内容', /textarea/.test(counter) && /trim\(\)\.length > 0/.test(counter));
  check('能识别富文本编辑区', /contenteditable/.test(counter));
  check('异常时返回 0 不阻塞跳转', /catch \{\s*return 0;\s*\}/.test(counter));
}

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证（模拟 countBlankQuestionsInFrame）');
const source = readFileSync(path.join(extDir, 'content.js'), 'utf8');
const counterBody = extractFunction(source, 'countBlankQuestionsInFrame');

// 构造最小假 DOM 跑真实函数体
function makeEnv(containers) {
  const isUsable = () => true;
  const document = {
    querySelectorAll(sel) {
      if (sel.includes('.TiMu')) return containers;
      return [];
    },
  };
  const ctx = vm.createContext({ document, isUsable });
  // counterBody 已经包含 `function countBlankQuestionsInFrame() {...}` 整段
  vm.runInContext(`${counterBody}\nthis.countBlankQuestionsInFrame = countBlankQuestionsInFrame;`, ctx);
  return ctx;
}

/** 造一个题目容器 */
function makeQuestion({ chosen = false, spanChosen = false, textValue = '', editableText = '', ariaChosen = false } = {}) {
  return {
    querySelector(sel) {
      if (sel.includes(':checked')) return chosen ? { tagName: 'INPUT' } : null;
      if (sel.includes('num_option')) return spanChosen ? { className: 'num_option cur' } : null;
      if (sel.includes('textarea')) return null;
      if (sel.includes('contenteditable')) return editableText ? { innerText: editableText } : null;
      if (sel.includes('aria-checked')) return ariaChosen ? { tagName: 'LI' } : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('textarea') || sel.includes('input[type="text"]')) {
        return textValue ? [{ value: textValue }] : [{ value: '' }];
      }
      return [];
    },
  };
}

const scenarios = [
  { name: '全空白 3 题 → 计 3', questions: [makeQuestion(), makeQuestion(), makeQuestion()], expect: 3 },
  { name: '单选已选 → 不计', questions: [makeQuestion({ chosen: true })], expect: 0 },
  { name: '学习通 span 选中 → 不计', questions: [makeQuestion({ spanChosen: true })], expect: 0 },
  { name: '填空已填 → 不计', questions: [makeQuestion({ textValue: '五个一' })], expect: 0 },
  { name: '富文本已填 → 不计', questions: [makeQuestion({ editableText: '答案' })], expect: 0 },
  { name: 'aria 选中 → 不计', questions: [makeQuestion({ ariaChosen: true })], expect: 0 },
  { name: '混合：2 空 1 已答 → 计 2', questions: [makeQuestion(), makeQuestion(), makeQuestion({ chosen: true })], expect: 2 },
];

for (const s of scenarios) {
  const ctx = makeEnv(s.questions);
  const got = vm.runInContext('countBlankQuestionsInFrame()', ctx);
  check(s.name, got === s.expect, `得到 ${got}，期望 ${s.expect}`);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
