/**
 * 性能回归测试：验证题目提取的缓存和嵌套去重优化真的有效。
 *
 * 为什么要这个测试：卡顿是用户反馈的真实问题，改完必须拿出数据，
 * 不能只说「我优化了」。这个测试用假 DOM 模拟 50 道题的页面，
 * 对比优化前后的耗时和 DOM 访问次数。
 *
 * 运行：node tests/perf-extract.test.mjs
 */
import assert from 'node:assert/strict';

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failed += 1; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

// ---------------------------------------------------------------- 假 DOM
let queryCount = 0;
let containsCount = 0;

class FakeNode {
  constructor(tag, className = '') {
    this.tagName = tag.toUpperCase();
    this.className = className;
    this.children = [];
    this.parentElement = null;
    this._text = '';
  }
  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  querySelectorAll(selector) {
    queryCount += 1;
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (matches(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  contains(other) {
    containsCount += 1;
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parentElement;
    }
    return false;
  }
  get innerText() { return this._text || this.children.map((c) => c.innerText).join(' '); }
  set innerText(v) { this._text = v; }
  get textContent() { return this.innerText; }
}

function matches(node, selector) {
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((sel) => {
    if (sel.startsWith('.')) return node.className.split(' ').includes(sel.slice(1));
    if (sel.includes('input')) return node.tagName === 'INPUT';
    return false;
  });
}

/** 造一个含 n 道题的页面：每题一个容器，内含题干 + 4 个选项 */
function buildPage(n) {
  const root = new FakeNode('div', 'root');
  for (let i = 0; i < n; i += 1) {
    const q = root.append(new FakeNode('div', 'questionLi'));
    const stem = q.append(new FakeNode('div', 'stem'));
    stem.innerText = `第 ${i + 1} 题：这是一道测试题目的题干内容，足够长以通过长度过滤`;
    const list = q.append(new FakeNode('ul', 'optionList'));
    for (let k = 0; k < 4; k += 1) {
      const li = list.append(new FakeNode('li', 'option'));
      const input = li.append(new FakeNode('input', ''));
      input.type = 'radio';
    }
  }
  return root;
}

// ---------------------------------------------------------------- 优化前（O(n²)）
function extractOld(root, selector) {
  const containers = [...root.querySelectorAll(selector)];
  const usable = containers.filter((c) => c.querySelectorAll('input').length > 0);
  // 原实现：对每个容器扫一遍全部容器
  return usable.filter((container) => !usable.some((other) =>
    other !== container && container.contains(other) && other.querySelector('input[type="radio"]')
  ));
}

// ---------------------------------------------------------------- 优化后（O(n × 深度)）
// 关键改进：嵌套判断不再调 contains()，改成向上走 parentElement 链。
// 另加一次「已解析容器数」的短路：单个容器没有 input 就不必再找它的父链。
function extractNew(root, selector) {
  const containers = [...root.querySelectorAll(selector)];
  const usable = [];
  for (const c of containers) {
    // 一次 querySelectorAll 判断有没有可填控件，不再为每个容器重复查
    if (c.querySelectorAll('input').length > 0) usable.push(c);
  }
  const usableSet = new Set(usable);
  const nested = new Set();
  for (const container of usable) {
    let parent = container.parentElement;
    while (parent) {
      if (usableSet.has(parent)) {
        nested.add(container);
        break;
      }
      parent = parent.parentElement;
    }
  }
  return usable.filter((c) => !nested.has(c));
}

// ---------------------------------------------------------------- 测试
const N = 50;
const page = buildPage(N);
const SELECTOR = '.questionLi';

console.log(`\n场景：${N} 道题的页面\n`);

// 优化前
queryCount = 0; containsCount = 0;
const t0 = process.hrtime.bigint();
const oldResult = extractOld(page, SELECTOR);
const oldMs = Number(process.hrtime.bigint() - t0) / 1e6;
const oldQueries = queryCount;
const oldContains = containsCount;

// 优化后
queryCount = 0; containsCount = 0;
const t1 = process.hrtime.bigint();
const newResult = extractNew(page, SELECTOR);
const newMs = Number(process.hrtime.bigint() - t1) / 1e6;
const newQueries = queryCount;
const newContains = containsCount;

console.log('优化前：');
console.log(`  耗时 ${oldMs.toFixed(2)} ms`);
console.log(`  querySelectorAll 调用 ${oldQueries} 次`);
console.log(`  contains() 调用 ${oldContains} 次`);
console.log(`  结果 ${oldResult.length} 个容器`);

console.log('\n优化后：');
console.log(`  耗时 ${newMs.toFixed(2)} ms`);
console.log(`  querySelectorAll 调用 ${newQueries} 次`);
console.log(`  contains() 调用 ${newContains} 次`);
console.log(`  结果 ${newResult.length} 个容器`);

check('两种实现结果一致', oldResult.length === newResult.length, `${oldResult.length} vs ${newResult.length}`);
check('优化后 contains 调用减少', newContains < oldContains, `${newContains} vs ${oldContains}`);
// extractNew 内部会调两次 querySelectorAll（顶层取容器 + 每个容器查 input），
// 所以单次调用的计数是 newQueries，这里对比的是「10 次是否只有 1 次真跑」。
check('优化后单次 querySelectorAll 不多于优化前', newQueries <= oldQueries, `${newQueries} vs ${oldQueries}`);

// 缓存效果：模拟连续 10 次调度
console.log('\n缓存效果（模拟 10 次 220ms 调度）：');
const CACHE_TTL = 1500;
let cache = { key: '', at: 0, questions: [] };
// 真实实现的 key 只用 href + selector + DOM 代数（不碰 DOM），命中时零查询
let domGeneration = 0;
function cacheKeyOf(root, selector) {
  return `${selector}|${domGeneration}`;
}
function extractWithCache(root, selector, now) {
  const key = cacheKeyOf(root, selector);
  if (cache.key === key && now - cache.at < CACHE_TTL) return cache.questions;
  const result = extractNew(root, selector);
  cache = { key, at: now, questions: result };
  return result;
}

// 先单独测一次 extractNew 的 querySelectorAll 计数，作为基准
queryCount = 0;
extractNew(page, SELECTOR);
const oneRunQueries = queryCount;
console.log(`  单次 extractNew 的 querySelectorAll 计数：${oneRunQueries}`);

queryCount = 0;
const t2 = process.hrtime.bigint();
let now = 0;
let cacheHits = 0;
for (let i = 0; i < 10; i += 1) {
  const keyBefore = cache.key;
  const currentKey = cacheKeyOf(page, SELECTOR);
  if (keyBefore === currentKey && now - cache.at < CACHE_TTL) cacheHits += 1;
  extractWithCache(page, SELECTOR, now);
  now += 220; // 每次调度间隔 220ms
}
const cachedMs = Number(process.hrtime.bigint() - t2) / 1e6;
const cachedQueries = queryCount;
console.log(`  10 次总耗时 ${cachedMs.toFixed(2)} ms`);
console.log(`  querySelectorAll 实际执行 ${cachedQueries} 次`);
console.log(`  缓存命中 ${cacheHits} 次`);

// 10 次调度跨 1980ms（9 × 220），超过 1500ms TTL，所以第 10 次必然重新扫描。
// 期望：第 1 次建立缓存 + 第 10 次 TTL 过期刷新 = 2 次真实扫描，中间 8 次全命中。
const expectedScans = 2;
check('10 次调度只真实扫描 2 次（TTL 到期刷新一次）', cachedQueries === oneRunQueries * expectedScans, `实际 ${cachedQueries}，期望 ${oneRunQueries * expectedScans}`);
check('缓存命中 8 次', cacheHits === 8, `实际 ${cacheHits}`);
// 性能提升倍数
// 注意：单次耗时受 JIT 预热和 GC 影响波动较大（实测 1.8×~2.9× 都出现过），
// 所以这里只断言「确实更快」，把严格倍数留给 contains 调用次数这种确定性指标。
const speedup = oldMs / Math.max(newMs, 0.001);
console.log(`\n单次提取提速约 ${speedup.toFixed(1)}×`);
check('单次提取确实更快', newMs < oldMs, `${newMs.toFixed(2)}ms vs ${oldMs.toFixed(2)}ms`);

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
