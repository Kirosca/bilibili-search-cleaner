import { state, isVideoSearchPath } from '../core/state.js';
import { formatStat, formatDuration, parseDurationMinutes, parseStatText } from '../core/text.js';

export const QUALITY_FILTER_OPTIONS = [
  {
    key: 'all',
    label: '全部',
    isAll: true,
    criteria: '不限制品质分类，展示当前搜索词下的全部有效视频',
  },
  {
    key: 'q-hall-of-fame',
    label: '🏆 殿堂神作',
    criteria:
      '时长 ≥ 90秒，且播放 ≥ 2万，赞播比*权重 ≥ 7%，藏播比*权重 ≥ 3.5%，赞 ≥ 1500，藏 ≥ 800\n【特点】长篇深度精作，双率断层爆棚，三连拉满的顶峰神作',
  },
  {
    key: 'q-hardcore',
    label: '💡 硬核干货',
    criteria:
      '时长 ≥ 90秒，且 (藏赞比 ≥ 40% 且 ((播放 ≥ 5000 且 藏播比*权重 ≥ 4%，藏 ≥ 250) 或 (藏 ≥ 2000 且 藏播比*权重 ≥ 2.5%)) 或 (播放 ≥ 3000 且 藏 ≥ 120 且 藏赞比 ≥ 75% 且 藏播比*权重 ≥ 2.5%))\n【特点】收藏转化与藏赞比极高，深度实用干货与知识合集（干货区门槛-15%，娱乐区+15%）',
  },
  {
    key: 'q-high-reputation',
    label: '⭐ 高口碑佳作',
    criteria:
      '(播放 ≥ 5000 且 赞播比*权重 ≥ 7%，赞 ≥ 400) 或 (赞 ≥ 5000 且 赞播比*权重 ≥ 4.5%)\n【特点】观众清一色好评点赞，高认可度优质佳作（时长/播放加权）',
  },
  {
    key: 'q-balanced-masterpiece',
    label: '🏅 综合标杆',
    criteria:
      '播放 ≥ 1万 且 赞播比*权重 ≥ 4.5%，藏播比*权重 ≥ 2.2%，赞 ≥ 600，藏 ≥ 300\n【特点】赞藏双优全面扎实，六边形无短板水准（时长/播放加权）',
  },
  {
    key: 'q-hidden-gem',
    label: '💎 冷门宝藏',
    criteria:
      '((1000 ≤ 播放 < 3000 且 (赞 ≥ 150 或 藏 ≥ 80)) 或 (3000 ≤ 播放 < 2万 且 赞 ≥ 200，藏 ≥ 80))，且 (赞播比*权重 ≥ 8% 或 藏播比*权重 ≥ 4.5%)\n【特点】中小样本下的极高纯度遗珠，小众高分佳作（时长/播放加权）',
  },
  {
    key: 'q-routine',
    label: '🍀 稳健良作',
    criteria:
      '播放 ≥ 3000，且未触碰避坑线 (≤15分需赞播比≥1.2%或藏播比≥0.5%；>15分需赞播比≥0.5%或藏播比≥0.2%)，各项数据平稳均衡\n【特点】品质可靠健康，内容扎实的中流砥柱良品',
  },
  {
    key: 'q-opinion-storm',
    label: '💥 话题焦点',
    criteria:
      '弹幕密集 (密度≥15条/分且弹幕≥300，或弹幕≥3000且密度≥8；娱乐区+15%) 且 评赞比 ≥ 10% (干货/教程向 ≥ 18%)\n【特点】弹幕刷屏与评论热议齐飞，全网热议/深度探讨',
  },
  {
    key: 'q-heated-debate',
    label: '💬 激辩热议',
    criteria:
      '评赞比 ≥ 10% (干货/教程向 ≥ 18%) 且 评论绝对量大 (评≥300且评播比≥0.35% 或 评≥1500且评播比≥0.2%)\n【特点】长篇评论密集对线，观点激烈深度碰撞',
  },
  {
    key: 'q-danmaku-carnival',
    label: '🔥 弹幕密集',
    criteria:
      '弹幕密度 ≥ 15条/分 且 弹幕 ≥ 300，或 弹幕总量 ≥ 3000 且密度 ≥ 8条/分（娱乐分区密度门槛上调 15%）\n【特点】弹幕高频如潮，高能互动、笑点或名场面聚集',
  },
  {
    key: 'q-viral-short',
    label: '⚡ 爆款短片',
    criteria:
      '时长 < 90秒，且 (播放 ≥ 2万 且 赞 ≥ 1500，赞播比 ≥ 6% 或 藏播比 ≥ 3%) 或 (播放 ≥ 1万 且 赞 ≥ 1000 且 赞播比 ≥ 8%) 或 (赞 ≥ 3万 且 (赞播比 ≥ 3% 或 藏播比 ≥ 1.5%))\n【特点】高能快节奏短片，完播互动极高，爆款短视频精选',
  },
  {
    key: 'q-low-sample',
    label: '🌱 样本较少',
    criteria: '播放量 < 3000（未触发极小样本破格冷门宝藏）\n【特点】早期冷门或新发视频，样本量较少暂不作定性评级',
  },
];

