/**
 * 状态上报完整性测试。
 *
 * 用户反馈两个现象：
 *   1. 题目做了但浮窗显示 0 题
 *   2. 浮窗显示「模型 未配置」
 *
 * 根因：
 *   1. scan() 上报状态时只带 videoCount / documentCount，漏了 questionCount。
 *      background 的 aggregateFrameStatuses 靠各 frame 累加 questionCount，
 *      漏上报就意味着汇总永远是 0 —— work 页识别出 5 题，浮窗还是 0。
 *   2. renderFloatingStatus 的模型提示只在初始化时刷新一次，如果那时 storage
 *      还没写入（或 onChanged 没触发），就一直停在「未配置」。
 *
 * 运行：node tests/v3.9.23-status.test.mjs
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
  // 缩进不固定：content.js 里是 2 空格，background.js 顶层是 0 空格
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

for (const target of TARGETS) {
  console.log(`\n${target.label}`);
  const source = readFileSync(path.join(extDir, target.file), 'utf8');

  // ---------------------------------------------------------------- bug 1
  const scanBody = extractFunction(source, 'scan');
  check('scan 里计算了 detectedQuestionCount', /detectedQuestionCount/.test(scanBody));
  check(
    'scan 的 publishStatus 带上 questionCount',
    /publishStatus\(\{[\s\S]{0,800}?questionCount:\s*detectedQuestionCount/.test(scanBody),
  );
  check(
    'scan 的消息文案会提到题数',
    /道题/.test(scanBody),
  );

  // countQuestionsForStatus 存在且能识别各类控件
  check('存在 countQuestionsForStatus', /function countQuestionsForStatus\s*\(/.test(source));
  const counter = extractFunction(source, 'countQuestionsForStatus');
  check('计数用 questionSelector', /questionSelector/.test(counter));
  check('只统计含可填控件的容器', /input\[type="radio"\]/.test(counter));
  check('做了嵌套去重', /contains\(other\)/.test(counter));
  check('异常时返回 0', /catch/.test(counter));

  // ---------------------------------------------------------------- bug 2
  const renderBody = extractFunction(source, 'renderFloatingStatus');
  check('renderFloatingStatus 有兜底刷新', /refreshAiHint\(\)/.test(renderBody));
  check('兜底刷新有限流', /lastAiHintRefreshAt/.test(renderBody));
}

// ---------------------------------------------------------------- 汇总逻辑
console.log('\n汇总逻辑（background.aggregateFrameStatuses）');
const bg = readFileSync(path.join(extDir, 'background.js'), 'utf8');
const agg = extractFunction(bg, 'aggregateFrameStatuses');
check('questionCount 跨 frame 累加', /questionCount = items\.reduce/.test(agg));
check('返回值包含 questionCount', /questionCount,/.test(agg));

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证（模拟 countQuestionsForStatus）');
const source = readFileSync(path.join(extDir, 'content.js'), 'utf8');
const counterBody = extractFunction(source, 'countQuestionsForStatus');

function makeEnv(questionNodes) {
  const settings = {
    questionSelector: '.TiMu, .questionLi',
  };
  const isUsable = () => true;
  const questionCache = { key: '', at: 0, questions: [] };
  const QUESTION_CACHE_TTL_MS = 1500;
  const document = {
    querySelectorAll(sel) {
      if (sel.includes('.TiMu')) return questionNodes.filter((n) => n.type === 'TiMu');
      if (sel.includes('.questionLi')) return questionNodes.filter((n) => n.type === 'questionLi');
      return [];
    },
  };
  const ctx = vm.createContext({ document, isUsable, settings, questionCache, QUESTION_CACHE_TTL_MS });
  vm.runInContext(`${counterBody}\nthis.countQuestionsForStatus = countQuestionsForStatus;`, ctx);
  return ctx;
}

function makeNode(type, { hasControl = true, children = [] } = {}) {
  return {
    type,
    children,
    querySelector(sel) {
      if (!hasControl) return null;
      if (sel.includes('input[type="radio"]')) return { tagName: 'INPUT' };
      return null;
    },
    contains(other) {
      if (other === this) return true;
      return this.children.includes(other);
    },
  };
}

// 3 个独立题目
const q1 = makeNode('TiMu');
const q2 = makeNode('questionLi');
const q3 = makeNode('TiMu');
{
  const ctx = makeEnv([q1, q2, q3]);
  const got = vm.runInContext('countQuestionsForStatus()', ctx);
  check('3 道独立题 → 计 3', got === 3, `得到 ${got}`);
}

// 无控件的容器不算题
{
  const ctx = makeEnv([makeNode('TiMu', { hasControl: false })]);
  const got = vm.runInContext('countQuestionsForStatus()', ctx);
  check('无控件容器不算题', got === 0, `得到 ${got}`);
}

// 嵌套：外层包内层，只算内层 1 道
{
  const inner = makeNode('TiMu');
  const outer = makeNode('questionLi', { children: [inner] });
  const ctx = makeEnv([outer, inner]);
  const got = vm.runInContext('countQuestionsForStatus()', ctx);
  check('嵌套容器只算 1 道', got === 1, `得到 ${got}`);
}

// 缓存命中：直接返回缓存长度
{
  const ctx = makeEnv([q1, q2]);
  ctx.questionCache = { key: 'x', at: Date.now(), questions: [{}, {}, {}, {}, {}] };
  const got = vm.runInContext('countQuestionsForStatus()', ctx);
  check('缓存命中直接返回长度 5', got === 5, `得到 ${got}`);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
