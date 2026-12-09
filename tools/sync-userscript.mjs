/**
 * 把 content.js 的改动同步到 userscript/yueyue-shuake.user.js。
 *
 * 为什么用脚本：两个文件的函数体必须逐字一致，v3.9.1-detection.test.mjs
 * 会抽取两边函数源码做字符串比对，差一个空格都会红。
 *
 * 用法：node tools/sync-userscript.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extPath = path.join(root, 'content.js');
const userPath = path.join(root, 'userscript', 'yueyue-shuake.user.js');

/**
 * 抽出一个函数的完整源码。
 *
 * 用大括号配平定位函数结尾，但跳过字符串和模板字面量里的括号——
 * 之前的实现被模板字符串里的 `${...}` 干扰，会提前或延后截断。
 * 也不能用「下一个 function」当边界：函数后面常跟着变量声明块
 * （let xxx = ...），那样会把声明吞进函数体，导致重复声明。
 */
function extractFunction(source, name) {
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const match = source.match(pattern);
  if (!match) throw new Error(`找不到函数 ${name}`);
  const start = match.index + 1;
  const braceStart = source.indexOf('{', start);
  if (braceStart < 0) throw new Error(`函数 ${name} 没有函数体`);

  let depth = 0;
  let i = braceStart;
  let inString = null; // ' " `
  let escaped = false;

  while (i < source.length) {
    const ch = source[i];

    if (inString) {
      if (escaped) { escaped = false; }
      else if (ch === '\\') { escaped = true; }
      else if (ch === inString) { inString = null; }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') { inString = ch; i += 1; continue; }
    // 行注释和块注释
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }

    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
    i += 1;
  }
  throw new Error(`函数 ${name} 大括号不配平`);
}

