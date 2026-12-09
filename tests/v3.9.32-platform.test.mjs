/**
 * 平台数据源优先（chapterTasksFromPlatform）的回归测试。
 *
 * 背景：DOM 扫目录只能看到「平台渲染出来的东西」。新版学习通常把完成状态
 * 写在脚本数据（mArg 的 attachments）里而不是 class 上，扫不到就是
 * 「任务点清单读不到」。
 *
 * 我们已经有 GET_CX_STATE 在 MAIN world 解析 mArg，但只用于视频完成判定。
 * v3.9.32 起 readChapterTasks 优先用这份数据，DOM 扫描降为兜底。
 *
 * 参考大学搜题酱：它的 CX_TASK_CATALOG 也是基于 attachments 的 module 字段
 * 判断任务类型，不扫 DOM。
 *
 * 运行：node tests/v3.9.32-platform.test.mjs
 */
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

for (const target of TARGETS) {
  console.log(`\n${target.label}`);
  const source = readFileSync(path.join(extDir, target.file), 'utf8');

  check('存在 chapterTasksFromPlatform', /function chapterTasksFromPlatform\s*\(/.test(source));
  const readBody = extractFunction(source, 'readChapterTasks');
  check('readChapterTasks 优先读平台数据', /chapterTasksFromPlatform\(platformTaskCache\.tasks\)/.test(readBody));
  check('平台数据为空才走 DOM', /if \(fromPlatform\) return fromPlatform/.test(readBody));

  const body = extractFunction(source, 'chapterTasksFromPlatform');
  check('按 module 判断任务类型', /video\|audio\|flash/.test(body));
  check('识别作业模块', /work\|exam\|homework/.test(body));
  check('完成判定用 isPassed', /task\.isPassed/.test(body));
  check('视频类允许「进度已满」算完成', /studied >= duration - 3/.test(body));
  check('非任务点附件不算未完成', /if \(!task\.job\)/.test(body));
  check('返回 allFinished 供完成判定用', /allFinished:/.test(body));
  check('返回 source 标记来源', /source: "platform"/.test(body));

  // scan 里的预取已在 v3.9.33 移除：orchestrate 每 220ms 已经在拉，scan 再拉
  // 会多打一倍 GET_CX_STATE。改为验证 orchestrate 里有预取。
  // 脚本版没有 orchestrate（它没有任务调度器），跳过这两条。
  const scanBody = extractFunction(source, 'scan');
  check('scan 不再重复预取', !/fetchPlatformTasks\(\)/.test(scanBody));
  if (target.label === '扩展版') {
    const orchBody = extractFunction(source, 'orchestrate');
    check('orchestrate 预取平台数据', /fetchPlatformTasks\(\)/.test(orchBody));
    check('fetchPlatformTasks 有并发保护', /platformTaskInFlight/.test(source));
  }
}

// ---------------------------------------------------------------- 行为验证
console.log('\n行为验证（chapterTasksFromPlatform）');
const content = readFileSync(path.join(extDir, 'content.js'), 'utf8');
const body = extractFunction(content, 'chapterTasksFromPlatform');
const ctx = vm.createContext({
  normalizeText: (v) => String(v ?? '').replace(/\s+/g, ' ').trim(),
});
vm.runInContext(`${body}\nthis.chapterTasksFromPlatform = chapterTasksFromPlatform;`, ctx);
const run = (tasks) => vm.runInContext('chapterTasksFromPlatform', ctx)(tasks);

{
  const r = run(null);
  check('null 输入 → null（走 DOM 兜底）', r === null);
}
{
  const r = run([]);
  check('空数组 → null', r === null);
}
{
  const r = run([
    { jobid: 'j1', module: 'insertvideo', name: '视频1', job: true, isPassed: true },
    { jobid: 'j2', module: 'insertdoc', name: '课件1', job: true, isPassed: true },
  ]);
  check('2 个都完成 → allFinished=true', r && r.allFinished === true, JSON.stringify(r));
  check('done=2 total=2', r && r.done === 2 && r.total === 2, JSON.stringify(r));
}
{
  const r = run([
    { jobid: 'j1', module: 'insertvideo', name: '视频1', job: true, isPassed: false, duration: 600, studyTotal: 600 },
  ]);
  check('视频进度已满（600/600）→ 算完成', r && r.allFinished === true, JSON.stringify(r));
}
{
  const r = run([
    { jobid: 'j1', module: 'insertvideo', name: '视频1', job: true, isPassed: false, duration: 600, studyTotal: 300 },
  ]);
  check('视频进度一半（300/600）→ 未完成', r && r.allFinished === false, JSON.stringify(r));
  check('pending 里有这条', r && r.pending.length === 1, JSON.stringify(r?.pending));
}
{
  const r = run([
    { jobid: 'j1', module: 'insertvideo', name: '视频1', job: true, isPassed: true },
    { jobid: 'j2', module: 'workid', name: '章节测验', job: true, isPassed: false },
  ]);
  check('视频完成 + 作业未完成 → allFinished=false', r && r.allFinished === false, JSON.stringify(r));
  check('done=1 pending=1', r && r.done === 1 && r.pending.length === 1, JSON.stringify(r));
  check('pending 标注了类型', r && /作业/.test(r.pending[0]), JSON.stringify(r?.pending));
}
{
  const r = run([
    { jobid: 'j1', module: 'insertdoc', name: '附件', job: false },
  ]);
  check('非任务点（job=false）→ 算完成', r && r.allFinished === true, JSON.stringify(r));
}
{
  const r = run([{ mid: 'm1', module: 'insertvideo', name: '无jobid但有mid', job: true, isPassed: true }]);
  check('只有 mid 也算有效任务点', r && r.total === 1, JSON.stringify(r));
}
{
  const r = run([{ jobid: '', mid: '' }]);
  check('无 jobid 无 mid → null', r === null);
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
