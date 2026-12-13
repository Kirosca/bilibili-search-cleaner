import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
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

function loadUserscriptExports(initialHref = 'https://search.bilibili.com/all?keyword=Python', overrides = {}) {
  const urlObj = new URL(initialHref);
  const noop = () => {};
  const createDummyEl = () => ({
    style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => '' },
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

  const storageMock = createStorageMock();
  if (overrides.localStorageInit) {
    for (const [k, v] of Object.entries(overrides.localStorageInit)) {
      storageMock.setItem(k, v);
    }
  }

  const gmStore = new Map(Object.entries(overrides.gmStorageInit || {}));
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
    Promise,
    AbortController,
    IDBKeyRange: { only: (v) => ({ value: v }) },
    setTimeout: overrides.setTimeout || (() => 0),
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    queueMicrotask: (fn) => Promise.resolve().then(fn),
    localStorage: storageMock,
    GM_registerMenuCommand: overrides.GM_registerMenuCommand || (() => 1),
    GM_unregisterMenuCommand: overrides.GM_unregisterMenuCommand || noop,
    GM_getValue: (k, def) => (gmStore.has(k) ? gmStore.get(k) : def),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_xmlhttpRequest: overrides.GM_xmlhttpRequest,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      readyState: overrides.readyState || 'loading',
      cookie: overrides.cookie || '',
      documentElement: createDummyEl(),
      head: createDummyEl(),
      body: createDummyEl(),
      createElement: createDummyEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: noop,
    },
    fetch: overrides.fetch || (async () => ({ ok: true, json: async () => ({}) })),
    indexedDB: overrides.indexedDB,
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
      computeHealthScore,
      getQualityQuadrant,
      DEFAULT_QUALITY_RULES,
      QUALITY_RULES_SOURCES,
      qualityRulesState,
      normalizeQualityRules,
      getQualityRulesActionMenuLabel,
      handleQualityRulesMenuClick,
      toggleEvalRulesAutoUpdate,
      scheduleIdleQualityRulesRefresh,
      applyQualityRulesAndRefresh,
      refreshQualityRules,
      SCORE_TIER_BANDS: qualityRulesState.active.tierBands,
      QUALITY_CATEGORY_KEYS,
      escapeHtml,
      sanitizeHighlightTitle,
      historyState,
      openHistoryDb,
      loadHistoryFromDb,
      saveHistoryBatchToDb,
      startOrResumeHistorySync,
      runIncrementalHistorySync,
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

  // 6. 卡片 HTML 转义与历史模块单测 (v3.1.2)
  assert.equal(ctx.escapeHtml('<a "x"&\'y\'>'), '&lt;a &quot;x&quot;&amp;&#39;y&#39;&gt;');
  assert.equal(
    ctx.sanitizeHighlightTitle('学 <em class="keyword">Rust</em> & <img src=x onerror=alert(1)>'),
    '学 <em class="keyword">Rust</em> &amp; &lt;img src=x onerror=alert(1)&gt;'
  );
  // B 站接口已编码实体不应被双重转义
  assert.equal(
    ctx.sanitizeHighlightTitle('Rust &amp; C++ &quot;2026&quot; <em class="keyword">教程 &amp; 实战</em>'),
    'Rust &amp; C++ &quot;2026&quot; <em class="keyword">教程 &amp; 实战</em>'
  );
  assert.equal(
    ctx.sanitizeHighlightTitle('&lt;script&gt;alert(1)&lt;/script&gt;'),
    '&lt;script&gt;alert(1)&lt;/script&gt;'
  );

  // 7. 主脚本与 bilibili-quality-scoring.js 算法一致性自动校验
  const standalone = require('./bilibili-quality-scoring.js');
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.QUALITY_CATEGORY_KEYS)),
    standalone.QUALITY_CATEGORY_KEYS,
    'QUALITY_CATEGORY_KEYS 与独立品质模块不一致'
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.SCORE_TIER_BANDS)),
    standalone.SCORE_TIER_BANDS,
    'SCORE_TIER_BANDS 与独立品质模块不一致'
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const consistencySamples = [
    { stat: { play: 100000, like: 10000, favorites: 6000, danmaku: 800, review: 400, duration: '15:00', pubdate: nowSec - 86400 * 400, typename: '科普' }, ctx: { title: '系统合集解析', tags: '科普' } },
    { stat: { play: 25000, like: 600, favorites: 1200, danmaku: 40, review: 25, duration: '12:00', pubdate: nowSec - 86400 * 30, typename: '计算机技术' }, ctx: { title: 'Docker 从零部署教程', tags: 'docker,教程' } },
    { stat: { play: 12000, like: 1000, favorites: 200, danmaku: 60, review: 30, duration: '08:00', pubdate: nowSec - 86400 * 10, typename: '数码' }, ctx: { title: '手机评测', tags: '数码' } },
    { stat: { play: 30000, like: 1800, favorites: 900, danmaku: 120, review: 80, duration: '10:00', pubdate: nowSec - 86400 * 90, typename: '人文历史' }, ctx: { title: '历史复盘', tags: '历史' } },
    { stat: { play: 1500, like: 200, favorites: 90, danmaku: 10, review: 5, duration: '06:00', pubdate: nowSec - 86400 * 5, typename: '野生技术协会' }, ctx: { title: '小众工具', tags: '效率' } },
    { stat: { play: 20000, like: 500, favorites: 200, danmaku: 30, review: 15, duration: '08:00', pubdate: nowSec - 86400 * 60, typename: '日常' }, ctx: { title: '日常记录', tags: '生活' } },
    { stat: { play: 80000, like: 1800, favorites: 400, danmaku: 3500, review: 600, duration: '10:00', pubdate: nowSec - 86400 * 15, typename: '搞笑' }, ctx: { title: '热议事件', tags: '热议' } },
    { stat: { play: 80000, like: 1800, favorites: 400, danmaku: 50, review: 600, duration: '10:00', pubdate: nowSec - 86400 * 20, typename: '社科' }, ctx: { title: '观点辩论', tags: '讨论' } },
    { stat: { play: 80000, like: 1800, favorites: 400, danmaku: 3500, review: 40, duration: '10:00', pubdate: nowSec - 86400 * 12, typename: '单机游戏' }, ctx: { title: '名场面集锦', tags: '游戏' } },
    { stat: { play: 50000, like: 4500, favorites: 1800, danmaku: 100, review: 80, duration: '01:00', pubdate: nowSec - 86400 * 1, typename: '搞笑' }, ctx: { title: '爆款短片', tags: '短片' } },
    { stat: { play: 800, like: 30, favorites: 10, danmaku: 2, review: 1, duration: '05:00', pubdate: nowSec - 86400 * 3, typename: '生活' }, ctx: { title: '新发视频', tags: '' } },
    { stat: { play: 120000, like: 200, favorites: 40, danmaku: 10, review: 20, duration: '05:00', pubdate: nowSec - 86400 * 100, typename: '娱乐' }, ctx: { title: '震惊标题党', tags: '' } },
  ];

  for (const sample of consistencySamples) {
    const mMain = JSON.parse(JSON.stringify(ctx.computeQualityMetrics(sample.stat)));
    const mStd = standalone.computeQualityMetrics(sample.stat);
    assert.ok(Math.abs(mMain.ageDays - mStd.ageDays) < 1e-4, `ageDays 偏差过大: ${sample.ctx.title}`);
    assert.deepEqual({ ...mMain, ageDays: 0 }, { ...mStd, ageDays: 0 }, `computeQualityMetrics 不一致: ${sample.ctx.title}`);

    const qMain = JSON.parse(JSON.stringify(ctx.getQualityQuadrant(sample.stat, mMain, sample.ctx)));
    const qStd = standalone.getQualityQuadrant(sample.stat, mStd, sample.ctx);
    assert.deepEqual(qMain, qStd, `getQualityQuadrant 不一致: ${sample.ctx.title}`);

    const bMain = JSON.parse(JSON.stringify(ctx.computeScoreBreakdown(mMain, qMain.className, sample.stat.typename || '', sample.ctx)));
    const bStd = standalone.computeScoreBreakdown(mStd, qStd.className, sample.stat.typename || '', sample.ctx);
    assert.deepEqual(bMain, bStd, `computeScoreBreakdown 不一致: ${sample.ctx.title}`);

    assert.equal(
      ctx.computeHealthScore(mMain, qMain.className, sample.stat.typename || ''),
      standalone.computeHealthScore(mStd, qStd.className, sample.stat.typename || ''),
      `computeHealthScore 不一致: ${sample.ctx.title}`
    );
  }
}

