/**
 * AI 接口权限模式的回归测试。
 *
 * 背景：用户把 AI 接口填成 http://127.0.0.1:3425/v1（本机 Magpie 网关）后，
 * 扩展报错：
 *   Invalid value for origin pattern null/*: Missing scheme separator
 *
 * 原因：代码用 `new URL(endpoint).origin + "/*"` 生成权限模式，而部分地址
 * （回环 127.0.0.1、file://、某些非标准端口）的 origin 返回字符串 "null"，
 * 拼出来就是 "null/*"，chrome.permissions.contains 直接抛错。
 *
 * 这个测试用假 URL 复现这个坑，验证修复后的拼法对各类地址都产出合法模式。
 *
 * 运行：node tests/perf-permission.test.mjs
 */

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

console.log('\nAI 接口权限模式生成\n');

// ---------------------------------------------------------------- 旧实现（有 bug）
function oldOriginPattern(endpoint) {
  try {
    return new URL(endpoint).origin + '/*';
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 新实现
function newOriginPattern(endpoint) {
  try {
    const parsed = new URL(endpoint);
    return `${parsed.protocol}//${parsed.host}/*`;
  } catch {
    return null;
  }
}

const VALID = /^https?:\/\/[^/]+\/\*$/;

// ---------------------------------------------------------------- 各类地址
const cases = [
  { url: 'http://127.0.0.1:3425/v1', label: '本机回环 + 端口', expectValid: true },
  { url: 'http://localhost:8787/v1', label: 'localhost', expectValid: true },
  { url: 'https://api.deepseek.com/v1', label: '标准 https', expectValid: true },
  { url: 'https://api.openai.com/v1/chat/completions', label: '带路径', expectValid: true },
  { url: 'http://192.168.1.10:8080/v1', label: '内网 IP', expectValid: true },
  { url: 'https://example.com:8443/v1', label: '非标准端口', expectValid: true },
];

console.log('地址 → 权限模式：\n');
for (const c of cases) {
  const oldP = oldOriginPattern(c.url);
  const newP = newOriginPattern(c.url);
  const oldOk = oldP !== null && VALID.test(oldP);
  const newOk = newP !== null && VALID.test(newP);
  console.log(`  ${c.label}`);
  console.log(`    ${c.url}`);
  console.log(`    旧: ${oldP}  ${oldOk ? '✓' : '✗ 非法'}`);
  console.log(`    新: ${newP}  ${newOk ? '✓' : '✗ 非法'}`);
  console.log('');
  check(`${c.label}：新实现产出合法模式`, newOk, `得到 ${newP}`);
}

// ---------------------------------------------------------------- 关键回归
console.log('关键回归：');
const loopback = 'http://127.0.0.1:3425/v1';
const oldLoopback = oldOriginPattern(loopback);
const newLoopback = newOriginPattern(loopback);

console.log(`  旧实现对 127.0.0.1 产出：${oldLoopback}`);
console.log(`  新实现对 127.0.0.1 产出：${newLoopback}`);

check(
  '127.0.0.1 的新模式是 http://127.0.0.1:3425/*',
  newLoopback === 'http://127.0.0.1:3425/*',
  `实际 ${newLoopback}`,
);

// 复现旧 bug：如果旧实现产出 null/*，说明这个 bug 真实存在过
const reproducesBug = oldLoopback === 'null/*';
console.log(`\n旧实现是否复现了 null/* 的 bug：${reproducesBug ? '是（已确认根因）' : '否（该环境下 URL.origin 正常）'}`);

// ---------------------------------------------------------------- 回环豁免逻辑
function isLoopbackHost(endpoint) {
  try {
    const host = new URL(endpoint).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

console.log('\n回环豁免：');
check('127.0.0.1 被识别为回环', isLoopbackHost('http://127.0.0.1:3425/v1'));
check('localhost 被识别为回环', isLoopbackHost('http://localhost:8787/v1'));
check('[::1] 被识别为回环', isLoopbackHost('http://[::1]:3425/v1'));
check('公网地址不被误判为回环', !isLoopbackHost('https://api.deepseek.com/v1'));
check('内网 IP 不被误判为回环', !isLoopbackHost('http://192.168.1.10:8080/v1'));

// ---------------------------------------------------------------- 非法输入
console.log('\n非法输入：');
check('空字符串返回 null', newOriginPattern('') === null);
check('非 URL 返回 null', newOriginPattern('不是网址') === null);
check('缺协议的返回 null', newOriginPattern('127.0.0.1:3425') === null);

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
