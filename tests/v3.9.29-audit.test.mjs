/**
 * v3.9.29 全链路审查：锁住这次发现的 6 个问题。
 *
 * 审查方式：读源码 + 验证状态机不变量，而不是只跑单元测试。
 *
 * 发现的问题：
 *   1. failActiveJob 里视频一次失败就永久拉黑（ignoredVideos），网络抖动就丢任务点
 *   2. 视频失败无条件 readyForNavigation=true，视频没播完就翻页
 *   3. 时间片模式下 scrollSteps 跨轮累积，40 屏预算被前面几页吃光
 *   4. 翻页后 scrollSteps 不归零
 *   5. 翻页不消耗 slicedSteps，纯分页 PPT 让时间片机制完全失效
 *   6. orchestrate 用未缓存的 findDocumentReaders，抵消了性能优化
 *
 * 运行：node tests/v3.9.29-audit.test.mjs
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

const content = readFileSync(path.join(extDir, 'content.js'), 'utf8');

/** 用大括号配平抽函数，跳过字符串和注释 */
function extractFunction(source, name) {
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const match = source.match(pattern);
  if (!match) throw new Error(`找不到函数 ${name}`);
  const start = match.index + 1;
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  let i = braceStart;
  let inString = null;
  let escaped = false;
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

console.log('\n问题 1：视频失败不再一次拉黑');
const failBody = extractFunction(content, 'failActiveJob');
check('有 videoFailures 计数', /markVideoFailed|videoFailures\.get/.test(failBody));
check('有失败上限判断', /count >= MAX_VIDEO_FAILURES/.test(failBody));
check('达上限才 ignoredVideos.add', /count >= MAX_VIDEO_FAILURES[\s\S]{0,200}?ignoredVideos\.add/.test(failBody));
check('未达上限时状态是 waiting 而非 error', /state: "waiting", detail: `\$\{reason\}，\$\{Math\.round\(delay \/ 1000\)\} 秒后重试`/.test(failBody));

console.log('\n问题 2：视频没播完不翻页');
// failActiveJob 末尾有一处无条件的 readyForNavigation = true，那是给 document/quiz
// 分支用的；视频分支在达上限时自己赋值后 return，未达上限时也 return 但不赋值。
// 所以关键是：视频分支内部的那次赋值必须在「达上限」之后。
const videoBranch = failBody.slice(failBody.indexOf('job.kind === "video"'), failBody.indexOf('job.kind === "document"'));
check('视频分支里 readyForNavigation 只赋值一次', (videoBranch.match(/readyForNavigation = true/g) || []).length === 1, `出现 ${(videoBranch.match(/readyForNavigation = true/g) || []).length} 次`);
check('该赋值在达上限分支之后', /count >= MAX_VIDEO_FAILURES[\s\S]*readyForNavigation = true/.test(videoBranch));
check('未达上限的分支只设 waiting 不设导航', /} else \{[\s\S]{0,200}?state: "waiting"[\s\S]{0,120}?\}/.test(videoBranch) && !/\} else \{[\s\S]{0,300}?readyForNavigation/.test(videoBranch));

console.log('\n问题 3-5：课件循环');
const docBody = extractFunction(content, 'completeDocumentReader');
check('循环条件用 || 不是 &&（滚动或翻页任一耗尽才停）', /scrollSteps >= MAX_SCROLL_STEPS \|\| pageClicks >= MAX_PAGE_CLICKS/.test(docBody));
check('滚动用 >= 不是 >', /if \(scrollSteps >= MAX_SCROLL_STEPS\) break;/.test(docBody));
check('页签翻页后 scrollSteps 归零', /pageClicks \+= 1;[\s\S]{0,200}?scrollSteps = 0;/.test(docBody));
check('页签翻页消耗 slicedSteps', /pageClicks \+= 1;[\s\S]{0,150}?slicedSteps \+= 1;/.test(docBody));
check('按钮翻页消耗 slicedSteps', /const beforeSignature[\s\S]{0,300}?slicedSteps \+= 1;/.test(docBody));
check('按钮翻页后 scrollSteps 归零', /slicedSteps \+= 1;[\s\S]{0,150}?scrollSteps = 0;/.test(docBody));
check('无重复的进度保存语句', (docBody.match(/progress\.pageClicks = pageClicks/g) || []).length <= 3, `出现 ${(docBody.match(/progress\.pageClicks = pageClicks/g) || []).length} 次`);

console.log('\n问题 6：orchestrate 用缓存版');
const orchBody = extractFunction(content, 'orchestrate');
check('用 findDocumentReadersCached', /findDocumentReadersCached\(\)/.test(orchBody));
check('不用未缓存的 findDocumentReaders()', !/[^d]findDocumentReaders\(\)/.test(orchBody));

console.log('\n状态机不变量');
check('orchestratorRunning 在 finally 释放', /finally \{\s*orchestratorRunning = false;/.test(content));
check('导航意愿只在允许导航时消费', /if \(readyForNavigation && settings\.autoNext && !nextInProgress && !userStopped\) \{[\s\S]{0,200}?readyForNavigation = false;/.test(content));
check('documentSliceActiveUntil 有声明', /let documentSliceActiveUntil = 0;/.test(content));
check('视频超时判定豁免课件时间片', /Date\.now\(\) < documentSliceActiveUntil/.test(content));
check('extractQuestions 先查缓存再解码字体', /const cacheKey = questionCacheKey\(aiConfig\);[\s\S]{0,300}?await cxEnsureDecoding\(\);/.test(content));

console.log('\n定时器审计');
const intervals = (content.match(/setInterval\(/g) || []).length;
const timers = (content.match(/setTimeout\(/g) || []).length;
console.log(`  setInterval ${intervals} 个，setTimeout ${timers} 个`);
check('setInterval 只有 2 个主循环（orchestrate / scan）', intervals === 4, `实际 ${intervals}（含 2 个心跳）`);
check('两个主循环在初始化时启动', /setInterval\(orchestrate, 1000\)/.test(content) && /setInterval\(scan, 3500\)/.test(content));

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