async function runHistoryAsyncTests() {
  // 6.1 openHistoryDb 失败重置 + onblocked + onversionchange + tx.onabort
  let openAttempt = 0;
  let dbClosed = false;
  let forceAbortNextTx = false;
  const mockItemsStore = new Map();
  const mockMetaStore = new Map();

  const createMockDb = () => ({
    onversionchange: null,
    onclose: null,
    close() {
      dbClosed = true;
      if (typeof this.onclose === 'function') this.onclose();
    },
    transaction() {
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore(name) {
          if (name === 'history_meta') {
            return {
              get(mid) {
                const req = { result: mockMetaStore.get(mid) || null, onsuccess: null };
                queueMicrotask(() => req.onsuccess && req.onsuccess());
                return req;
              },
              put(val) {
                mockMetaStore.set(val.mid, val);
              },
            };
          }
          return {
            index() {
              return {
                getAll(range) {
                  const list = Array.from(mockItemsStore.values()).filter((it) => it.mid === range.value);
                  const req = { result: list, onsuccess: null };
                  queueMicrotask(() => req.onsuccess && req.onsuccess());
                  return req;
                },
              };
            },
            put(rec) {
              mockItemsStore.set(rec.key, rec);
            },
          };
        },
      };
      setTimeout(() => {
        if (forceAbortNextTx) {
          forceAbortNextTx = false;
          tx.error = new Error('QuotaExceededAbort');
          if (tx.onabort) tx.onabort();
        } else if (tx.oncomplete) {
          tx.oncomplete();
        }
      }, 0);
      return tx;
    },
  });

  let activeDb = null;
  const mockIndexedDB = {
    open() {
      openAttempt++;
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => {
        if (openAttempt === 1) {
          req.error = new Error('TransientOpenError');
          req.onerror && req.onerror();
        } else if (openAttempt === 2) {
          req.onblocked && req.onblocked();
        } else {
          activeDb = createMockDb();
          req.result = activeDb;
          req.onsuccess && req.onsuccess();
        }
      }, 0);
      return req;
    },
  };

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls++;
    if (String(url).includes('/x/web-interface/nav')) {
      return { ok: true, json: async () => ({ code: 0, data: { isLogin: true, mid: 10086 } }) };
    }
    if (String(url).includes('/x/web-interface/history/cursor')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            list: [
              { history: { bvid: 'BV1new999' }, progress: 120, duration: 240, view_at: 2000 },
              { history: { bvid: 'BV1old001' }, progress: -1, duration: 300, view_at: 1500 },
            ],
            cursor: { max: 0, view_at: 0 },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ code: 0, data: {} }) };
  };

  const hCtx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust', {
    indexedDB: mockIndexedDB,
    fetch: mockFetch,
    cookie: 'DedeUserID=10086',
    localStorageInit: { bili_cleaner_history_progress: 'true' },
    setTimeout: (fn) => setTimeout(fn, 0),
  });

  // 第 1 次 open 触发 onerror，应 reject 且重置 dbPromise
  await assert.rejects(() => hCtx.openHistoryDb(), /TransientOpenError/);
  assert.equal(hCtx.historyState.dbPromise, null, 'open 失败后应重置 dbPromise');

  // 第 2 次 open 触发 onblocked，应 reject 且重置 dbPromise
  await assert.rejects(() => hCtx.openHistoryDb(), /IndexedDB open blocked/);
  assert.equal(hCtx.historyState.dbPromise, null, 'open blocked 后应重置 dbPromise');

  // 第 3 次 open 成功，且 onversionchange 应关闭连接并清空 dbPromise
  const db = await hCtx.openHistoryDb();
  assert.ok(db);
  db.onversionchange();
  assert.equal(dbClosed, true, 'onversionchange 应关闭旧连接');
  assert.equal(hCtx.historyState.dbPromise, null, 'onversionchange 应清空 dbPromise');

  // tx.onabort 应正常 reject 而非悬空
  forceAbortNextTx = true;
  await assert.rejects(() => hCtx.loadHistoryFromDb(10086), /QuotaExceededAbort/);

  // 预置已完成缓存，验证冷启动 completed 状态下加载缓存并自动触发一次非阻塞增量同步
  mockMetaStore.set(10086, { mid: 10086, status: 'completed', initialTotalCount: 1, totalCount: 1, updatedAt: 1000 });
  mockItemsStore.set('10086_bv1old001', { key: '10086_bv1old001', mid: 10086, bvid: 'bv1old001', progress: 30, duration: 300, view_at: 1000 });

  await hCtx.startOrResumeHistorySync();
  assert.equal(hCtx.historyState.isCompleted, true);
  assert.equal(hCtx.historyState.map.has('bv1old001'), true);

  // 等待冷启动微任务派发的非阻塞增量同步完成
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(hCtx.historyState.map.has('bv1new999'), true, '冷启动 completed 后应自动增量同步新增历史');
  assert.equal(hCtx.historyState.map.get('bv1old001').progress, -1, '增量同步应覆盖更新已有历史进度');
  assert.ok(fetchCalls >= 2, '应依次调用 nav 与 history/cursor 接口');

  // 验证写盘失败时 writeChain 不会产生 UnhandledPromiseRejection 且能释放同步锁
  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount++;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    forceAbortNextTx = true;
    await hCtx.runIncrementalHistorySync();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(unhandledCount, 0, 'writeChain 写盘失败不应产生未捕获的 Promise Rejection');
    assert.equal(hCtx.historyState.isSyncing, false, '写盘异常后应正常释放 isSyncing 并发锁');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}