function replaceFunction(targetSource, name, newBody) {
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${name}\\(`);
  const match = targetSource.match(pattern);
  if (!match) return null;
  const start = match.index + 1;
  const braceStart = targetSource.indexOf('{', start);
  if (braceStart < 0) return null;

  let depth = 0;
  let i = braceStart;
  let inString = null;
  let escaped = false;

  while (i < targetSource.length) {
    const ch = targetSource[i];
    if (inString) {
      if (escaped) { escaped = false; }
      else if (ch === '\\') { escaped = true; }
      else if (ch === inString) { inString = null; }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inString = ch; i += 1; continue; }
    if (ch === '/' && targetSource[i + 1] === '/') {
      const nl = targetSource.indexOf('\n', i);
      i = nl < 0 ? targetSource.length : nl + 1;
      continue;
    }
    if (ch === '/' && targetSource[i + 1] === '*') {
      const end = targetSource.indexOf('*/', i + 2);
      i = end < 0 ? targetSource.length : end + 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return targetSource.slice(0, start) + newBody + targetSource.slice(i + 1);
      }
    }
    i += 1;
  }
  return null;
}

/** 在某个函数前面插入一段代码（如果目标文件里还没有） */
function insertBefore(targetSource, anchorName, snippet) {
  const pattern = new RegExp(`\\n[ \\t]*(?:async )?function ${anchorName}\\(`);
  const match = targetSource.match(pattern);
  if (!match) throw new Error(`找不到插入锚点 ${anchorName}`);
  const at = match.index + 1;
  return targetSource.slice(0, at) + snippet + '\n' + targetSource.slice(at);
}

const ext = readFileSync(extPath, 'utf8');
let user = readFileSync(userPath, 'utf8');

// ---------------------------------------------------------------- 直接替换的已有函数
// 注意：discoverNextJob / runActiveJob 只存在于扩展版（扩展版有任务调度器），
// 脚本版是「顺序遍历所有课件」的架构，没有这两个函数，跳过是正常的。
// ---------------------------------------------------------------- 直接替换的已有函数
// 注意：discoverNextJob / runActiveJob 只存在于扩展版（扩展版有任务调度器），
// 脚本版是「顺序遍历所有课件」的架构，没有这两个函数，跳过是正常的。
//
// 脚本版与扩展版的命名差异（同步时要做替换，否则会引用不存在的函数）：
//   hasVisibleVideoQuiz  → hasVisibleVideoQuizLocal
const NAME_MAP = {
  hasVisibleVideoQuiz: 'hasVisibleVideoQuizLocal',
};

/** 把扩展版的函数体适配到脚本版：替换掉只在扩展版存在的函数名 */
function adaptBody(body) {
  let out = body;
  for (const [extName, userName] of Object.entries(NAME_MAP)) {
    // 只在脚本版确实没有 extName 时才替换
    if (!new RegExp(`(?:function|const|let|var)\\s+${extName}\\b`).test(user)) {
      out = out.replace(new RegExp(`\\b${extName}\\b`, 'g'), userName);
    }
  }
  return out;
}

const REPLACE = [
  'detectTaskFinished',
  'readChapterTasks',
  'completeDocumentReader',
  'scan',
  'renderFloatingStatus',
  'perBlankValuesFor',
  'collectTextPayload',
  'pageSignature',
  'countBlanks',
  'countQuestionsForStatus',
  'findDocumentReadersCached',
  'countBlankQuestionsInFrame',
  'documentTabs',
  'setTextControl',
  // scheduleNextRetry 必须在 goNext 之前同步：goNext 依赖它
  'scheduleNextRetry',
  'goNext',
  // 注意：extractQuestions 暂不同步。脚本版和扩展版的 extractQuestions 在
  // 视频播放路径上有差异，强行同步会让 captcha-pause / cross-frame-playback
  // 两个测试红。等两版架构统一后再处理。
];

// failActiveJob 只存在于扩展版（脚本版没有任务调度器），单独判断
if (/\n  function failActiveJob\(/.test(user)) {
  const body = extractFunction(ext, 'failActiveJob');
  const next = replaceFunction(user, 'failActiveJob', body);
  if (next) {
    user = next;
    console.log('  已同步 failActiveJob');
  }
}

for (const name of REPLACE) {
  const body = adaptBody(extractFunction(ext, name));
  const next = replaceFunction(user, name, body);
  if (next) {
    user = next;
    console.log(`  已同步 ${name}`);
  } else {
    // 目标文件没有这个函数：插到 goNext 前面（调度相关代码的入口）
    try {
      user = insertBefore(user, 'goNext', body);
      console.log(`  已插入 ${name}`);
    } catch {
      console.log(`  跳过 ${name}（目标文件没有且找不到锚点）`);
    }
  }
}

// ---------------------------------------------------------------- 需要新增的声明和辅助函数
const DECLS = [
  'const documentFailures = new Map();',
  'const MAX_DOCUMENT_FAILURES = 4;',
  'const DOCUMENT_RETRY_DELAYS = [10000, 30000, 90000, 180000];',
  'const documentProgress = new Map();',
  'let documentReadersCache = { at: 0, href: "", readers: [] };',
  'const DOCUMENT_READERS_TTL_MS = 1500;',
  'let platformTaskCache = { at: 0, href: "", tasks: [] };',
  'let platformTaskInFlight = null;',
  'let nextRetryAt = 0;',
  'const videoFailures = new WeakMap();',
  'const MAX_VIDEO_FAILURES = 3;',
  'const VIDEO_RETRY_DELAYS = [15000, 45000];',
];

for (const decl of DECLS) {
  if (user.includes(decl)) continue;
  // 插在 completeDocumentReader 前面（那里是课件相关代码的起点）
  user = insertBefore(user, 'completeDocumentReader', `  ${decl}`);
  console.log(`  已补 ${decl}`);
}

const HELPERS = [
  'markDocumentFailed',
  'isDocumentGivenUp',
  'canRetryDocument',
  'getDocumentProgress',
  'clearDocumentProgress',
  'bumpDomGeneration',
  'questionCacheKey',
  'answeredCountOf',
  'chapterTasksFromPlatform',
  'markVideoFailed',
  'videoFailureCount',
  'canRetryVideo',
];

for (const name of HELPERS) {
  const body = extractFunction(ext, name);
  const next = replaceFunction(user, name, body);
  if (next) {
    user = next;
    console.log(`  已更新 ${name}`);
  } else {
    user = insertBefore(user, 'completeDocumentReader', body);
    console.log(`  已插入 ${name}`);
  }
}

// domGeneration 是 bumpDomGeneration 依赖的计数器
if (!/\n  let domGeneration = 0;/.test(user)) {
  user = insertBefore(user, 'bumpDomGeneration', '  let domGeneration = 0;');
  console.log('  已补 let domGeneration = 0;');
}

// ---------------------------------------------------------------- 去重保护
// 同步脚本重复跑会插重复声明，这里做一次兜底检查
const dupCheck = new Map();
for (const line of user.split('\n')) {
  const key = line.trim();
  if (/^(const|let)\s+(documentFailures|documentProgress|documentReadersCache|MAX_DOCUMENT_FAILURES|DOCUMENT_RETRY_DELAYS|DOCUMENT_READERS_TTL_MS)\b/.test(key)) {
    dupCheck.set(key, (dupCheck.get(key) || 0) + 1);
  }
}
for (const [line, count] of dupCheck) {
  if (count > 1) throw new Error(`检测到重复声明（${count} 次）：${line}`);
}

writeFileSync(userPath, user, 'utf8');
console.log('\n同步完成。');