export const QUALITY_CATEGORY_KEYS = [
  'q-hall-of-fame',
  'q-hardcore',
  'q-high-reputation',
  'q-balanced-masterpiece',
  'q-hidden-gem',
  'q-routine',
  'q-opinion-storm',
  'q-heated-debate',
  'q-danmaku-carnival',
  'q-viral-short',
  'q-low-sample',
];

export const HEALTH_SCORE_TRACKS = {
  'q-hardcore': { like: 0.35, fav: 0.55, dm: 0.1, review: 0, noDurPenalty: false },
  'q-viral-short': { like: 0.55, fav: 0.25, dm: 0.2, review: 0, noDurPenalty: true },
  'q-danmaku-carnival': { like: 0.3, fav: 0.15, dm: 0.55, review: 0, noDurPenalty: false },
  'q-heated-debate': { like: 0.3, fav: 0.15, dm: 0, review: 0.55, noDurPenalty: false },
  'q-opinion-storm': { like: 0.3, fav: 0.15, dm: 0.3, review: 0.25, noDurPenalty: false },
  'q-warning': { like: 0.6, fav: 0.4, dm: 0, review: 0, noBonus: true },
};
export const DEFAULT_HEALTH_TRACK = { like: 0.5, fav: 0.35, dm: 0.15, review: 0, noDurPenalty: false };