// ==========================================
// 模块 8：品质规则热更新（JSON 同步性 / Schema 安全校验 / 多源国内优先降级 / 热切换生效）
// ==========================================
async function runQualityRulesHotReloadTests() {
  const rulesFilePath = path.resolve(process.cwd(), 'quality-rules.json');
  const fileRules = JSON.parse(fs.readFileSync(rulesFilePath, 'utf8'));

  const visitedUrls = [];
  const abortedUrls = [];
  const remoteRules = structuredClone(fileRules);
  remoteRules.rulesVersion = '2026.12.14.99';
  remoteRules.changelog = [
    { version: '2026.12.14.99', date: '2026-12-14', changes: ['殿堂神作播放门槛上调至5万', '殿堂神作底分调整为75'] },
    ...fileRules.changelog,
  ];
  remoteRules.tierBands['q-hall-of-fame'].base = 75;
  remoteRules.quadrants.hallOfFameMinPlay = 50000;

  const rCtx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust', {
    GM_xmlhttpRequest(opts) {
      visitedUrls.push(opts.url);
      assert.equal(opts.timeout, 3000, '单源超时应为 3000ms');
      if (opts.url.includes('cdn.jsdmirror.com')) {
        // 模拟第 1 源超时
        queueMicrotask(() => opts.ontimeout && opts.ontimeout());
        return { abort() { abortedUrls.push(opts.url); } };
      }
      if (opts.url.includes('fastly.jsdelivr.net')) {
        // 模拟第 2 源最快返回合法 JSON 胜出
        queueMicrotask(() => opts.onload && opts.onload({
          status: 200,
          responseText: JSON.stringify(remoteRules),
        }));
        return { abort() { abortedUrls.push(opts.url); } };
      }
      // 模拟第 3 源仍挂起，应在第 2 源胜出后被立即 abort
      return { abort() { abortedUrls.push(opts.url); } };
    },
  });

  // 8.1 根目录 quality-rules.json 与脚本内置 DEFAULT_QUALITY_RULES 完全一致
  assert.deepEqual(
    JSON.parse(JSON.stringify(rCtx.DEFAULT_QUALITY_RULES)),
    fileRules,
    'quality-rules.json 必须与脚本内置 DEFAULT_QUALITY_RULES 保持完全一致'
  );
  assert.ok(rCtx.QUALITY_RULES_SOURCES[0].url.includes('cdn.jsdmirror.com'), '首选源应为国内 jsdMirror');
  assert.equal(
    rCtx.QUALITY_RULES_SOURCES.some((s) => s.url.includes('raw.githubusercontent.com')),
    false,
    '不应包含国内不可直连的 raw.githubusercontent.com 源'
  );

  // 8.2 非法 schemaVersion / 损坏正则 / 非有限数字应安全拒绝或回退默认值
  assert.equal(rCtx.normalizeQualityRules({ schemaVersion: 999 }), null, '不兼容 schemaVersion 应返回 null');
  assert.equal(rCtx.normalizeQualityRules(null), null, '空输入应返回 null');
  const sanitized = rCtx.normalizeQualityRules({
    schemaVersion: 1,
    rulesVersion: '2026.12.14.bad',
    zones: { hardcoreBoost: { source: '[unclosed', flags: '' } },
    scoreModel: { likeSatK: -1, smoothPlayPrior: 'NaN' },
    tierBands: { 'q-hall-of-fame': { base: NaN, min: 99, max: 10 } },
  });
  assert.ok(sanitized, '部分字段损坏时仍应安全合并返回');
  assert.equal(sanitized.scoreModel.likeSatK, 0.06, '非法饱和系数应回退默认值');
  assert.equal(sanitized.scoreModel.smoothPlayPrior, 2000, '非法先验值应回退默认值');
  assert.equal(sanitized.tierBands['q-hall-of-fame'].base, 68, 'NaN 底分应回退默认值');
  assert.equal(sanitized.tierBands['q-hall-of-fame'].min, 68, 'min > max 区间应回退默认值');
  assert.equal(sanitized.compiledZones.hardcoreBoost.test('编程'), true, '非法正则应回退默认正则');
  assert.equal(sanitized.changelog.length, 1, '缺失 changelog 时应回退默认变更日志');
  const badLogNormalized = rCtx.normalizeQualityRules({
    schemaVersion: 1,
    rulesVersion: '2026.12.14.bad',
    changelog: [null, { version: '', changes: ['无版本号'] }, { version: '2026.12.14.bad', changes: [] }],
  });
  assert.equal(badLogNormalized.changelog[0].version, '2026.12.13.1', '全部条目非法时应回退默认变更日志');

  // 8.3 热更新前：播放 30000 的高赞藏长视频应命中殿堂神作且底分 68
  const probeStat = { play: 30000, like: 3000, favorites: 1500, danmaku: 100, review: 80, duration: '10:00' };
  const beforeQ = rCtx.getQualityQuadrant(probeStat);
  assert.equal(beforeQ.className, 'q-hall-of-fame');
  const beforeScore = rCtx.computeScoreBreakdown(rCtx.computeQualityMetrics(probeStat), 'q-hall-of-fame');
  assert.equal(beforeScore.base, 68);

  // 8.4 初始菜单应提示“更新品质规则”；后台静默拉取到新版后应提示“新版就绪”，且当前页不跳变
  assert.ok(rCtx.getQualityRulesActionMenuLabel().includes('🔄 更新品质规则'), '初始未核对时菜单应显示更新提示');
  const silentRes = await rCtx.refreshQualityRules({ force: false, silent: true });
  assert.equal(silentRes.ok, true);
  assert.equal(silentRes.deferred, true, '自动静默更新应延迟到下次加载生效');
  assert.equal(silentRes.changed, true);
  assert.ok(rCtx.getQualityRulesActionMenuLabel().includes('🆕 品质规则新版就绪'), '静默下载到新版后菜单应提示新版就绪');
  assert.equal(visitedUrls.length, 3, '并发竞速应同时发起全部 3 个镜像源请求');
  assert.ok(abortedUrls.some((u) => u.includes('cdn.jsdelivr.net')), '胜出后应立即 abort 其余挂起请求');
  assert.equal(visitedUrls.every((u) => !u.includes('?t=')), true, '请求 URL 不应拼接防缓存参数以命中 CDN 边缘缓存');
  assert.equal(rCtx.getQualityQuadrant(probeStat).className, 'q-hall-of-fame', '静默更新不应导致当前页已渲染卡片跳变');
  assert.equal(rCtx.computeScoreBreakdown(rCtx.computeQualityMetrics(probeStat), 'q-hall-of-fame').base, 68);

  // 8.5 TTL 内非强制调用应跳过网络请求
  const skippedRes = await rCtx.refreshQualityRules({ force: false, silent: true });
  assert.equal(skippedRes.skipped, true);
  assert.equal(visitedUrls.length, 3, 'TTL 有效期内不应发起新的网络请求');

  // 8.6 点击“新版就绪”菜单项：0 网络请求直接应用待生效新版，应用后菜单变为“✅ 品质规则已是最新”
  const applyPendingRes = await rCtx.handleQualityRulesMenuClick();
  assert.equal(applyPendingRes.ok, true);
  assert.equal(applyPendingRes.fromPending, true, '点击新版就绪菜单应直接应用已缓存的新版');
  assert.equal(visitedUrls.length, 3, '应用已缓存新版不应发起新的网络请求');
  assert.ok(rCtx.getQualityRulesActionMenuLabel().includes('✅ 品质规则已是最新'), '应用完毕后菜单应显示已是最新');

  // 8.7 菜单显示“✅ 已是最新”时，再次点击仍允许强制再查一次远端
  const res = await rCtx.handleQualityRulesMenuClick();
  assert.equal(res.ok, true);
  assert.equal(res.deferred, false);
  assert.equal(res.version, '2026.12.14.99');
  assert.equal(visitedUrls.length, 6, '已是最新状态下点击菜单仍应强制向远端复查一次');
  assert.equal(rCtx.qualityRulesState.source, 'jsDelivr-Fastly');
  assert.equal(
    rCtx.qualityRulesState.active.changelog[0].version,
    '2026.12.14.99',
    '热更新后应保留新版本 changelog 记录'
  );

  // 8.8 切换为手动模式后，空闲自动检查应直接跳过，不触发任何后台调度
  assert.equal(rCtx.scheduleIdleQualityRulesRefresh(), true, '默认自动模式下应允许空闲调度');
  rCtx.toggleEvalRulesAutoUpdate();
  assert.equal(rCtx.scheduleIdleQualityRulesRefresh(), false, '切换为手动模式后不应调度后台自动检查');

  // 8.9 热更新后：新阈值立即生效（播放 30000 < 50000 不再命中殿堂神作；殿堂神作底分变为 75）
  const afterQ = rCtx.getQualityQuadrant(probeStat);
  assert.notEqual(afterQ.className, 'q-hall-of-fame', '手动热更新提高殿堂门槛后应即时生效');
  const afterScore = rCtx.computeScoreBreakdown(rCtx.computeQualityMetrics(probeStat), 'q-hall-of-fame');
  assert.equal(afterScore.base, 75, '手动热更新修改底分后应即时生效');

  // 8.10 仅修改 zones 正则且不改版本号时，applyQualityRulesAndRefresh 应识别为 changed === true
  const regexOnlyRules = structuredClone(remoteRules);
  regexOnlyRules.zones.hardcoreBoost.source = `${regexOnlyRules.zones.hardcoreBoost.source}|量子计算`;
  const regexRes = rCtx.applyQualityRulesAndRefresh(regexOnlyRules, 'test-regex', false);
  assert.equal(regexRes.changed, true, '仅修改 zones 正则时变更检测应返回 changed === true');

  // 8.11 启动期旧版本本地缓存不应降级脚本内置新版规则；且启动期仅注册一次菜单（不重复）
  const staleRules = structuredClone(fileRules);
  staleRules.rulesVersion = '2026.12.10.1';
  let regMenuCalls = 0;
  let unregMenuCalls = 0;
  const staleCtx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust', {
    localStorageInit: {
      bili_cleaner_quality_rules_cache_v1: JSON.stringify({
        rules: staleRules,
        source: 'jsdMirror(国内)',
        fetchedAt: Date.now(),
      }),
    },
    GM_registerMenuCommand: () => ++regMenuCalls,
    GM_unregisterMenuCommand: () => { unregMenuCalls++; },
  });
  assert.equal(staleCtx.qualityRulesState.active.rulesVersion, fileRules.rulesVersion, '旧版本缓存不应覆盖脚本内置新版规则');
  assert.equal(staleCtx.qualityRulesState.source, 'builtin', '旧版本缓存被忽略后应保持 builtin 来源');
  assert.equal(unregMenuCalls, 0, '启动期不应重复注册并注销菜单');
  assert.ok(regMenuCalls > 0, '启动期应正常注册一次菜单');

  // 8.12 关闭「视频品质标签」时，空闲调度应直接跳过，不发起规则请求
  const badgeOffCtx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust', {
    localStorageInit: { bili_cleaner_eval_badge: 'false' },
  });
  assert.equal(badgeOffCtx.scheduleIdleQualityRulesRefresh(), false, '关闭视频品质标签后不应调度后台规则拉取');

  // 8.13 未登录用户手动开启观看历史时应安全退出且不触发 IndexedDB
  let unloggedDbOpened = false;
  const unloggedCtx = loadUserscriptExports('https://search.bilibili.com/all?keyword=Rust', {
    cookie: 'buvid3=guest_only',
    localStorageInit: { bili_cleaner_history_progress: 'true' },
    indexedDB: {
      open() {
        unloggedDbOpened = true;
        return {};
      },
    },
  });
  await unloggedCtx.startOrResumeHistorySync({ notifyUnlogged: true });
  assert.equal(unloggedDbOpened, false, '未登录状态下开启观看历史不应打开 IndexedDB');
  assert.equal(unloggedCtx.historyState.isSyncing, false, '未登录退出后应释放同步锁');
}

runTests();
await runHistoryAsyncTests();
await runQualityRulesHotReloadTests();
console.log('✅ v3.2.0 核心逻辑回归测试全部通过 (8 大模块：语法/WBI/广告/12维品质/三层评分/历史IndexedDB与转义/双份品质算法一致性/品质规则热更新)');
