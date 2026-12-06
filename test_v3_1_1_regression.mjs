import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const SCRIPT_PATH = path.resolve(process.cwd(), 'bilibili-search-cleaner-v2.1.0.user手搓.js');
const rawCode = fs.readFileSync(SCRIPT_PATH, 'utf8');

function createStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

function loadUserscriptExports(initialHref = 'https://search.bilibili.com/all?keyword=Python') {
  const urlObj = new URL(initialHref);
  const noop = () => {};
  const createDummyEl = () => ({
    style: { setProperty: noop, removeProperty: noop },
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    dataset: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: noop,
    addEventListener: noop,
    remove: noop,
  });

  const locationMock = {
    get href() {
      return urlObj.href;
    },
    set href(val) {
      const next = new URL(val, urlObj.origin);
      urlObj.href = next.href;
    },
    get pathname() {
      return urlObj.pathname;
    },
    get search() {
      return urlObj.search;
    },
    set search(val) {
      urlObj.search = val;
    },
    get hash() {
      return urlObj.hash;
    },
    set hash(val) {
      urlObj.hash = val;
    },
    get origin() {
      return urlObj.origin;
    },
    replace: noop,
    reload: noop,
  };

  const sandbox = {
    console: { log: noop, warn: noop, error: noop },
    URL,
    URLSearchParams,
    Map,
    Set,
    WeakSet,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Error,
    AbortController,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    queueMicrotask: noop,
    localStorage: createStorageMock(),
    GM_registerMenuCommand: () => 1,
    GM_unregisterMenuCommand: noop,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      documentElement: createDummyEl(),
      head: createDummyEl(),
      body: createDummyEl(),
      createElement: createDummyEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: noop,
    },
    fetch: async () => ({ json: async () => ({}) }),
    history: { pushState: noop, replaceState: noop },
    addEventListener: noop,
    removeEventListener: noop,
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.unsafeWindow = sandbox;
  sandbox.location = locationMock;
  sandbox.globalThis = sandbox;

  const anchorRe = /console\.log\('\[Bilibili 搜索净化\]\s+[0-9.]+\s+已启动。'\);/;
  const anchorMatch = rawCode.match(anchorRe);
  assert.ok(anchorMatch, '未找到脚本末尾锚点，请检查脚本版本');
  const anchor = anchorMatch[0];

  const injectedExports = `
    globalThis.__TEST_EXPORTS__ = {
      cleanText,
      getSearchKeywords,
      getCleanApiKeyword,
      cleanAdsOnly,
      setBoundedMap,
      videoTagMap,
      videoStatMap,
      MAX_CACHE_MAP_SIZE,
      computeMd5,
      getMixinKey,
      signWbi,
      computeQualityMetrics,
      computeScoreBreakdown,
      getQualityQuadrant,
      SCORE_TIER_BANDS,
      locationMock: window.location,
    };
    ${anchor}
  `;
  const instrumentedCode = rawCode.replace(anchor, injectedExports);
  vm.runInNewContext(instrumentedCode, sandbox, { filename: SCRIPT_PATH });
  return sandbox.__TEST_EXPORTS__;
}

