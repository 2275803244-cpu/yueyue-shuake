import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../content.js", import.meta.url), "utf8");

function extractFunction(name) {
  const start = source.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`找不到函数 ${name}`);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n  (?:async )?function [A-Za-z_$][\w$]*\(/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function makeHarness(videos, overrides = {}) {
  let now = 1750000000000;
  const playCalls = [];
  const sandboxRef = {};
  // 时间推进钩子：冷却机制需要测试能跨过 nextAt
  const advanceTo = (t) => { now = Math.max(now, t); };
  const sandbox = {
    console, JSON, Math, Object, Array, Number, String, Boolean, Set, Map, WeakSet, WeakMap, Promise, RegExp, Error,
    Date: { now: () => now },
    location: { href: "https://mooc1.chaoxing.com/study?chapterId=1" },
    settings: { enabled: true, autoAnswer: false, autoReadDocuments: false, autoResume: true },
    document: { querySelectorAll: (selector) => selector === "video" ? videos : [] },
    ignoredVideos: new WeakSet(),
    // v3.9.28 起课件失败改成带冷却的重试表，不再是永久黑名单
    documentFailures: new Map(),
    MAX_DOCUMENT_FAILURES: 4,
    DOCUMENT_RETRY_DELAYS: [10000, 30000, 90000, 180000],
    markDocumentFailed: () => ({ count: 1, delay: 10000 }),
    isDocumentGivenUp: () => false,
    canRetryDocument: () => true,
    // 视频失败计数（v3.9.32：改成带冷却的重试表）
    videoFailures: new WeakMap(),
    MAX_VIDEO_FAILURES: 3,
    VIDEO_RETRY_DELAYS: [15000, 45000],
    markVideoFailed: (el) => {
      const store = sandboxRef.videoFailures;
      const prev = store.get(el) || { count: 0 };
      const count = prev.count + 1;
      const delay = [15000, 45000][Math.min(count - 1, 1)];
      store.set(el, { count, nextAt: now + delay });
      return { count, delay };
    },
    videoFailureCount: (el) => (sandboxRef.videoFailures.get(el) || { count: 0 }).count,
    canRetryVideo: (el) => {
      const rec = sandboxRef.videoFailures.get(el);
      if (!rec) return true;
      if (rec.count >= 3) return false;
      return now >= rec.nextAt;
    },
    // 课件时间片占位截止时间（v3.9.29）
    documentSliceActiveUntil: 0,
    completedDocumentReaders: new Set(),
    ignoredQuizFingerprints: new Set(),
    completedQuizJobs: new Set(),
    videoTaskIds: new WeakMap(videos.map((video, index) => [video, `video:${index + 1}`])),
    activeJob: null,
    readyForNavigation: false,
    forceNextAfterFailure: false,
    userStopped: false,
    suspendVideoForQuiz: false,
    aiRetryNotBefore: 0,
    MAX_QUIZ_JOB_ATTEMPTS: 3,
    VIDEO_JOB_STALL_MS: 180000,
    playVideo: async (video) => { playCalls.push(video); video.paused = false; return true; },
    watchPlayback() {},
    anotherFramePlaying: async () => false,
    reportPlaybackState() {},
    reportVideoQuizState() {},
    clearStallWatch() {},
    completeDocumentReader: async () => false,
    answerQuestions: async () => ({ complete: false }),
    logEvent() {},
    updateTask() {},
    shortFingerprint: (value) => String(value.length),
    ...overrides
  };
  sandbox.globalThis = sandbox;
  sandbox.__advanceTo = advanceTo;
  Object.assign(sandboxRef, sandbox);
  vm.createContext(sandbox);
  const names = [
    "pendingVideos", "quizFingerprintFor", "discoverNextJob", "finishActiveJob",
    "failActiveJob", "runActiveJob"
  ];
  vm.runInContext(names.map(extractFunction).join("\n"), sandbox);
  return {
    sandbox,
    playCalls,
    advance(ms) { now += ms; },
    api: vm.runInContext("({ discoverNextJob, runActiveJob, pendingVideos })", sandbox)
  };
}

function makeVideo() {
  return {
    ended: false,
    paused: true,
    isConnected: true,
    currentTime: 0,
    pause() { this.paused = true; }
  };
}

test("执行器锁定一个视频，结束后才选择下一个", async () => {
  const first = makeVideo();
  const second = makeVideo();
  const { sandbox, playCalls, api } = makeHarness([first, second]);

  sandbox.activeJob = api.discoverNextJob({ questions: [], readers: [] });
  assert.equal(sandbox.activeJob.element, first);
  await api.runActiveJob({});
  assert.deepEqual(playCalls, [first]);
  assert.equal(sandbox.activeJob.element, first, "第一个视频未结束时不能切换任务");

  first.ended = true;
  await api.runActiveJob({});
  assert.equal(sandbox.activeJob, null);
  assert.equal(sandbox.readyForNavigation, true);

  sandbox.activeJob = api.discoverNextJob({ questions: [], readers: [] });
  assert.equal(sandbox.activeJob.element, second);
  await api.runActiveJob({});
  assert.deepEqual(playCalls, [first, second]);
});

test("视频超时后先重试，达上限才隔离", async () => {
  const stalled = makeVideo();
  stalled.paused = false;
  const next = makeVideo();
  const { sandbox, playCalls, api } = makeHarness([stalled, next]);

  // v3.9.29 起视频失败不再一次拉黑：前 MAX_VIDEO_FAILURES-1 次只清 activeJob 等待重试，
  // 达到上限才 ignoredVideos.add + 允许翻页。这是为了不因网络抖动永久丢任务点。
  sandbox.activeJob = api.discoverNextJob({ questions: [], readers: [] });
  sandbox.activeJob.lastProgressAt -= 180001;
  await api.runActiveJob({});

  assert.equal(sandbox.activeJob, null, "失败后清掉 activeJob");
  assert.equal(sandbox.ignoredVideos.has(stalled), false, "第 1 次失败不拉黑");
  assert.equal(stalled.paused, true, "失败后暂停该视频");
  assert.equal(sandbox.readyForNavigation, false, "未达上限时不允许翻页，避免漏掉任务点");

  // 连续失败到上限。v3.9.32 加了冷却：失败后视频在冷却期内不进队列，
  // 必须先推进时间越过 nextAt 才能再次选中它——这正是我们想要的退避行为。
  for (let i = 0; i < 2; i += 1) {
    // 把时间推过冷却窗口（第 1 次 15s、第 2 次 45s）
    const rec = sandbox.videoFailures.get(stalled);
    if (rec) sandbox.__advanceTo?.(rec.nextAt + 1);
    sandbox.activeJob = api.discoverNextJob({ questions: [], readers: [] });
    if (!sandbox.activeJob) break;
    sandbox.activeJob.lastProgressAt -= 180001;
    await api.runActiveJob({});
  }

  assert.equal(sandbox.ignoredVideos.has(stalled), true, "达上限后拉黑");
  assert.equal(sandbox.forceNextAfterFailure, true);
  assert.equal(sandbox.readyForNavigation, true);
  assert.equal(playCalls.length, 0, "已确认超时后不应继续空转播放");
  const remaining = api.pendingVideos();
  assert.equal(remaining.length, 1, "故障视频不能再次进入队列");
  assert.equal(remaining[0], next);
});

test("测验完成后不再被重复选中，允许队列继续推进", async () => {
  const questions = [{ payload: { question: 0, type: "single", stem: "测试题", options: ["甲", "乙"] } }];
  let rounds = 0;
  const { sandbox, api } = makeHarness([], {
    settings: { enabled: true, autoAnswer: true, autoReadDocuments: false, autoResume: true },
    answerQuestions: async () => {
      rounds += 1;
      return rounds === 1 ? { complete: false, filledCount: 0 } : { complete: true, filledCount: 1 };
    }
  });

  sandbox.activeJob = api.discoverNextJob({ questions, readers: [] });
  assert.equal(sandbox.activeJob.kind, "quiz");
  await api.runActiveJob({ questions });
  assert.equal(sandbox.activeJob.kind, "quiz", "第一轮未完成时保留任务");
  assert.equal(sandbox.activeJob.attempts, 1);

  sandbox.advance?.(31001);
  sandbox.activeJob.nextAttemptAt = 0;
  await api.runActiveJob({ questions });
  assert.equal(sandbox.activeJob, null);
  assert.equal(sandbox.readyForNavigation, false, "普通测验完成后仍由平台完成状态决定翻页");
  assert.equal(api.discoverNextJob({ questions, readers: [] }), null, "已完成的测验不能被重复排队");
});
