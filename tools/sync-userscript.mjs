/**
 * 把 content.js 里的三处改动同步到 userscript/yueyue-shuake.user.js。
 *
 * 为什么用脚本而不是手改：两个文件的函数体必须逐字一致，
 * v3.9.1-detection.test.mjs 会抽取两边的函数源码做字符串比对，
 * 任何一处不同都会让测试红。
 *
 * 用法：node tools/sync-userscript.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extPath = path.join(root, 'content.js');
const userPath = path.join(root, 'userscript', 'yueyue-shuake.user.js');

/** 按大括号配平抽出函数（含前面的 async 和缩进） */
function extractFunction(source, name) {
  const pattern = new RegExp(`\\n  (?:async )?function ${name}\\(`);
  const match = source.match(pattern);
  if (!match) throw new Error(`找不到函数 ${name}`);
  const start = match.index + 1;
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${name} 大括号不配平`);
}

/** 用新函数体替换目标文件里的同名函数 */
function replaceFunction(targetSource, name, newBody) {
  const pattern = new RegExp(`\\n  (?:async )?function ${name}\\(`);
  const match = targetSource.match(pattern);
  if (!match) throw new Error(`目标文件里找不到函数 ${name}`);
  const start = match.index + 1;
  const braceStart = targetSource.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < targetSource.length; i += 1) {
    if (targetSource[i] === '{') depth += 1;
    else if (targetSource[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) throw new Error(`目标函数 ${name} 大括号不配平`);
  return targetSource.slice(0, start) + newBody + targetSource.slice(end);
}

const ext = readFileSync(extPath, 'utf8');
let user = readFileSync(userPath, 'utf8');

// 1. 同步 detectTaskFinished 和 readChapterTasks（已有函数，直接替换）
for (const name of ['detectTaskFinished', 'readChapterTasks']) {
  const body = extractFunction(ext, name);
  user = replaceFunction(user, name, body);
  console.log(`  已同步 ${name}`);
}

// 2. 新增 countBlankQuestionsInFrame（目标文件里还没有）
if (!/function countBlankQuestionsInFrame\s*\(/.test(user)) {
  const body = extractFunction(ext, 'countBlankQuestionsInFrame');
  // 插在 goNext 前面，并保持 2 空格缩进（与 content.js 一致）。
  // 注意：goNext 前面可能已经有注释行，要插在注释之前，不能把注释和函数拆开。
  const anchorMatch = user.match(/\n((?:[ \t]*\/\/[^\n]*\n)*)([ \t]*)async function goNext\(/);
  if (!anchorMatch) throw new Error('目标文件里找不到 goNext 作为插入锚点');
  const commentBlock = anchorMatch[1];
  const insertAt = anchorMatch.index + 1;
  const insertion = `${body}\n\n${commentBlock}`;
  user = user.slice(0, insertAt) + insertion + user.slice(insertAt + commentBlock.length);
  console.log('  已插入 countBlankQuestionsInFrame');
} else {
  const body = extractFunction(ext, 'countBlankQuestionsInFrame');
  user = replaceFunction(user, 'countBlankQuestionsInFrame', body);
  console.log('  已更新 countBlankQuestionsInFrame');
}

// 3. goNext 里新增的「空白题不许跳」闸门
if (!/countBlankQuestionsInFrame\(\)/.test(user.replace(/function countBlankQuestionsInFrame[\s\S]*?\n  \}/, ''))) {
  const gate = `    // 死循环防护：本节还留着空白题（作业/测验页），就不能跳下一节。
    // 否则会出现「判定完成 → 跳转 → 平台弹窗说还有任务点 → 点去完成 → 回到本节 → 再跳」
    // 的无限往复，用户看到的就是「卡住了」。空白题必须先处理（答题或手动跳过）。
    if (!force) {
      const blank = countBlankQuestionsInFrame();
      if (blank > 0) {
        updateTask("navigation", {
          label: "切换下一节",
          type: "navigation",
          state: "waiting",
          detail: \`本节还有 \${blank} 道题未作答，先处理题目再跳转\`
        });
        publishStatus({ phase: "answering", message: \`本节还有 \${blank} 道题没答，已暂停跳转\` });
        clearTimeout(quizDeferredNextTimer);
        quizDeferredNextTimer = setTimeout(() => goNext(), 3000);
        return;
      }
    }
    if (handleIncompleteTaskDialog()) return;`;
  if (!/if \(handleIncompleteTaskDialog\(\)\) return;/.test(user)) {
    throw new Error('目标文件里找不到 handleIncompleteTaskDialog 锚点');
  }
  user = user.replace('    if (handleIncompleteTaskDialog()) return;', gate);
  console.log('  已插入空白题闸门');
} else {
  console.log('  空白题闸门已存在，跳过');
}

writeFileSync(userPath, user, 'utf8');
console.log('\n同步完成。');