function runTests() {
  const ctx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust+-入门+%23系统编程+@极客时间');

  // 1. 文本清洗与语法解析测试
  assert.equal(ctx.cleanText('  &quot;Rust&#39;s&quot; ‘Book’  '), '"rust\'s" \'book\'');

  const kw = JSON.parse(JSON.stringify(ctx.getSearchKeywords()));
  assert.deepEqual(kw.normal, ['rust']);
  assert.deepEqual(kw.exclude, ['入门']);
  assert.deepEqual(kw.tags, ['系统编程']);
  assert.deepEqual(kw.ups, ['极客时间']);

  const apiKw = ctx.getCleanApiKeyword();
  assert.equal(apiKw, 'Rust 系统编程 极客时间');

  // Hash 截断兼容测试
  const hashCtx = loadUserscriptExports('https://search.bilibili.com/video?keyword=Python#数据分析');
  const hashKw = JSON.parse(JSON.stringify(hashCtx.getSearchKeywords()));
  assert.deepEqual(hashKw.normal, ['python']);
  assert.deepEqual(hashKw.tags, ['数据分析']);

  // 2. WBI 签名协议测试
  assert.equal(ctx.computeMd5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.match(ctx.computeMd5('abc'), /^[0-9a-f]{32}$/);
  assert.equal(ctx.computeMd5('abc'), ctx.computeMd5('abc'));

  const mixin = ctx.getMixinKey('7cd084941338484aae1ad9425b84077c' + '4932caff0ff746eab6f01bf08b70ac45');
  assert.equal(mixin.length, 32);
  const signed = ctx.signWbi({ keyword: "test!'()*", page: 2 }, '7cd084941338484aae1ad9425b84077c', '4932caff0ff746eab6f01bf08b70ac45');
  assert.ok(signed.includes('keyword=test&page=2&wts='), `WBI 特殊字符过滤或排序异常: ${signed}`);
  assert.ok(/&w_rid=[0-9a-f]{32}$/.test(signed), `WBI 签名格式异常: ${signed}`);

  // 3. 网络广告清洗与有界 Map 测试
  const filtered = ctx.cleanAdsOnly([
    { bvid: 'BV1xx', title: '正常视频', play: 12000, like: 800, favorites: 400, danmaku: 100, duration: '10:00', review: 50, tag: '编程,教程', typename: '计算机技术' },
    { bvid: 'BVad1', is_ad_loc: true },
    { bvid: 'BVad2', is_promoted: true },
    { bvid: 'BVad3', goto: 'ad' },
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].bvid, 'BV1xx');
  assert.ok(ctx.videoTagMap.get('bv1xx').includes('编程'));
  assert.equal(ctx.videoStatMap.get('bv1xx').typename, '计算机技术');

  const boundedMap = new Map();
  for (let i = 0; i < ctx.MAX_CACHE_MAP_SIZE + 5; i++) {
    ctx.setBoundedMap(boundedMap, `k${i}`, i);
  }
  assert.equal(boundedMap.size, ctx.MAX_CACHE_MAP_SIZE);
  assert.equal(boundedMap.has('k0'), false);
  assert.equal(boundedMap.has(`k${ctx.MAX_CACHE_MAP_SIZE + 4}`), true);

  // 4. 12 维视频品级判定测试
  assert.equal(ctx.getQualityQuadrant({ play: 5000, isPartial: true }), null);

  // 样本较少
  assert.equal(
    ctx.getQualityQuadrant({ play: 800, like: 30, favorites: 10, danmaku: 2, review: 1, duration: '05:00' }).className,
    'q-low-sample'
  );

  // 极小样本破格冷门宝藏
  assert.equal(
    ctx.getQualityQuadrant({ play: 1500, like: 200, favorites: 90, danmaku: 10, review: 5, duration: '06:00' }).className,
    'q-hidden-gem'
  );

  // 谨慎观看（避坑）
  assert.equal(
    ctx.getQualityQuadrant({ play: 50000, like: 200, favorites: 50, danmaku: 10, review: 5, duration: '05:00' }).className,
    'q-warning'
  );

  // 殿堂神作
  assert.equal(
    ctx.getQualityQuadrant({ play: 100000, like: 10000, favorites: 6000, danmaku: 800, review: 400, duration: '15:00' }).className,
    'q-hall-of-fame'
  );

  // 爆款短片 (< 90s)
  assert.equal(
    ctx.getQualityQuadrant({ play: 50000, like: 4500, favorites: 1800, danmaku: 100, review: 80, duration: '01:00' }).className,
    'q-viral-short'
  );

  // 硬核干货（含干货分区微调，play >= 20000 避开冷门宝藏优先分支）
  assert.equal(
    ctx.getQualityQuadrant(
      { play: 25000, like: 600, favorites: 1200, danmaku: 40, review: 25, duration: '12:00', typename: '计算机技术' },
      null,
      { title: 'Docker 从零部署教程', tags: 'docker,教程' }
    ).className,
    'q-hardcore'
  );

  // 话题焦点（弹幕密集 + 评赞比高）
  assert.equal(
    ctx.getQualityQuadrant({ play: 80000, like: 1800, favorites: 400, danmaku: 3500, review: 600, duration: '10:00' }).className,
    'q-opinion-storm'
  );

  // 激辩热议
  assert.equal(
    ctx.getQualityQuadrant({ play: 80000, like: 1800, favorites: 400, danmaku: 50, review: 600, duration: '10:00' }).className,
    'q-heated-debate'
  );

  // 弹幕密集
  assert.equal(
    ctx.getQualityQuadrant({ play: 80000, like: 1800, favorites: 400, danmaku: 3500, review: 40, duration: '10:00' }).className,
    'q-danmaku-carnival'
  );

  // 稳健良作
  assert.equal(
    ctx.getQualityQuadrant({ play: 20000, like: 500, favorites: 200, danmaku: 30, review: 15, duration: '08:00' }).className,
    'q-routine'
  );

  // 5. 三层评分模型测试
  const hofStat = {
    play: 4000000,
    like: 300000,
    favorites: 200000,
    danmaku: 20000,
    review: 5000,
    duration: '50:00',
    pubdate: Math.floor(Date.now() / 1000) - 86400 * 1200,
    typename: '科普',
  };
  const hofMetrics = ctx.computeQualityMetrics(hofStat);
  const hofScore = ctx.computeScoreBreakdown(hofMetrics, 'q-hall-of-fame', hofStat.typename, { title: '系统合集解析' });
  assert.ok(hofScore.bonusTotal <= 12, `词条总加分应不超过 12，实际: ${hofScore.bonusTotal}`);
  assert.ok(
    hofScore.score >= ctx.SCORE_TIER_BANDS['q-hall-of-fame'].min &&
      hofScore.score <= ctx.SCORE_TIER_BANDS['q-hall-of-fame'].max,
    `殿堂神作分数超出区间: ${hofScore.score}`
  );

  const warnStat = { play: 120000, like: 200, favorites: 40, danmaku: 10, review: 20, duration: '05:00' };
  const warnMetrics = ctx.computeQualityMetrics(warnStat);
  const warnScore = ctx.computeScoreBreakdown(warnMetrics, 'q-warning');
  assert.ok(warnScore.score >= 0 && warnScore.score <= 20, `谨慎观看分数应限制在 [0, 20]，实际: ${warnScore.score}`);

  console.log('✅ v3.1.1 核心逻辑回归测试全部通过 (5 大模块, 20+ 项断言)');
}

runTests();