export const SCORE_TIER_BANDS = {
  'q-warning': { base: 4, floatMax: 16, min: 0, max: 20, perfFloor: 0.0, perfCeil: 0.35 },
  'q-low-sample': { base: 20, floatMax: 24, min: 12, max: 48, perfFloor: 0.05, perfCeil: 0.65 },
  'q-routine': { base: 22, floatMax: 34, min: 22, max: 58, perfFloor: 0.1, perfCeil: 0.52 },
  'q-danmaku-carnival': { base: 44, floatMax: 28, min: 44, max: 76, perfFloor: 0.25, perfCeil: 0.82 },
  'q-heated-debate': { base: 46, floatMax: 28, min: 46, max: 78, perfFloor: 0.25, perfCeil: 0.82 },
  'q-opinion-storm': { base: 50, floatMax: 28, min: 50, max: 82, perfFloor: 0.3, perfCeil: 0.88 },
  'q-hidden-gem': { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
  'q-high-reputation': { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
  'q-hardcore': { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
  'q-balanced-masterpiece': { base: 62, floatMax: 22, min: 62, max: 90, perfFloor: 0.36, perfCeil: 0.9 },
  'q-viral-short': { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
  'q-hall-of-fame': { base: 68, floatMax: 22, min: 68, max: 98, perfFloor: 0.5, perfCeil: 0.96 },
};

const HARDCORE_BOOST_ZONE_RE =
  /科普|技术|软件|编程|开发|数码|教程|财经|社科|心理|法律|职场|学习|机械|极客|设计|摄影|人文|历史/;
const ENTERTAINMENT_ZONE_RE =
  /宅舞|舞蹈|颜值|服饰|时尚|明星|鬼畜|搞笑|日常|运动|萌宠|动物|美食|演奏|翻唱|MAD|MMD|手书/i;
const TUTORIAL_INTENT_RE =
  /教程|教学|攻略|指南|测评|避坑|原理|入门|实操|解析|源码|配置|安装|拆解|复习|考前|笔记|干货/;
const SERIES_INTENT_RE = /合集|全集|全套|保姆级|完整版|从零|一小时/;

const qualityHandlers = {
  filterDOMElements: () => {},
  syncWaterfallLifecycle: () => {},
  getMainListContainer: () => null,
};

export function setQualityHandlers(nextHandlers) {
  Object.assign(qualityHandlers, nextHandlers);
}

/**
 * 格式化输出当前品级赛道的权重配比文案
 */
export function formatTrackWeights(qualityClass) {
  const track = HEALTH_SCORE_TRACKS[qualityClass] || DEFAULT_HEALTH_TRACK;
  const parts = [];
  if (track.like > 0) parts.push(`赞${Math.round(track.like * 100)}%`);
  if (track.fav > 0) parts.push(`藏${Math.round(track.fav * 100)}%`);
  if (track.dm > 0) parts.push(`弹幕${Math.round(track.dm * 100)}%`);
  if (track.review > 0) parts.push(`评${Math.round(track.review * 100)}%`);
  const suffix = track.noDurPenalty ? '，无时长惩罚' : '';
  return `${parts.join(' · ')}${suffix}`;
}

/**
 * 更新药丸按钮 active 高亮样式
 */
export function updateQualityFilterButtons(filterRow) {
  if (!filterRow) return;
  const btns = filterRow.querySelectorAll('.bili-cleaner-filter-pill-btn');
  const isAllSelected = state.activeQualityFilters.size === 0;

  btns.forEach((btn) => {
    const key = btn.dataset.key;
    if (key === 'all') {
      btn.classList.toggle('active', isAllSelected);
    } else {
      btn.classList.toggle('active', state.activeQualityFilters.has(key));
    }
  });
}

/**
 * 切换品质筛选状态（类文件夹式交互：默认单选，Ctrl多选，Shift范围连选）
 */
export function toggleQualityFilter(key, event) {
  const isCtrl = !!(event && (event.ctrlKey || event.metaKey));
  const isShift = !!(event && event.shiftKey);

  if (key === 'all') {
    state.activeQualityFilters.clear();
    state.lastQualityAnchorKey = null;
  } else if (QUALITY_CATEGORY_KEYS.includes(key)) {
    if (isShift) {
      let anchorKey = state.lastQualityAnchorKey;
      if (!anchorKey || !QUALITY_CATEGORY_KEYS.includes(anchorKey)) {
        const firstSelected = QUALITY_CATEGORY_KEYS.find((k) => state.activeQualityFilters.has(k));
        anchorKey = firstSelected || QUALITY_CATEGORY_KEYS[0];
      }
      const startIdx = QUALITY_CATEGORY_KEYS.indexOf(anchorKey);
      const targetIdx = QUALITY_CATEGORY_KEYS.indexOf(key);
      const minIdx = Math.min(startIdx, targetIdx);
      const maxIdx = Math.max(startIdx, targetIdx);

      if (!isCtrl) {
        QUALITY_CATEGORY_KEYS.forEach((k) => state.activeQualityFilters.delete(k));
      }
      for (let i = minIdx; i <= maxIdx; i++) {
        state.activeQualityFilters.add(QUALITY_CATEGORY_KEYS[i]);
      }
      if (!state.lastQualityAnchorKey) state.lastQualityAnchorKey = anchorKey;
    } else if (isCtrl) {
      if (state.activeQualityFilters.has(key)) {
        state.activeQualityFilters.delete(key);
      } else {
        state.activeQualityFilters.add(key);
      }
      state.lastQualityAnchorKey = key;
    } else {
      QUALITY_CATEGORY_KEYS.forEach((k) => state.activeQualityFilters.delete(k));
      state.activeQualityFilters.add(key);
      state.lastQualityAnchorKey = key;
    }
  }

  try {
    localStorage.setItem('bili_cleaner_active_quality_filters', JSON.stringify([...state.activeQualityFilters]));
  } catch {}

  document.querySelectorAll('.bili-cleaner-quality-filter-row').forEach(updateQualityFilterButtons);

  const unreadyCards = [];
  const container = qualityHandlers.getMainListContainer(document) || document;
  const seenCards = new Set();
  container.querySelectorAll('.video-list-item, div[class*="col_"], .bili-live-card').forEach((el) => {
    const card = el.closest('[class*="col_"], .video-list-item, .bili-live-card') || el;
    if (seenCards.has(card)) return;
    seenCards.add(card);
    if (card.dataset.qualityClass === undefined) {
      unreadyCards.push(card);
      return;
    }
    const qClass = card.dataset.qualityClass;
    const isSyntaxFail = card.dataset.syntaxPass === '0';
    const isQualityFail =
      state.isEvaluationBadge &&
      state.activeQualityFilters.size > 0 &&
      (!qClass || !state.activeQualityFilters.has(qClass));
    const innerCard = card.querySelector('.bili-video-card, .bili-live-card') || card;
    if (isQualityFail) {
      innerCard.classList.remove('bili-cleaner-dimmed');
      card.style.setProperty('display', 'none', 'important');
    } else {
      card.style.removeProperty('display');
      innerCard.classList.toggle('bili-cleaner-dimmed', isSyntaxFail);
    }
  });
  if (unreadyCards.length > 0) {
    qualityHandlers.filterDOMElements(unreadyCards);
  }
  if (state.isEvaluationBadge) {
    updateQualityFilterCounts();
  }
  qualityHandlers.syncWaterfallLifecycle('filter');
}

/**
 * 挂载/更新品质药丸筛选行（位置 A：嵌入 .more-conditions）
 */
export function injectQualityFilterRow(container) {
  if (!container || !container.isConnected) return;
  if (!state.isEvaluationBadge || !isVideoSearchPath()) {
    const oldRow = container.querySelector('.bili-cleaner-quality-filter-row');
    if (oldRow) oldRow.remove();
    return;
  }

  let filterRow = container.querySelector(':scope > .bili-cleaner-quality-filter-row');
  if (!filterRow) {
    filterRow = document.createElement('div');
    filterRow.className = 'search-condition-row bili-cleaner-quality-filter-row';
    container.appendChild(filterRow);
  }

  let isFirstRender = false;
  if (!filterRow.dataset.rendered) {
    isFirstRender = true;
    filterRow.dataset.rendered = 'true';
    filterRow.innerHTML = `
      <div class="bili-cleaner-filter-label" title="点击单选，支持按住 Ctrl 多选、按住 Shift 范围连选">🏷️ 视频品质:</div>
      <div class="bili-cleaner-filter-pills-box"></div>
    `;
    const box = filterRow.querySelector('.bili-cleaner-filter-pills-box');
    QUALITY_FILTER_OPTIONS.forEach((opt) => {
      const btn = document.createElement('div');
      btn.className = 'bili-cleaner-filter-pill-btn';
      if (opt.isAll) btn.classList.add('pill-all');
      btn.dataset.key = opt.key;
      btn.innerHTML = `<span class="bili-cleaner-pill-text">${opt.label}</span><span class="bili-cleaner-pill-count"></span>`;
      if (opt.criteria) {
        const actionTip = opt.isAll
          ? '点击重置为全部'
          : '点击单选 | 按住 Ctrl 点击多选 | 按住 Shift 点击范围连选';
        const weightLine = opt.isAll ? '' : `\n【参考分权重】${formatTrackWeights(opt.key)}`;
        btn.title = `【${opt.label}】筛选标准：\n${opt.criteria}${weightLine}\n────────────────────\n💡 ${actionTip}`;
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleQualityFilter(opt.key, e);
      });
      box.appendChild(btn);
    });
  }

  updateQualityFilterButtons(filterRow);
  if (isFirstRender) {
    updateQualityFilterCounts();
  }
}

/**
 * 统计当前已加载视频卡片在各品级下的数量（非灰色卡片 / 总数）并更新按钮展示
 */
export function updateQualityFilterCounts() {
  if (!state.isEvaluationBadge) return;
  const rows = document.querySelectorAll('.bili-cleaner-quality-filter-row');
  if (!rows.length) return;

  const container = qualityHandlers.getMainListContainer(document) || document;
  const cards = container.querySelectorAll('[data-syntax-pass]');
  const counts = { all: { clear: 0, total: 0 } };
  QUALITY_CATEGORY_KEYS.forEach((k) => {
    counts[k] = { clear: 0, total: 0 };
  });

  const seenCards = new Set();
  cards.forEach((el) => {
    const card = el.closest('[class*="col_"], .video-list-item, .bili-live-card') || el;
    if (seenCards.has(card)) return;
    seenCards.add(card);
    if (!card.isConnected) return;
    if (card.dataset.isLive === '1') return;
    if (card.dataset.externalHidden === '1') return;

    const isClear = card.dataset.syntaxPass === '1';
    const qClass = card.dataset.qualityClass || '';

    counts.all.total++;
    if (isClear) counts.all.clear++;

    if (qClass && counts[qClass]) {
      counts[qClass].total++;
      if (isClear) counts[qClass].clear++;
    }
  });

  const showTotal = state.isSyntaxFilter && state.isDimmed;
  rows.forEach((row) => {
    row.querySelectorAll('.bili-cleaner-filter-pill-btn').forEach((btn) => {
      const key = btn.dataset.key;
      const stat = counts[key];
      const countEl = btn.querySelector('.bili-cleaner-pill-count');
      if (stat && countEl) {
        countEl.textContent = showTotal ? `(${stat.clear}/${stat.total})` : `(${stat.clear})`;
        btn.classList.toggle('is-empty', key !== 'all' && (showTotal ? stat.total === 0 : stat.clear === 0));
      }
    });
  });
}

/**
 * 从 DOM 卡片节点回退提取播放量、弹幕与时长
 */
export function extractStatFromCard(card) {
  let play = 0;
  let danmaku = 0;
  let duration = '';
  const statItems = card.querySelectorAll('.bili-video-card__stats--item');
  if (statItems.length >= 1) {
    play = parseStatText(statItems[0].textContent);
  }
  if (statItems.length >= 2) {
    danmaku = parseStatText(statItems[1].textContent);
  }
  const durEl = card.querySelector('.bili-video-card__stats__duration');
  if (durEl) {
    duration = durEl.textContent.trim();
  }
  return { play, like: 0, favorites: 0, danmaku, duration, review: 0, isPartial: true };
}

/**
 * 统一计算视频互动指标与时长/播放量修正权重
 */
export function computeQualityMetrics(stat) {
  const play = stat?.play || 0;
  const like = stat?.like || 0;
  const favorites = stat?.favorites || 0;
  const danmaku = stat?.danmaku || 0;
  const review = stat?.review || 0;
  const pubdate = Number(stat?.pubdate) || 0;
  const ageDays = pubdate > 0 ? Math.max(0, (Date.now() / 1000 - pubdate) / 86400) : -1;
  const durationMinutes = parseDurationMinutes(stat?.duration);

  const likeRatio = play > 0 ? like / play : 0;
  const favRatio = play > 0 ? favorites / play : 0;
  const favLikeRatio = like > 0 ? favorites / like : favorites > 0 ? 1 : 0;
  const reviewRatio = play > 0 ? review / play : 0;
  const reviewLikeRatio = like > 0 ? review / like : review > 0 ? 1 : 0;
  const danmakuDensity = durationMinutes > 0 ? danmaku / durationMinutes : 0;

  const durFactor = durationMinutes > 0 ? Math.min(2.0, Math.max(0.4, Math.sqrt(durationMinutes / 5.0))) : 1.0;
  const playFactor = play > 50000 ? Math.min(1.6, 1.0 + 0.2 * Math.log10(play / 50000)) : 1.0;

  const normLikeRatio = likeRatio * durFactor * playFactor;
  const normFavRatio = favRatio * durFactor * playFactor;

  return {
    play,
    like,
    favorites,
    danmaku,
    review,
    pubdate,
    ageDays,
    durationMinutes,
    likeRatio,
    favRatio,
    favLikeRatio,
    reviewRatio,
    reviewLikeRatio,
    danmakuDensity,
    durFactor,
    playFactor,
    normLikeRatio,
    normFavRatio,
  };
}

/**
 * 按杀戮尖塔式三层模型（品级底分 + 赛道表现浮动 + 明码词条加减）计算完整评分明细
 */
export function computeScoreBreakdown(metrics, qualityClass, typename = '', evalContext = null) {
  if (!metrics || metrics.play <= 0) {
    return { score: 0, base: 0, floatScore: 0, bonusTotal: 0, rawBonusTotal: 0, capType: '', bonuses: [] };
  }
  let track = HEALTH_SCORE_TRACKS[qualityClass] || DEFAULT_HEALTH_TRACK;
  const band = SCORE_TIER_BANDS[qualityClass] || SCORE_TIER_BANDS['q-routine'];
  const isHardcoreZone = Boolean(typename && HARDCORE_BOOST_ZONE_RE.test(typename));
  const isEntZone = !isHardcoreZone && Boolean(typename && ENTERTAINMENT_ZONE_RE.test(typename));

  if (track === DEFAULT_HEALTH_TRACK && isHardcoreZone) {
    track = { like: 0.45, fav: 0.5, dm: 0.05, review: 0, noDurPenalty: false };
  }

  const effectiveDur = track.noDurPenalty || track.noBonus ? 1.0 : metrics.durFactor;
  const effectivePlay = track.noBonus ? 1.0 : metrics.playFactor;

  const smoothPlay = metrics.play + 2000;
  const smoothLikeRatio = ((metrics.like + 40) / smoothPlay) * effectiveDur * effectivePlay;
  const smoothFavRatio = ((metrics.favorites + 20) / smoothPlay) * effectiveDur * effectivePlay;

  const likeScore = 100 * (1 - Math.exp(-smoothLikeRatio / 0.06));
  const favScore = 100 * (1 - Math.exp(-smoothFavRatio / 0.035));
  const dmScore = 100 * (1 - Math.exp(-metrics.danmakuDensity / 18));
  const reviewScore = 100 * (1 - Math.exp(-metrics.reviewRatio / 0.006));

  const perfRatio = Math.min(
    1,
    Math.max(0, (likeScore * track.like + favScore * track.fav + dmScore * track.dm + reviewScore * track.review) / 100)
  );
  const floor = band.perfFloor || 0;
  const ceil = band.perfCeil || 1;
  const span = Math.max(0.05, ceil - floor);
  const stretchedPerf = Math.min(1, Math.max(0, (perfRatio - floor) / span));
  const curvedPerf = band.base >= 50 ? Math.pow(stretchedPerf, 1.15) : Math.pow(stretchedPerf, 0.9);
  const floatScore = Math.round(curvedPerf * band.floatMax);

  const bonuses = [];
  if (!track.noBonus && qualityClass !== 'q-low-sample') {
    if (metrics.likeRatio >= 0.1 && metrics.favRatio >= 0.05) {
      bonuses.push({ label: '🔥 三连拉满', delta: 3 });
    }
    if (metrics.likeRatio >= 0.15 && metrics.like >= 1000) {
      bonuses.push({ label: '🌟 极致口碑', delta: 3 });
    }
    if (metrics.favRatio >= 0.08 && metrics.favorites >= 300) {
      bonuses.push({ label: '📌 极高藏播', delta: 3 });
    }
    if (metrics.favLikeRatio >= 1.2 && metrics.favorites >= 500) {
      bonuses.push({ label: '📚 压箱宝典', delta: 4 });
    } else if (metrics.favLikeRatio >= 0.9 && metrics.favorites >= 300) {
      bonuses.push({ label: '💎 纯度极高', delta: 2 });
    }
    const playLikeRatio = metrics.likeRatio * effectivePlay;
    const playFavRatio = metrics.favRatio * effectivePlay;
    const isPhenomenal = metrics.play >= 3000000 && playLikeRatio >= 0.05 && playFavRatio >= 0.025;
    if (isPhenomenal) {
      bonuses.push({ label: '👑 现象级破圈', delta: 4 });
    } else if (metrics.play >= 1000000 && playLikeRatio >= 0.05) {
      bonuses.push({ label: '🌊 百万不稀释', delta: 3 });
    }
    if (metrics.durationMinutes >= 45 && metrics.normLikeRatio >= 0.04) {
      bonuses.push({ label: '🎬 超长精作', delta: 3 });
    } else if (metrics.durationMinutes >= 20 && metrics.normLikeRatio >= 0.05) {
      bonuses.push({ label: '⏱️ 长篇硬核', delta: 2 });
    } else if (metrics.durationMinutes > 0 && metrics.durationMinutes <= 2 && metrics.likeRatio >= 0.1 && metrics.favRatio >= 0.04) {
      bonuses.push({ label: '⚡ 短小精悍', delta: 2 });
    }
    if (metrics.durationMinutes >= 15 && metrics.favLikeRatio >= 0.5 && SERIES_INTENT_RE.test(evalContext?.title || '')) {
      bonuses.push({ label: '📑 系统合集', delta: 1 });
    }
    if (metrics.likeRatio >= 0.05 && metrics.favRatio >= 0.025 && metrics.danmakuDensity >= 8 && metrics.reviewRatio >= 0.002) {
      bonuses.push({ label: '⚖️ 六边形平衡', delta: 2 });
    }
    if (metrics.danmakuDensity >= 30 && metrics.danmaku >= 500) {
      bonuses.push({ label: '💬 满屏名场面', delta: 2 });
    } else if (metrics.durationMinutes >= 3 && metrics.danmakuDensity < 0.5 && metrics.likeRatio >= 0.06) {
      bonuses.push({ label: '🔇 静默纯享', delta: 1 });
    }
    if (metrics.review >= 2000 && metrics.likeRatio >= 0.04 && metrics.reviewLikeRatio >= 0.02 && metrics.reviewLikeRatio <= 0.15) {
      bonuses.push({ label: '💬 热评如潮', delta: 3 });
    } else if (metrics.review >= 500 && metrics.likeRatio >= 0.05 && metrics.reviewLikeRatio >= 0.02 && metrics.reviewLikeRatio <= 0.12) {
      bonuses.push({ label: '🗣️ 深度共鸣', delta: 2 });
    }
    if (metrics.ageDays >= 1095 && (playLikeRatio >= 0.05 || playFavRatio >= 0.03)) {
      bonuses.push({ label: '🏛️ 三年经典', delta: 4 });
    } else if (metrics.ageDays >= 365 && (playLikeRatio >= 0.05 || playFavRatio >= 0.03)) {
      bonuses.push({ label: '🏛️ 跨年长青', delta: 2 });
    } else if (metrics.ageDays >= 0 && metrics.ageDays < 2 && band.base >= 50) {
      bonuses.push({ label: '⏳ 新片冷静', delta: -3 });
    }
    if (metrics.play >= 100000 && metrics.likeRatio < 0.015 && metrics.favRatio < 0.008) {
      bonuses.push({ label: '🕳️ 标题党预警', delta: -3 });
    }
    if (!isHardcoreZone && metrics.reviewLikeRatio >= 0.2 && metrics.review >= 300) {
      bonuses.push({ label: '⚔️ 争议高发', delta: -2 });
    }
    if (!isHardcoreZone && metrics.durationMinutes >= 10 && metrics.danmaku < 10 && metrics.play >= 10000) {
      bonuses.push({ label: '🤖 长篇冷清', delta: -1 });
    }
    if (isHardcoreZone) {
      bonuses.push({ label: '📂 干货分区', delta: 1 });
    } else if (isEntZone && qualityClass !== 'q-hall-of-fame' && !isPhenomenal) {
      bonuses.push({ label: '🎈 娱乐微调', delta: -2 });
    }
    if (qualityClass === 'q-routine' && metrics.likeRatio < 0.02 && metrics.favRatio < 0.01) {
      bonuses.push({ label: '📉 互动平淡', delta: -4 });
    }
  }

  const rawBonusTotal = bonuses.reduce((sum, b) => sum + b.delta, 0);
  const bonusTotal = Math.min(12, rawBonusTotal);
  const rawTotal = band.base + floatScore + bonusTotal;
  const score = Math.min(band.max, Math.max(band.min, rawTotal));
  const capType = rawTotal > band.max ? 'max' : rawTotal < band.min ? 'min' : '';

  return { score, base: band.base, floatScore, bonusTotal, rawBonusTotal, capType, bonuses };
}

export function computeHealthScore(metrics, qualityClass, typename = '') {
  return computeScoreBreakdown(metrics, qualityClass, typename).score;
}

/**
 * 纯视频品质象限判定函数（返回命中象限对象）
 */
export function getQualityQuadrant(stat, precomputedMetrics = null, evalContext = null) {
  if (!stat) return null;
  if (stat.isPartial) return null;

  const {
    play,
    like,
    favorites,
    danmaku,
    review,
    durationMinutes,
    likeRatio,
    favRatio,
    favLikeRatio,
    reviewRatio,
    reviewLikeRatio,
    danmakuDensity,
    normLikeRatio,
    normFavRatio,
  } = precomputedMetrics || computeQualityMetrics(stat);

  const typename = stat.typename || '';
  const combinedText = `${evalContext?.title || ''} ${evalContext?.tags || ''} ${typename}`;
  const hasTutorialIntent = TUTORIAL_INTENT_RE.test(combinedText);
  const isHardcoreZone = Boolean(typename && HARDCORE_BOOST_ZONE_RE.test(typename));
  const isEntZone = !isHardcoreZone && Boolean(typename && ENTERTAINMENT_ZONE_RE.test(typename));

  let hardcoreMult = 1.0;
  let minFavLikeForNorm = 0.4;
  if (isHardcoreZone || hasTutorialIntent) {
    hardcoreMult = 0.85;
    minFavLikeForNorm = 0.3;
  } else if (isEntZone) {
    hardcoreMult = 1.15;
    minFavLikeForNorm = 0.55;
  }

  const debateRatioThreshold = isHardcoreZone || hasTutorialIntent ? 0.18 : 0.1;
  const dmDensityMult = isEntZone ? 1.15 : 1.0;
  const isDanmakuHigh =
    (danmakuDensity >= 15 * dmDensityMult && danmaku >= 300) ||
    (danmaku >= 3000 && danmakuDensity >= 8 * dmDensityMult);
  const isReviewDebated =
    reviewLikeRatio >= debateRatioThreshold &&
    ((review >= 300 && reviewRatio >= 0.0035) || (review >= 1500 && reviewRatio >= 0.002));

  const isHardcoreMatch =
    durationMinutes >= 1.5 &&
    ((favLikeRatio >= minFavLikeForNorm &&
      ((play >= 5000 && normFavRatio >= 0.04 * hardcoreMult && favorites >= 250) ||
        (favorites >= 2000 && normFavRatio >= 0.025 * hardcoreMult))) ||
      (play >= 3000 && favorites >= 120 && favLikeRatio >= 0.75 && normFavRatio >= 0.025 * hardcoreMult));

  if (play < 3000) {
    if (play >= 1000 && (like >= 150 || favorites >= 80) && (normLikeRatio >= 0.08 || normFavRatio >= 0.045)) {
      return {
        className: 'q-hidden-gem',
        tag: '💎 冷门宝藏',
        desc: '小众高纯度佳品，播放虽少但互动扎实',
      };
    }
    return {
      className: 'q-low-sample',
      tag: '🌱 样本较少',
      desc: '数据样本量较少（播放量 < 3000），暂不作定性评级',
    };
  } else if (
    play >= 3000 &&
    like > 0 &&
    (((durationMinutes <= 15 || durationMinutes === 0) && likeRatio < 0.012 && favRatio < 0.005) ||
      (durationMinutes > 15 && likeRatio < 0.005 && favRatio < 0.002))
  ) {
    return {
      className: 'q-warning',
      tag: '⚠️ 谨慎观看',
      desc: '高播放低评价，含金量较低谨慎点击',
    };
  } else if (
    durationMinutes >= 1.5 &&
    play >= 20000 &&
    normLikeRatio >= 0.07 &&
    normFavRatio >= 0.035 &&
    like >= 1500 &&
    favorites >= 800
  ) {
    return {
      className: 'q-hall-of-fame',
      tag: '🏆 殿堂神作',
      desc: '殿堂级神作，三连爆满无需犹豫',
    };
  } else if (
    durationMinutes > 0 &&
    durationMinutes < 1.5 &&
    ((play >= 20000 && like >= 1500 && (likeRatio >= 0.06 || favRatio >= 0.03)) ||
      (play >= 10000 && like >= 1000 && likeRatio >= 0.08) ||
      (like >= 30000 && (likeRatio >= 0.03 || favRatio >= 0.015)))
  ) {
    return {
      className: 'q-viral-short',
      tag: '⚡ 爆款短片',
      desc: '高能快节奏短片，互动爆棚完播极高',
    };
  } else if (
    play < 20000 &&
    like >= 200 &&
    favorites >= 80 &&
    (normLikeRatio >= 0.08 || normFavRatio >= 0.045)
  ) {
    return {
      className: 'q-hidden-gem',
      tag: '💎 冷门宝藏',
      desc: '小众冷门宝藏，播放虽少但纯度极高',
    };
  } else if (isHardcoreMatch) {
    return {
      className: 'q-hardcore',
      tag: '💡 硬核干货',
      desc: '顶级实用干货，建议立即收藏备用',
    };
  } else if ((play >= 5000 && normLikeRatio >= 0.07 && like >= 400) || (like >= 5000 && normLikeRatio >= 0.045)) {
    return {
      className: 'q-high-reputation',
      tag: '⭐ 高口碑佳作',
      desc: '观众清一色好评，极高品质无踩雷',
    };
  } else if (
    play >= 10000 &&
    normLikeRatio >= 0.045 &&
    normFavRatio >= 0.022 &&
    like >= 600 &&
    favorites >= 300
  ) {
    return {
      className: 'q-balanced-masterpiece',
      tag: '🏅 综合标杆',
      desc: '赞藏双优全面扎实，六边形无短板综合标杆',
    };
  } else if (isDanmakuHigh && isReviewDebated) {
    return {
      className: 'q-opinion-storm',
      tag: '💥 话题焦点',
      desc: '弹幕刷屏与评论热议齐飞，全网热议/深度探讨话题焦点',
    };
  } else if (isReviewDebated) {
    return {
      className: 'q-heated-debate',
      tag: '💬 激辩热议',
      desc: '评论区高密度交锋对线，观点碰撞引发深度热议',
    };
  } else if (isDanmakuHigh) {
    return {
      className: 'q-danmaku-carnival',
      tag: '🔥 弹幕密集',
      desc: '弹幕密集高频，高能互动、乐子或热议焦点',
    };
  }

  return {
    className: 'q-routine',
    tag: '🍀 稳健良作',
    desc: '各项数据均衡扎实，品质稳健可靠',
  };
}

/**
 * 在视频封面 .v-img.bili-video-card__cover 内挂载/更新评价勋章列
 */
export function renderBadgeColumn(
  coverEl,
  stat,
  precomputedQuadrant = undefined,
  precomputedMetrics = null,
  evalContext = null
) {
  if (!coverEl) return;
  if (!state.isEvaluationBadge) {
    const existing = coverEl.querySelector(':scope > .bili-cleaner-badge-col');
    if (existing) existing.remove();
    return;
  }

  const metrics = precomputedMetrics || (stat && !stat.isPartial ? computeQualityMetrics(stat) : null);
  const quadrant = precomputedQuadrant !== undefined ? precomputedQuadrant : getQualityQuadrant(stat, metrics, evalContext);
  if (!quadrant) {
    const existing = coverEl.querySelector(':scope > .bili-cleaner-badge-col');
    if (existing) existing.remove();
    return;
  }

  if (!state.isEvalFullMode && (quadrant.className === 'q-routine' || quadrant.className === 'q-low-sample')) {
    const existing = coverEl.querySelector(':scope > .bili-cleaner-badge-col');
    if (existing) existing.remove();
    return;
  }

  const {
    play,
    like,
    favorites,
    danmaku,
    review,
    durationMinutes,
    likeRatio,
    favRatio,
    reviewRatio,
    danmakuDensity,
    durFactor,
    playFactor,
  } = metrics;
  const scoreDetail = computeScoreBreakdown(metrics, quadrant.className, stat?.typename || '', evalContext);
  const healthScore = scoreDetail.score;

  let badgeCol = coverEl.querySelector(':scope > .bili-cleaner-badge-col');
  if (!badgeCol) {
    badgeCol = document.createElement('div');
    badgeCol.className = 'bili-cleaner-badge-col';
    coverEl.appendChild(badgeCol);
  }

  const tipLines = [`【${quadrant.tag}】${quadrant.desc}`, '────────────────────'];
  if (stat?.typename) {
    tipLines.push(`📂 分区: ${stat.typename}`);
  }
  if (play > 0) {
    const bonusCapNote = scoreDetail.rawBonusTotal > 12 ? `，上限封顶` : '';
    const bonusPart =
      scoreDetail.bonusTotal !== 0
        ? scoreDetail.bonusTotal > 0
          ? ` + 词条${scoreDetail.bonusTotal}${bonusCapNote}`
          : ` - 词条${Math.abs(scoreDetail.bonusTotal)}`
        : '';
    const bandCapNote = scoreDetail.capType === 'max' ? '，品级封顶' : scoreDetail.capType === 'min' ? '，品级保底' : '';
    tipLines.push(`📊 综合参考分: ${healthScore} (基础${scoreDetail.base} + 表现${scoreDetail.floatScore}${bonusPart}${bandCapNote})`);
    if (scoreDetail.bonuses.length > 0) {
      tipLines.push(`✨ 结算词条: ${scoreDetail.bonuses.map((b) => `${b.label}(${b.delta > 0 ? '+' : ''}${b.delta})`).join(' · ')}`);
    }
  }
  if (like > 0) {
    tipLines.push(`👍 赞播比: ${(likeRatio * 100).toFixed(1)}% (${formatStat(like)})`);
  }
  if (favorites > 0) {
    tipLines.push(`⭐ 藏播比: ${(favRatio * 100).toFixed(1)}% (${formatStat(favorites)})`);
  }
  if (play > 0) {
    const playFactorText = playFactor >= 1.05 ? ` (播放权重 ${playFactor.toFixed(2)}x)` : '';
    tipLines.push(`▶️ 播放量: ${formatStat(play)}${playFactorText}`);
  }
  if (danmaku > 0) {
    const densityText = durationMinutes > 0 ? ` (${danmakuDensity.toFixed(1)}条/分)` : '';
    tipLines.push(`💬 弹幕数: ${formatStat(danmaku)}${densityText}`);
  }
  if (review > 0) {
    tipLines.push(`📝 评论数: ${formatStat(review)} (评播比 ${(reviewRatio * 100).toFixed(2)}%)`);
  }
  if (stat?.duration) {
    const factorText =
      durationMinutes > 0 && Math.abs(durFactor - 1.0) >= 0.05 ? ` (时长权重 ${durFactor.toFixed(2)}x)` : '';
    tipLines.push(`⏱️ 视频时长: ${formatDuration(stat.duration)}${factorText}`);
  }
  if (metrics.pubdate > 0) {
    const pd = new Date(metrics.pubdate * 1000);
    const yyyy = pd.getFullYear();
    const mm = String(pd.getMonth() + 1).padStart(2, '0');
    const dd = String(pd.getDate()).padStart(2, '0');
    const daysText = metrics.ageDays >= 0 ? ` (${Math.floor(metrics.ageDays)}天前)` : '';
    tipLines.push(`📅 发布时间: ${yyyy}-${mm}-${dd}${daysText}`);
  }

  const tip = tipLines.join('\n');
  const showInlineScore = play > 0 && quadrant.className !== 'q-low-sample';
  const scoreText = showInlineScore ? `· ${healthScore}` : '';

  const pill = badgeCol.querySelector('.bili-cleaner-badge-pill');
  if (pill && pill.classList.contains(quadrant.className)) {
    if (pill.title !== tip) pill.title = tip;
    let scoreEl = pill.querySelector('.bili-cleaner-badge-score');
    if (showInlineScore) {
      if (!scoreEl) {
        scoreEl = document.createElement('span');
        scoreEl.className = 'bili-cleaner-badge-score';
        pill.appendChild(scoreEl);
      }
      if (scoreEl.textContent !== scoreText) scoreEl.textContent = scoreText;
    } else if (scoreEl) {
      scoreEl.remove();
    }
    return;
  }

  const scoreHtml = showInlineScore ? `<span class="bili-cleaner-badge-score">${scoreText}</span>` : '';
  badgeCol.innerHTML = `
    <div class="bili-cleaner-badge-pill ${quadrant.className}">
      <span class="bili-cleaner-badge-tag">${quadrant.tag}</span>
      ${scoreHtml}
    </div>
  `;
  const newPill = badgeCol.querySelector('.bili-cleaner-badge-pill');
  if (newPill) newPill.title = tip;
}
