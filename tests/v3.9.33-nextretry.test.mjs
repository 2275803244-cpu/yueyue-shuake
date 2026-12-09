/**
 * v3.9.33：调度链路的三个逻辑缺陷。
 *
 * 用户实测后仍有问题，逐段审查 orchestrate / goNext / fetchPlatformTasks 发现：
 *
 * 1. goNext 里「本节还有待播视频」是裸 return。
 *    readyForNavigation 已经在 orchestrate 里被消费成 false，
 *    视频播完后没有任何东西会再触发 goNext —— 整节停住不动。
 *
 * 2. goNext 有 6 处 `clearTimeout(timer); timer = setTimeout(...)`。
 *    orchestrate 每 220ms 可能重新设 readyForNavigation 并再次调用 goNext，
 *    定时器被不断清掉重设，永远走不完。
 *
 * 3. fetchPlatformTasks 没有并发保护。
 *    TTL 5 秒，但缓存过期瞬间可能同时进来多个调用，并发发多条 GET_CX_STATE，
 *    每条都要在 MAIN world 跑一遍全 frame 脚本。
 *
 * 另外 scan() 也在预取平台数据，和 orchestrate 重复，白白多打一倍请求。
 *
 * 运行：node tests/v3.9.33-nextretry.test.mjs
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
  // 函数体的 { 是「参数列表闭合括号之后的第一个 {」。
  // 不能直接用 indexOf('{')：参数里可能有解构（discoverNextJob({ questions, readers })），
  // 那样会把参数的 { 当成函数体起点。
  const parenStart = source.indexOf('(', start);
  let parenDepth = 0;
  let bodyBrace = -1;
  for (let i = parenStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { bodyBrace = source.indexOf('{', i); break; }
    }
  }
  if (bodyBrace < 0) throw new Error(`函数 ${name} 找不到函数体`);

  let depth = 0, i = bodyBrace, inString = null, escaped = false;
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
const user = readFileSync(path.join(extDir, 'userscript/yueyue-shuake.user.js'), 'utf8');

for (const [label, source] of [['扩展版', content], ['脚本版', user]]) {
  console.log(`\n${label}`);

  const goBody = extractFunction(source, 'goNext');

  // 缺陷 1：裸 return 改成排重试
  check('有待播视频时不裸 return', !/if \(!force && pendingVideos\(\)\.length\) return;/.test(goBody));
  check('有待播视频时排重试', /if \(!force && pendingVideos\(\)\.length\) \{/.test(goBody));
  check('有 scheduleNextRetry 函数', /function scheduleNextRetry\s*\(/.test(source));

  // 缺陷 2：统一重试入口
  const oldRetries = (goBody.match(/quizDeferredNextTimer = setTimeout\(\(\) => goNext\(\)/g) || []).length;
  check('goNext 里不再有裸的定时器重试', oldRetries === 0, `还有 ${oldRetries} 处`);
  const newRetries = (goBody.match(/scheduleNextRetry\(/g) || []).length;
  check('goNext 用 scheduleNextRetry 排重试', newRetries >= 5, `只有 ${newRetries} 处`);

  const retryBody = extractFunction(source, 'scheduleNextRetry');
  check('已有排程不重复排', /if \(quizDeferredNextTimer && nextRetryAt && nextRetryAt <= at\) return;/.test(retryBody));
  check('触发时清空引用', /quizDeferredNextTimer = undefined;/.test(retryBody));
  check('触发前重新置位导航意愿', /readyForNavigation = true;/.test(retryBody));

  // scan 不再重复预取
  const scanBody = extractFunction(source, 'scan');
  check('scan 不重复预取平台数据', !/fetchPlatformTasks\(\)/.test(scanBody));
}

console.log('\n扩展版专属：平台数据并发保护');
const fetchBody = extractFunction(content, 'fetchPlatformTasks');
check('有 in-flight 共享 Promise', /platformTaskInFlight/.test(fetchBody));
check('命中 in-flight 直接返回', /if \(platformTaskInFlight\) return platformTaskInFlight;/.test(fetchBody));
check('完成后清空 in-flight', /platformTaskInFlight = null;/.test(fetchBody));
check('有变量声明', /let platformTaskInFlight = null;/.test(content));

console.log('\n扩展版专属：discoverNextJob 不重复查视频');
const discoverBody = extractFunction(content, 'discoverNextJob');
// 排除注释里的提及，只数真实调用
const codeOnly = discoverBody
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');
const pendingCalls = (codeOnly.match(/pendingVideos\(\)/g) || []).length;
check('pendingVideos 真实调用不超过 2 次', pendingCalls <= 2, `调了 ${pendingCalls} 次`);
check('无视频时跳过全量过滤', /document\.querySelector\("video"\)/.test(discoverBody));

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证：scheduleNextRetry 去重');
function makeRetrySim() {
  let timer = null;
  let nextRetryAt = 0;
  let scheduled = [];
  let fireCount = 0;
  const now = { t: 1000 };
  return {
    now,
    get timer() { return timer; },
    get scheduled() { return scheduled; },
    get fireCount() { return fireCount; },
    scheduleNextRetry(delayMs) {
      const at = now.t + Math.max(200, Number(delayMs) || 1500);
      if (timer && nextRetryAt && nextRetryAt <= at) return false;
      timer = { at };
      nextRetryAt = at;
      scheduled.push(at);
      return true;
    },
    // 模拟时间到达并触发
    fire() {
      if (!timer) return false;
      now.t = timer.at;
      timer = null;
      nextRetryAt = 0;
      fireCount += 1;
      return true;
    },
  };
}

{
  const s = makeRetrySim();
  check('首次排程成功', s.scheduleNextRetry(1500) === true);
  check('更晚的请求不覆盖（保留最早）', s.scheduleNextRetry(3000) === false);
  check('更早的请求会覆盖', s.scheduleNextRetry(500) === true, JSON.stringify(s.scheduled));
}
{
  const s = makeRetrySim();
  s.scheduleNextRetry(1500);
  const first = s.timer.at;
  // 模拟 orchestrate 每 220ms 反复调用 goNext 并请求重试
  for (let i = 0; i < 5; i += 1) {
    s.now.t += 220;
    s.scheduleNextRetry(1500);
  }
  check('反复请求不会推迟首次排程', s.timer.at === first, `原 ${first}，现在 ${s.timer.at}`);
}
{
  const s = makeRetrySim();
  s.scheduleNextRetry(1500);
  s.fire();
  check('触发后清空，允许重新排', s.scheduleNextRetry(1500) === true);
  check('触发计数为 1', s.fireCount === 1);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
