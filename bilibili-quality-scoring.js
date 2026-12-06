// ==UserScript==
// @name         Bilibili 视频品质与打分核心（脚本猫适配）
// @namespace    https://github.com/Kirosca/bilibili-search-cleaner
// @version      3.1.3
// @description  从 Bilibili 搜索净化脚本抽离的视频品质分类与三层打分模块；直接安装可渲染品质胶囊，也支持脚本猫 @require
// @author       Kirosca
// @license      MIT
// @match        *://search.bilibili.com/*
// @run-at       document-start
// @grant        unsafeWindow
// ==/UserScript==

/**
 * Bilibili 视频品质与打分核心模块
 *
 * 从 `bilibili-search-cleaner-v2.1.0.user手搓.js` 中抽离。
 * 核心工厂仅包含与菜单、DOM、页面状态无关的纯逻辑：
 *   - 品质筛选选项与分类键
 *   - 播放/点赞/收藏/弹幕/评论/时长指标计算
 *   - 12 类视频品质象限判定
 *   - 赛道权重、品级分数带与三层评分模型
 *
 * 文件末尾另有一个独立运行层：直接安装本脚本时读取页面数据并渲染轻量品质胶囊；
 * 作为 @require 被主脚本引用时不会启动 UI，避免与主脚本重复渲染。
 *
 * 不包含（仍保留在主脚本中，因为它们依赖主脚本的 DOM 与运行时状态）：
 *   - 菜单开关、localStorage 持久化
 *   - 品质药丸筛选行的注入、点击与计数
 *   - 主脚本的封面品质胶囊 `renderBadgeColumn`（独立层使用精简版 bqc 渲染）
 *   - `filterDOMElements` 中的品质关卡与渲染挂载
 *
 * 加载方式：
 *   - 脚本猫 / Tampermonkey / Violentmonkey 直接安装：注入全局 `BiliQualityScoring`，
 *     并自动在搜索页渲染轻量品质胶囊（`.bqc-badge-col`）
 *   - 作为 @require：只导出全局 API，不启动独立 UI，避免与主脚本重复渲染
 *   - 浏览器 <script> 直接加载：挂载到 `globalThis.BiliQualityScoring`
 *   - Node/CommonJS：`const quality = require('./bilibili-quality-scoring.js')`
 */

(function (root, factory) {
    const api = factory();

    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }

    // 脚本猫/Tampermonkey/Violentmonkey：
    // @require 模式通常与主脚本共享沙箱，globalThis 即可访问；
    // 独立安装时再通过 unsafeWindow 暴露给页面上下文，方便其他脚本读取。
    const targets = [root];
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) targets.push(unsafeWindow);
    if (typeof window !== 'undefined' && window) targets.push(window);
    if (typeof self !== 'undefined' && self) targets.push(self);

    for (const target of targets) {
        try {
            target.BiliQualityScoring = api;
        } catch (e) {}
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
    'use strict';

    const VERSION = '3.1.3';

    // ==========================================
    // 1. 品质筛选选项与分类键
    // ==========================================

    const QUALITY_FILTER_OPTIONS = [
        {
            key: 'all',
            label: '全部',
            isAll: true,
            criteria: '不限制品质分类，展示当前搜索词下的全部有效视频'
        },
        {
            key: 'q-hall-of-fame',
            label: '🏆 殿堂神作',
            criteria: '时长 ≥ 90秒，且播放 ≥ 2万，赞播比*权重 ≥ 7%，藏播比*权重 ≥ 3.5%，赞 ≥ 1500，藏 ≥ 800\n【特点】长篇深度精作，双率断层爆棚，三连拉满的顶峰神作'
        },
        {
            key: 'q-hardcore',
            label: '💡 硬核干货',
            criteria: '时长 ≥ 90秒，且 (藏赞比 ≥ 40% 且 ((播放 ≥ 5000 且 藏播比*权重 ≥ 4%，藏 ≥ 250) 或 (藏 ≥ 2000 且 藏播比*权重 ≥ 2.5%)) 或 (播放 ≥ 3000 且 藏 ≥ 120 且 藏赞比 ≥ 75% 且 藏播比*权重 ≥ 2.5%))\n【特点】收藏转化与藏赞比极高，深度实用干货与知识合集（干货区门槛-15%，娱乐区+15%）'
        },
        {
            key: 'q-high-reputation',
            label: '⭐ 高口碑佳作',
            criteria: '(播放 ≥ 5000 且 赞播比*权重 ≥ 7%，赞 ≥ 400) 或 (赞 ≥ 5000 且 赞播比*权重 ≥ 4.5%)\n【特点】观众清一色好评点赞，高认可度优质佳作（时长/播放加权）'
        },
        {
            key: 'q-balanced-masterpiece',
            label: '🏅 综合标杆',
            criteria: '播放 ≥ 1万 且 赞播比*权重 ≥ 4.5%，藏播比*权重 ≥ 2.2%，赞 ≥ 600，藏 ≥ 300\n【特点】赞藏双优全面扎实，六边形无短板水准（时长/播放加权）'
        },
        {
            key: 'q-hidden-gem',
            label: '💎 冷门宝藏',
            criteria: '((1000 ≤ 播放 < 3000 且 (赞 ≥ 150 或 藏 ≥ 80)) 或 (3000 ≤ 播放 < 2万 且 赞 ≥ 200，藏 ≥ 80))，且 (赞播比*权重 ≥ 8% 或 藏播比*权重 ≥ 4.5%)\n【特点】中小样本下的极高纯度遗珠，小众高分佳作（时长/播放加权）'
        },
        {
            key: 'q-routine',
            label: '🍀 稳健良作',
            criteria: '播放 ≥ 3000，且未触碰避坑线 (≤15分需赞播比≥1.2%或藏播比≥0.5%；>15分需赞播比≥0.5%或藏播比≥0.2%)，各项数据平稳均衡\n【特点】品质可靠健康，内容扎实的中流砥柱良品'
        },
        {
            key: 'q-opinion-storm',
            label: '💥 话题焦点',
            criteria: '弹幕密集 (密度≥15条/分且弹幕≥300，或弹幕≥3000且密度≥8；娱乐区+15%) 且 评赞比 ≥ 10% (干货/教程向 ≥ 18%)\n【特点】弹幕刷屏与评论热议齐飞，全网热议/深度探讨'
        },
        {
            key: 'q-heated-debate',
            label: '💬 激辩热议',
            criteria: '评赞比 ≥ 10% (干货/教程向 ≥ 18%) 且 评论绝对量大 (评≥300且评播比≥0.35% 或 评≥1500且评播比≥0.2%)\n【特点】长篇评论密集对线，观点激烈深度碰撞'
        },
        {
            key: 'q-danmaku-carnival',
            label: '🔥 弹幕密集',
            criteria: '弹幕密度 ≥ 15条/分 且 弹幕 ≥ 300，或 弹幕总量 ≥ 3000 且密度 ≥ 8条/分（娱乐分区密度门槛上调 15%）\n【特点】弹幕高频如潮，高能互动、笑点或名场面聚集'
        },
        {
            key: 'q-viral-short',
            label: '⚡ 爆款短片',
            criteria: '时长 < 90秒，且 (播放 ≥ 2万 且 赞 ≥ 1500，赞播比 ≥ 6% 或 藏播比 ≥ 3%) 或 (播放 ≥ 1万 且 赞 ≥ 1000 且 赞播比 ≥ 8%) 或 (赞 ≥ 3万 且 (赞播比 ≥ 3% 或 藏播比 ≥ 1.5%))\n【特点】高能快节奏短片，完播互动极高，爆款短视频精选'
        },
        {
            key: 'q-low-sample',
            label: '🌱 样本较少',
            criteria: '播放量 < 3000（未触发极小样本破格冷门宝藏）\n【特点】早期冷门或新发视频，样本量较少暂不作定性评级'
        }
    ];

    // 参与范围选择与单选排他的基础品质分类键（有序）
    const QUALITY_CATEGORY_KEYS = [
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
        'q-low-sample'
    ];

    // ==========================================
    // 2. 指标解析
    // ==========================================

    // 解析时间时长为分钟浮点数（用于计算弹幕密度）
    function parseDurationMinutes(val) {
        if (!val && val !== 0) return 0;
        if (typeof val === 'number') return val > 0 ? (val / 60) : 0;
        const parts = String(val).trim().split(':').map(Number);
        if (parts.length === 3) return parts[0] * 60 + parts[1] + parts[2] / 60;
        if (parts.length === 2) return parts[0] + parts[1] / 60;
        const num = parseFloat(val);
        return (!isNaN(num) && num > 0) ? (num / 60) : 0;
    }

    // 从 DOM 节点文本解析数值（支持万/亿/k 缩写，如 '62.3万' -> 623000）
    function parseStatText(text) {
        if (!text) return 0;
        const clean = String(text).replace(/[^\d.万亿wWkK]/g, '').trim();
        if (!clean) return 0;
        if (clean.includes('万') || clean.toLowerCase().endsWith('w')) {
            return parseFloat(clean) * 10000;
        }
        if (clean.includes('亿')) {
            return parseFloat(clean) * 100000000;
        }
        if (clean.toLowerCase().endsWith('k')) {
            return parseFloat(clean) * 1000;
        }
        return parseFloat(clean) || 0;
    }

    // 从 DOM 卡片节点回退提取播放量、弹幕与时长
    function extractStatFromCard(card) {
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

    // ==========================================
    // 3. 互动指标计算
    // ==========================================

    // 统一计算视频互动指标与时长/播放量修正权重
    function computeQualityMetrics(stat) {
        const play = stat?.play || 0;
        const like = stat?.like || 0;
        const favorites = stat?.favorites || 0;
        const danmaku = stat?.danmaku || 0;
        const review = stat?.review || 0;
        const pubdate = Number(stat?.pubdate) || 0;
        const ageDays = pubdate > 0 ? Math.max(0, (Date.now() / 1000 - pubdate) / 86400) : -1;
        const durationMinutes = parseDurationMinutes(stat?.duration);

        const likeRatio = play > 0 ? (like / play) : 0;
        const favRatio = play > 0 ? (favorites / play) : 0;
        const favLikeRatio = like > 0 ? (favorites / like) : (favorites > 0 ? 1 : 0);
        const reviewRatio = play > 0 ? (review / play) : 0;
        const reviewLikeRatio = like > 0 ? (review / like) : (review > 0 ? 1 : 0);
        const danmakuDensity = durationMinutes > 0 ? (danmaku / durationMinutes) : 0;

        // 方案 3：时长加权归一化（数学模型修正）
        // 5分钟为标准基准时长（durFactor = 1.0）；长视频完播难度大、观众付出时间成本极高，给予加权提升；短视频互动完播轻快无压力，给予系数惩罚（下限0.4，上限2.0）
        const durFactor = durationMinutes > 0 ? Math.min(2.0, Math.max(0.4, Math.sqrt(durationMinutes / 5.0))) : 1.0;
        // 高播放量稀释修正（5万以下 1.0x，50万 1.20x，500万 1.40x，5000万封顶 1.60x）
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
            normFavRatio
        };
    }

    // ==========================================
    // 4. 赛道权重、评分带与评分模型
    // ==========================================

    // 分赛道权重表（同品级横向对比用，0~100% 饱和封顶）
    const HEALTH_SCORE_TRACKS = {
        'q-hardcore': { like: 0.35, fav: 0.55, dm: 0.10, review: 0, noDurPenalty: false },
        'q-viral-short': { like: 0.55, fav: 0.25, dm: 0.20, review: 0, noDurPenalty: true },
        'q-danmaku-carnival': { like: 0.30, fav: 0.15, dm: 0.55, review: 0, noDurPenalty: false },
        'q-heated-debate': { like: 0.30, fav: 0.15, dm: 0, review: 0.55, noDurPenalty: false },
        'q-opinion-storm': { like: 0.30, fav: 0.15, dm: 0.30, review: 0.25, noDurPenalty: false },
        'q-warning': { like: 0.60, fav: 0.40, dm: 0, review: 0, noBonus: true }
    };
    const DEFAULT_HEALTH_TRACK = { like: 0.50, fav: 0.35, dm: 0.15, review: 0, noDurPenalty: false };

    // 格式化输出当前品级赛道的权重配比文案（供筛选栏与封面胶囊 title 复用）
    function formatTrackWeights(qualityClass) {
        const track = HEALTH_SCORE_TRACKS[qualityClass] || DEFAULT_HEALTH_TRACK;
        const parts = [];
        if (track.like > 0) parts.push(`赞${Math.round(track.like * 100)}%`);
        if (track.fav > 0) parts.push(`藏${Math.round(track.fav * 100)}%`);
        if (track.dm > 0) parts.push(`弹幕${Math.round(track.dm * 100)}%`);
        if (track.review > 0) parts.push(`评${Math.round(track.review * 100)}%`);
        const suffix = track.noDurPenalty ? '，无时长惩罚' : '';
        return `${parts.join(' · ')}${suffix}`;
    }

    // 分区轻量微调规则（干货倾向分区 vs 纯娱乐倾向分区，仅作 ±15% 门槛微调与 ±5% 评分偏置，不做一刀切禁入）
    const HARDCORE_BOOST_ZONE_RE = /科普|技术|软件|编程|开发|数码|教程|财经|社科|心理|法律|职场|学习|机械|极客|设计|摄影|人文|历史/;
    const ENTERTAINMENT_ZONE_RE = /宅舞|舞蹈|颜值|服饰|时尚|明星|鬼畜|搞笑|日常|运动|萌宠|动物|美食|演奏|翻唱|MAD|MMD|手书/i;
    const TUTORIAL_INTENT_RE = /教程|教学|攻略|指南|测评|避坑|原理|入门|实操|解析|源码|配置|安装|拆解|复习|考前|笔记|干货/;
    const SERIES_INTENT_RE = /合集|全集|全套|保姆级|完整版|从零|一小时/;

    // 杀戮尖塔式品级稀有度底分与区间锚定表（通过 perfFloor ~ perfCeil 拉伸同品级内部跨度，避免扎堆）
    const SCORE_TIER_BANDS = {
        'q-warning':              { base: 4,  floatMax: 16, min: 0,  max: 20, perfFloor: 0.00, perfCeil: 0.35 },
        'q-low-sample':           { base: 20, floatMax: 24, min: 12, max: 48, perfFloor: 0.05, perfCeil: 0.65 },
        'q-routine':              { base: 22, floatMax: 34, min: 22, max: 58, perfFloor: 0.10, perfCeil: 0.52 },
        'q-danmaku-carnival':     { base: 44, floatMax: 28, min: 44, max: 76, perfFloor: 0.25, perfCeil: 0.82 },
        'q-heated-debate':        { base: 46, floatMax: 28, min: 46, max: 78, perfFloor: 0.25, perfCeil: 0.82 },
        'q-opinion-storm':        { base: 50, floatMax: 28, min: 50, max: 82, perfFloor: 0.30, perfCeil: 0.88 },
        'q-hidden-gem':           { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
        'q-high-reputation':      { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
        'q-hardcore':             { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
        'q-balanced-masterpiece': { base: 62, floatMax: 22, min: 62, max: 90, perfFloor: 0.36, perfCeil: 0.90 },
        'q-viral-short':          { base: 60, floatMax: 22, min: 60, max: 88, perfFloor: 0.32, perfCeil: 0.88 },
        'q-hall-of-fame':         { base: 68, floatMax: 22, min: 68, max: 98, perfFloor: 0.50, perfCeil: 0.96 }
    };

    // 按杀戮尖塔式三层模型（品级底分 + 赛道表现浮动 + 明码词条加减）计算完整评分明细
    function computeScoreBreakdown(metrics, qualityClass, typename = '', evalContext = null) {
        if (!metrics || metrics.play <= 0) {
            return { score: 0, base: 0, floatScore: 0, bonusTotal: 0, rawBonusTotal: 0, capType: '', bonuses: [] };
        }
        let track = HEALTH_SCORE_TRACKS[qualityClass] || DEFAULT_HEALTH_TRACK;
        const band = SCORE_TIER_BANDS[qualityClass] || SCORE_TIER_BANDS['q-routine'];
        const isHardcoreZone = Boolean(typename && HARDCORE_BOOST_ZONE_RE.test(typename));
        const isEntZone = !isHardcoreZone && Boolean(typename && ENTERTAINMENT_ZONE_RE.test(typename));

        // 干货倾向分区在使用默认赛道时，将 10% 弹幕权重让渡给收藏，避免教程/知识视频因弹幕少吃亏
        if (track === DEFAULT_HEALTH_TRACK && isHardcoreZone) {
            track = { like: 0.45, fav: 0.50, dm: 0.05, review: 0, noDurPenalty: false };
        }
        const effectiveDur = (track.noDurPenalty || track.noBonus) ? 1.0 : metrics.durFactor;
        const effectivePlay = track.noBonus ? 1.0 : metrics.playFactor;

        // 贝叶斯/拉普拉斯平滑：为播放量、点赞、收藏添加虚拟先验基数（+2000 / +40 / +20），防止低样本下比率虚高失真
        const smoothPlay = metrics.play + 2000;
        const smoothLikeRatio = ((metrics.like + 40) / smoothPlay) * effectiveDur * effectivePlay;
        const smoothFavRatio = ((metrics.favorites + 20) / smoothPlay) * effectiveDur * effectivePlay;

        // 指数饱和函数 1 - exp(-x / k)：将各维指标平滑映射到 0~100 区间，避免单项极值无限拉爆总分
        const likeScore = 100 * (1 - Math.exp(-smoothLikeRatio / 0.06));
        const favScore = 100 * (1 - Math.exp(-smoothFavRatio / 0.035));
        const dmScore = 100 * (1 - Math.exp(-metrics.danmakuDensity / 18));
        const reviewScore = 100 * (1 - Math.exp(-metrics.reviewRatio / 0.006));

        const perfRatio = Math.min(1, Math.max(0, (
            likeScore * track.like +
            favScore * track.fav +
            dmScore * track.dm +
            reviewScore * track.review
        ) / 100));
        // 按品级有效区间 [perfFloor, perfCeil] 做归一化拉伸，将同品级内部表现分铺满 0~floatMax 全幅跨度
        const floor = band.perfFloor || 0;
        const ceil = band.perfCeil || 1;
        const span = Math.max(0.05, ceil - floor);
        const stretchedPerf = Math.min(1, Math.max(0, (perfRatio - floor) / span));
        const curvedPerf = band.base >= 50 ? Math.pow(stretchedPerf, 1.15) : Math.pow(stretchedPerf, 0.90);
        const floatScore = Math.round(curvedPerf * band.floatMax);

        const bonuses = [];
        if (!track.noBonus && qualityClass !== 'q-low-sample') {
            if (metrics.likeRatio >= 0.10 && metrics.favRatio >= 0.05) {
                bonuses.push({ label: '🔥 三连拉满', delta: 3 });
            }
            if (metrics.likeRatio >= 0.15 && metrics.like >= 1000) {
                bonuses.push({ label: '🌟 极致口碑', delta: 3 });
            }
            if (metrics.favRatio >= 0.08 && metrics.favorites >= 300) {
                bonuses.push({ label: '📌 极高藏播', delta: 3 });
            }
            if (metrics.favLikeRatio >= 1.20 && metrics.favorites >= 500) {
                bonuses.push({ label: '📚 压箱宝典', delta: 4 });
            } else if (metrics.favLikeRatio >= 0.90 && metrics.favorites >= 300) {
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
            } else if (metrics.durationMinutes > 0 && metrics.durationMinutes <= 2 && metrics.likeRatio >= 0.10 && metrics.favRatio >= 0.04) {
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
            if (!isHardcoreZone && metrics.reviewLikeRatio >= 0.20 && metrics.review >= 300) {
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
        const capType = rawTotal > band.max ? 'max' : (rawTotal < band.min ? 'min' : '');

        return { score, base: band.base, floatScore, bonusTotal, rawBonusTotal, capType, bonuses };
    }

    // 按命中品级所在赛道计算 0~100 综合参考分
    function computeHealthScore(metrics, qualityClass, typename = '') {
        return computeScoreBreakdown(metrics, qualityClass, typename).score;
    }

    // ==========================================
    // 5. 视频品质象限判定
    // ==========================================

    // 纯视频品质象限判定函数（返回命中象限对象）
    function getQualityQuadrant(stat, precomputedMetrics = null, evalContext = null) {
        if (!stat) return null;
        // 方案 1：数据尚未就绪（仅卡片 DOM 提取的粗略部分数据，无真实点赞/收藏）时，一开始不评级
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
            normFavRatio
        } = precomputedMetrics || computeQualityMetrics(stat);

        const typename = stat.typename || '';
        const combinedText = `${evalContext?.title || ''} ${evalContext?.tags || ''} ${typename}`;
        const hasTutorialIntent = TUTORIAL_INTENT_RE.test(combinedText);
        const isHardcoreZone = Boolean(typename && HARDCORE_BOOST_ZONE_RE.test(typename));
        const isEntZone = !isHardcoreZone && Boolean(typename && ENTERTAINMENT_ZONE_RE.test(typename));

        // 干货门槛微调系数：干货区/教程意图放宽 15% (0.85x)，纯娱乐区收紧 15% (1.15x)，其余维持 1.0x
        let hardcoreMult = 1.0;
        let minFavLikeForNorm = 0.40;
        if (isHardcoreZone || hasTutorialIntent) {
            hardcoreMult = 0.85;
            minFavLikeForNorm = 0.30;
        } else if (isEntZone) {
            hardcoreMult = 1.15;
            minFavLikeForNorm = 0.55;
        }

        // 弹幕与评论热度特征分析
        // 争议/论战特征校验：真实网络对线与争议事件的核心特征是“观众不愿点赞，集中在评论区写小作文互撕”，评赞比异常高（>= 10%）
        // 若属干货/教程向内容，适度提高阈值至 18% 以减少评论区求资源/问报错的误判
        const debateRatioThreshold = (isHardcoreZone || hasTutorialIntent) ? 0.18 : 0.10;
        const dmDensityMult = isEntZone ? 1.15 : 1.0;
        const isDanmakuHigh = (danmakuDensity >= 15 * dmDensityMult && danmaku >= 300) || (danmaku >= 3000 && danmakuDensity >= 8 * dmDensityMult);
        const isReviewDebated = (reviewLikeRatio >= debateRatioThreshold) && (
            (review >= 300 && reviewRatio >= 0.0035) ||
            (review >= 1500 && reviewRatio >= 0.002)
        );

        // 干货判定：以「藏赞比」与「藏播比」为主轴，配合分区轻量微调，不做硬性黑名单封禁
        const isHardcoreMatch = durationMinutes >= 1.5 && (
            (favLikeRatio >= minFavLikeForNorm && (
                (play >= 5000 && normFavRatio >= 0.04 * hardcoreMult && favorites >= 250) ||
                (favorites >= 2000 && normFavRatio >= 0.025 * hardcoreMult)
            )) ||
            (play >= 3000 && favorites >= 120 && favLikeRatio >= 0.75 && normFavRatio >= 0.025 * hardcoreMult)
        );

        // 【第一层：冷门置信度保护】播放量不足 3000 时，不作随意定性（极少数纯度极高者破格授予冷门宝藏）
        if (play < 3000) {
            if (play >= 1000 && (like >= 150 || favorites >= 80) && (normLikeRatio >= 0.08 || normFavRatio >= 0.045)) {
                return {
                    className: 'q-hidden-gem',
                    tag: '💎 冷门宝藏',
                    desc: '小众高纯度佳品，播放虽少但互动扎实'
                };
            } else {
                return {
                    className: 'q-low-sample',
                    tag: '🌱 样本较少',
                    desc: '数据样本量较少（播放量 < 3000），暂不作定性评级'
                };
            }
        } else if (play >= 3000 && like > 0 && (
            ((durationMinutes <= 15 || durationMinutes === 0) && likeRatio < 0.012 && favRatio < 0.005) ||
            (durationMinutes > 15 && likeRatio < 0.005 && favRatio < 0.002)
        )) {
            // 【风控防线：低质劣作避坑】补齐 3000+ 样本区间低转化预警（长视频 > 15 分钟使用更严苛的底线防误判）
            return {
                className: 'q-warning',
                tag: '⚠️ 谨慎观看',
                desc: '高播放低评价，含金量较低谨慎点击'
            };
        } else if (durationMinutes >= 1.5 && play >= 20000 && normLikeRatio >= 0.07 && normFavRatio >= 0.035 && like >= 1500 && favorites >= 800) {
            // 【T0 顶峰神作】：大样本 + 最低时长门槛 >= 90秒 + 双率时长归一化达标 + 绝对量达标
            return {
                className: 'q-hall-of-fame',
                tag: '🏆 殿堂神作',
                desc: '殿堂级神作，三连爆满无需犹豫'
            };
        } else if (durationMinutes > 0 && durationMinutes < 1.5 && (
            (play >= 20000 && like >= 1500 && (likeRatio >= 0.06 || favRatio >= 0.03)) ||
            (play >= 10000 && like >= 1000 && likeRatio >= 0.08) ||
            (like >= 30000 && (likeRatio >= 0.03 || favRatio >= 0.015))
        )) {
            // 【专设独立分类：⚡ 爆款短片】时长 < 90秒，快节奏高完播互动爆款
            return {
                className: 'q-viral-short',
                tag: '⚡ 爆款短片',
                desc: '高能快节奏短片，互动爆棚完播极高'
            };
        } else if (play < 20000 && like >= 200 && favorites >= 80 && (normLikeRatio >= 0.08 || normFavRatio >= 0.045)) {
            // 【T2 璞玉遗珠】：中小样本下的极高纯度宝藏（时长加权）
            return {
                className: 'q-hidden-gem',
                tag: '💎 冷门宝藏',
                desc: '小众冷门宝藏，播放虽少但纯度极高'
            };
        } else if (isHardcoreMatch) {
            // 【T1 一流干货】：样本充足、时长门槛 >= 90秒且收藏转化/藏赞比达标（含分区与擦边隔离）
            return {
                className: 'q-hardcore',
                tag: '💡 硬核干货',
                desc: '顶级实用干货，建议立即收藏备用'
            };
        } else if ((play >= 5000 && normLikeRatio >= 0.07 && like >= 400) || (like >= 5000 && normLikeRatio >= 0.045)) {
            // 【T1 一流口碑】：样本充足且点赞好评清一色（时长加权）
            return {
                className: 'q-high-reputation',
                tag: '⭐ 高口碑佳作',
                desc: '观众清一色好评，极高品质无踩雷'
            };
        } else if (play >= 10000 && normLikeRatio >= 0.045 && normFavRatio >= 0.022 && like >= 600 && favorites >= 300) {
            // 【T1.5 综合标杆】：点赞、收藏、播放全方位均衡达标，六边形无短板综合水准（时长加权）
            return {
                className: 'q-balanced-masterpiece',
                tag: '🏅 综合标杆',
                desc: '赞藏双优全面扎实，六边形无短板综合标杆'
            };
        } else if (isDanmakuHigh && isReviewDebated) {
            // 【焦点级热议】：弹幕密集与评论热烈齐飞（全网大事件/深度探讨/全平台话题焦点）
            return {
                className: 'q-opinion-storm',
                tag: '💥 话题焦点',
                desc: '弹幕刷屏与评论热议齐飞，全网热议/深度探讨话题焦点'
            };
        } else if (isReviewDebated) {
            // 【评论深度交锋】：评论区长篇小作文对线（多方观点激烈碰撞/争议焦点）
            return {
                className: 'q-heated-debate',
                tag: '💬 激辩热议',
                desc: '评论区高密度交锋对线，观点碰撞引发深度热议'
            };
        } else if (isDanmakuHigh) {
            // 【弹幕即时高能】：弹幕极度密集（满屏互动、乐子欢呼或现场吵架名场面）
            return {
                className: 'q-danmaku-carnival',
                tag: '🔥 弹幕密集',
                desc: '弹幕密集高频，高能互动、乐子或热议焦点'
            };
        } else {
            // 【T3 基准良作】：各项指标均衡扎实
            return {
                className: 'q-routine',
                tag: '🍀 稳健良作',
                desc: '各项数据均衡扎实，品质稳健可靠'
            };
        }
    }

    return {
        VERSION,
        QUALITY_FILTER_OPTIONS,
        QUALITY_CATEGORY_KEYS,
        HEALTH_SCORE_TRACKS,
        DEFAULT_HEALTH_TRACK,
        HARDCORE_BOOST_ZONE_RE,
        ENTERTAINMENT_ZONE_RE,
        TUTORIAL_INTENT_RE,
        SERIES_INTENT_RE,
        SCORE_TIER_BANDS,
        parseDurationMinutes,
        parseStatText,
        extractStatFromCard,
        computeQualityMetrics,
        formatTrackWeights,
        computeScoreBreakdown,
        computeHealthScore,
        getQualityQuadrant
    };
});

// ============================================================================
// 独立运行层（仅直接安装本脚本时启用；被 @require 时自动跳过）
// ----------------------------------------------------------------------------
// 作用：从页面 Pinia / 搜索接口读取互动数据，为已有视频卡片渲染轻量品质胶囊。
// 不包含：品质药丸筛选行、菜单开关、瀑布流；这些仍由主脚本负责。
// ============================================================================
(function bootstrapStandaloneQualityBadges() {
    if (typeof document === 'undefined') return;

    const pageWindow = (typeof unsafeWindow !== 'undefined' && unsafeWindow)
        ? unsafeWindow
        : (typeof window !== 'undefined' ? window : null);

    const api = (pageWindow && pageWindow.BiliQualityScoring)
        || (typeof globalThis !== 'undefined' ? globalThis.BiliQualityScoring : null);

    if (!api) return;

    // 被主脚本 @require 时，GM_info 指向主脚本；直接安装时指向本脚本。
    // 用名称 + 命名空间双重识别，避免用户重命名后误判。
    let scriptName = '';
    let scriptNamespace = '';
    try {
        if (typeof GM_info !== 'undefined' && GM_info && GM_info.script) {
            scriptName = String(GM_info.script.name || '');
            scriptNamespace = String(GM_info.script.namespace || '');
        }
    } catch (e) {}
    const isThisScript = /品质与打分核心/.test(scriptName)
        || scriptNamespace === 'https://github.com/Kirosca/bilibili-search-cleaner';
    if ((scriptName || scriptNamespace) && !isThisScript) return;

    // 手动关闭独立 UI 的逃生开关。
    if (typeof window !== 'undefined' && window.BILI_QUALITY_DISABLE_UI) return;

    const STAT_MAP = new Map();
    const MAX_STAT_MAP_SIZE = 5000;
    const STYLE_ID = 'bqc-standalone-style';

    function setBoundedStat(key, value) {
        if (STAT_MAP.size >= MAX_STAT_MAP_SIZE && !STAT_MAP.has(key)) {
            const oldestKey = STAT_MAP.keys().next().value;
            if (oldestKey !== undefined) STAT_MAP.delete(oldestKey);
        }
        STAT_MAP.set(key, value);
    }
    let disabled = false;
    let observer = null;
    let rafId = null;
    let fetchHooked = false;
    let cssInjected = false;

    function cleanText(value) {
        return String(value || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#x27;|&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim();
    }

    function storeItem(item) {
        if (!item || typeof item !== 'object') return;
        if (!item.bvid && !item.aid && !item.id) return;

        const tagText = [item.tag, item.keywords, item.tags, item.typename]
            .filter(Boolean)
            .join(',');

        const stat = {
            play: Number(item.play) || 0,
            like: Number(item.like) || 0,
            favorites: Number(item.favorites) || 0,
            danmaku: Number(item.danmaku !== undefined ? item.danmaku : item.video_review) || 0,
            duration: item.duration,
            review: Number(item.review) || 0,
            pubdate: Number(item.pubdate) || 0,
            typename: item.typename ? String(item.typename).trim() : '',
            tags: cleanText(tagText)
        };

        if (item.bvid) setBoundedStat(String(item.bvid).toLowerCase(), stat);
        if (item.aid) {
            setBoundedStat(String(item.aid), stat);
            setBoundedStat('av' + item.aid, stat);
        }
        if (item.id) setBoundedStat(String(item.id).toLowerCase(), stat);
    }

    function ingestPayload(data) {
        const result = data && data.data && data.data.result;
        if (!Array.isArray(result)) return;

        const isCategorized = result.some(function (cat) {
            return cat && typeof cat === 'object' && Array.isArray(cat.data);
        });

        if (isCategorized) {
            result.forEach(function (cat) {
                if (cat && Array.isArray(cat.data)) cat.data.forEach(storeItem);
            });
        } else {
            result.forEach(storeItem);
        }
    }

    function scanPinia() {
        if (!pageWindow) return;
        try {
            const pinia = pageWindow.__pinia;
            if (pinia) {
                const allRes = pinia.searchResponse && pinia.searchResponse.searchAllResponse
                    ? pinia.searchResponse.searchAllResponse.result
                    : null;
                if (Array.isArray(allRes)) {
                    allRes.forEach(function (cat) {
                        if (cat && Array.isArray(cat.data)) cat.data.forEach(storeItem);
                    });
                }

                const typeRes = pinia.searchTypeResponse && pinia.searchTypeResponse.searchTypeResponse
                    ? pinia.searchTypeResponse.searchTypeResponse.result
                    : null;
                if (Array.isArray(typeRes)) typeRes.forEach(storeItem);
            }

            const state = pageWindow.__INITIAL_STATE__;
            if (state && state.flow && Array.isArray(state.flow.data)) {
                state.flow.data.forEach(storeItem);
            } else if (state && Array.isArray(state.result)) {
                state.result.forEach(storeItem);
            }
        } catch (e) {}
    }

    function hookFetch() {
        if (fetchHooked || !pageWindow || typeof pageWindow.fetch !== 'function') return;
        fetchHooked = true;

        const originFetch = pageWindow.fetch;
        pageWindow.fetch = async function () {
            const args = arguments;
            const response = await originFetch.apply(this, args);
            try {
                const request = args[0];
                const url = typeof request === 'string'
                    ? request
                    : (request && request.url ? request.url : '');
                if (disabled || !/\/wbi\/search|\/search\/type|\/search\/all/.test(url)) return response;

                response.clone().json().then(function (data) {
                    if (disabled) return;
                    ingestPayload(data);
                    if (document.body) scheduleScan();
                }).catch(function () {});
            } catch (e) {}
            return response;
        };
    }

    function injectCss() {
        if (cssInjected || !document.head && !document.documentElement) return;
        cssInjected = true;
        if (document.getElementById(STYLE_ID)) return;

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            .bqc-badge-col {
                position: absolute !important;
                top: 6px !important;
                left: 6px !important;
                display: flex !important;
                flex-direction: row !important;
                align-items: center !important;
                z-index: 10 !important;
                pointer-events: auto !important;
                max-width: calc(100% - 12px) !important;
            }
            .bqc-badge-pill {
                display: inline-flex !important;
                align-items: center !important;
                gap: 4px !important;
                padding: 2.5px 7px !important;
                border-radius: 10px !important;
                font-size: 11px !important;
                font-weight: 600 !important;
                line-height: 1.2 !important;
                user-select: none !important;
                box-sizing: border-box !important;
                backdrop-filter: blur(8px) !important;
                -webkit-backdrop-filter: blur(8px) !important;
                cursor: pointer !important;
                max-width: 100% !important;
                white-space: nowrap !important;
                box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28) !important;
                color: #ffffff !important;
            }
            .bqc-badge-tag { font-weight: 700 !important; flex-shrink: 0 !important; letter-spacing: 0.2px !important; }
            .bqc-badge-score { font-size: 10.5px !important; font-weight: 600 !important; opacity: 0.9 !important; font-variant-numeric: tabular-nums !important; flex-shrink: 0 !important; }
            .bqc-badge-pill.q-hall-of-fame { background: linear-gradient(135deg, rgba(255,170,0,.95), rgba(255,102,0,.95)) !important; border: 1px solid rgba(255,235,180,.7) !important; }
            .bqc-badge-pill.q-viral-short { background: linear-gradient(135deg, rgba(6,182,212,.95), rgba(16,185,129,.95)) !important; border: 1px solid rgba(165,243,252,.7) !important; }
            .bqc-badge-pill.q-hardcore { background: linear-gradient(135deg, rgba(245,158,11,.92), rgba(217,119,6,.92)) !important; border: 1px solid rgba(255,215,0,.5) !important; }
            .bqc-badge-pill.q-high-reputation { background: linear-gradient(135deg, rgba(0,174,236,.92), rgba(0,120,215,.92)) !important; border: 1px solid rgba(180,230,255,.5) !important; }
            .bqc-badge-pill.q-hidden-gem { background: linear-gradient(135deg, rgba(147,51,234,.92), rgba(99,102,241,.92)) !important; border: 1px solid rgba(220,180,255,.5) !important; }
            .bqc-badge-pill.q-balanced-masterpiece { background: linear-gradient(135deg, rgba(71,85,105,.95), rgba(30,41,59,.98)) !important; border: 1px solid rgba(226,232,240,.75) !important; }
            .bqc-badge-pill.q-opinion-storm { background: linear-gradient(135deg, rgba(236,72,153,.95), rgba(168,85,247,.95)) !important; border: 1px solid rgba(251,207,232,.7) !important; }
            .bqc-badge-pill.q-heated-debate { background: linear-gradient(135deg, rgba(37,99,235,.95), rgba(79,70,229,.95)) !important; border: 1px solid rgba(191,219,254,.7) !important; }
            .bqc-badge-pill.q-danmaku-carnival { background: linear-gradient(135deg, rgba(255,68,102,.92), rgba(255,120,40,.92)) !important; border: 1px solid rgba(255,200,210,.5) !important; }
            .bqc-badge-pill.q-warning { background: linear-gradient(135deg, rgba(220,38,38,.92), rgba(153,27,27,.92)) !important; border: 1px solid rgba(254,202,202,.5) !important; }
            .bqc-badge-pill.q-routine { background: linear-gradient(135deg, rgba(16,110,75,.88), rgba(10,70,50,.92)) !important; border: 1px solid rgba(74,222,128,.35) !important; }
            .bqc-badge-pill.q-low-sample { background: rgba(30,41,59,.82) !important; color: rgba(148,163,184,.95) !important; border: 1px solid rgba(148,163,184,.25) !important; }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    function hasMainScript() {
        const root = document.documentElement;
        if (!root) return false;
        return ['bili-filter-sticky-enabled', 'bili-eval-badge-enabled', 'bili-dimmed-enabled']
            .some(function (name) { return root.classList.contains(name); })
            || Boolean(document.querySelector('.bili-cleaner-badge-col'))
            || Boolean(document.getElementById('bili-waterfall-badge'));
    }

    function disableStandalone() {
        disabled = true;
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        document.querySelectorAll('.bqc-badge-col').forEach(function (el) { el.remove(); });
    }

    function removeBadge(cover) {
        const existing = cover.querySelector(':scope > .bqc-badge-col');
        if (existing) existing.remove();
    }

    function formatNumber(value) {
        const num = Number(value);
        if (!num && num !== 0) return '0';
        if (isNaN(num)) return String(value);
        if (num >= 100000000) return (num / 100000000).toFixed(1) + '亿';
        if (num >= 10000) return (num / 10000).toFixed(1) + '万';
        return String(num);
    }

    function buildTip(quadrant, stat, metrics, scoreDetail) {
        const lines = [
            '【' + quadrant.tag + '】' + quadrant.desc,
            '────────────────────'
        ];
        if (stat.typename) lines.push('📂 分区: ' + stat.typename);
        if (metrics.play > 0) {
            const bonusPart = scoreDetail.bonusTotal !== 0
                ? (scoreDetail.bonusTotal > 0
                    ? ' + 词条' + scoreDetail.bonusTotal
                    : ' - 词条' + Math.abs(scoreDetail.bonusTotal))
                : '';
            lines.push('📊 综合参考分: ' + scoreDetail.score
                + ' (基础' + scoreDetail.base + ' + 表现' + scoreDetail.floatScore + bonusPart + ')');
        }
        if (metrics.like > 0) {
            lines.push('👍 赞播比: ' + (metrics.likeRatio * 100).toFixed(1) + '% (' + formatNumber(metrics.like) + ')');
        }
        if (metrics.favorites > 0) {
            lines.push('⭐ 藏播比: ' + (metrics.favRatio * 100).toFixed(1) + '% (' + formatNumber(metrics.favorites) + ')');
        }
        if (metrics.play > 0) lines.push('▶️ 播放量: ' + formatNumber(metrics.play));
        if (metrics.danmaku > 0) {
            const density = metrics.durationMinutes > 0
                ? ' (' + metrics.danmakuDensity.toFixed(1) + '条/分)'
                : '';
            lines.push('💬 弹幕数: ' + formatNumber(metrics.danmaku) + density);
        }
        if (metrics.review > 0) {
            lines.push('📝 评论数: ' + formatNumber(metrics.review)
                + ' (评播比 ' + (metrics.reviewRatio * 100).toFixed(2) + '%)');
        }
        if (stat.duration) lines.push('⏱️ 视频时长: ' + stat.duration);
        if (metrics.pubdate > 0) {
            const date = new Date(metrics.pubdate * 1000);
            lines.push('📅 发布时间: ' + date.getFullYear() + '-'
                + String(date.getMonth() + 1).padStart(2, '0') + '-'
                + String(date.getDate()).padStart(2, '0'));
        }
        return lines.join('\n');
    }

    function renderBadge(cover, stat, metrics, quadrant, title) {
        let badgeCol = cover.querySelector(':scope > .bqc-badge-col');
        if (!badgeCol) {
            badgeCol = document.createElement('div');
            badgeCol.className = 'bqc-badge-col';
            cover.appendChild(badgeCol);
        }

        const scoreDetail = api.computeScoreBreakdown(
            metrics,
            quadrant.className,
            stat.typename || '',
            { title: title }
        );
        const showScore = quadrant.className !== 'q-low-sample' && metrics.play > 0;
        const scoreText = showScore ? '· ' + scoreDetail.score : '';
        const tip = buildTip(quadrant, stat, metrics, scoreDetail);

        const pill = badgeCol.querySelector('.bqc-badge-pill');
        if (pill && pill.classList.contains(quadrant.className)) {
            if (pill.title !== tip) pill.title = tip;
            let scoreEl = pill.querySelector('.bqc-badge-score');
            if (showScore) {
                if (!scoreEl) {
                    scoreEl = document.createElement('span');
                    scoreEl.className = 'bqc-badge-score';
                    pill.appendChild(scoreEl);
                }
                if (scoreEl.textContent !== scoreText) scoreEl.textContent = scoreText;
            } else if (scoreEl) {
                scoreEl.remove();
            }
            return;
        }

        badgeCol.innerHTML = '<div class="bqc-badge-pill ' + quadrant.className + '">'
            + '<span class="bqc-badge-tag">' + quadrant.tag + '</span>'
            + (showScore ? '<span class="bqc-badge-score">' + scoreText + '</span>' : '')
            + '</div>';
        const newPill = badgeCol.querySelector('.bqc-badge-pill');
        if (newPill) newPill.title = tip;
    }

    function scanCards() {
        if (disabled) return;
        if (hasMainScript()) {
            disableStandalone();
            return;
        }

        const cards = document.querySelectorAll('.bili-video-card');
        cards.forEach(function (card) {
            if (card.closest('.bili-live-card')) return;

            const cover = card.querySelector('.v-img.bili-video-card__cover, .bili-video-card__cover');
            if (!cover) return;

            const link = card.querySelector('a[href*="/video/"]');
            if (!link) return;

            const href = link.getAttribute('href') || link.href || '';
            if (href.indexOf('/cheese/') !== -1) {
                removeBadge(cover);
                return;
            }

            const matched = href.match(/\/video\/([A-Za-z0-9]+)/);
            if (!matched) {
                removeBadge(cover);
                return;
            }

            const stat = STAT_MAP.get(matched[1].toLowerCase());
            if (!stat) {
                removeBadge(cover);
                return;
            }

            const metrics = api.computeQualityMetrics(stat);
            const titleEl = card.querySelector('h3.bili-video-card__info--tit, .bili-video-card__info--tit, h3');
            const title = titleEl
                ? (titleEl.getAttribute('title') || titleEl.textContent || '')
                : '';
            const quadrant = api.getQualityQuadrant(stat, metrics, { title: title, tags: stat.tags });

            if (!quadrant) {
                removeBadge(cover);
                return;
            }
            renderBadge(cover, stat, metrics, quadrant, title);
        });
    }

    function scheduleScan() {
        if (disabled || rafId) return;
        const raf = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame
            : function (fn) { return setTimeout(fn, 16); };
        rafId = raf(function () {
            rafId = null;
            scanCards();
        });
    }

    function init() {
        if (disabled || !document.body) return;
        if (hasMainScript()) {
            disableStandalone();
            return;
        }

        injectCss();
        hookFetch();
        scanPinia();

        observer = new MutationObserver(function (mutations) {
            for (let i = 0; i < mutations.length; i++) {
                const target = mutations[i].target;
                if (target && target.classList && (
                    target.classList.contains('bqc-badge-col') ||
                    target.classList.contains('bqc-badge-pill')
                )) continue;

                const added = mutations[i].addedNodes;
                if (added && added.length > 0) {
                    scheduleScan();
                    return;
                }
            }
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });

        let pollCount = 0;
        const pollTimer = setInterval(function () {
            if (disabled) {
                clearInterval(pollTimer);
                return;
            }
            scanPinia();
            scheduleScan();
            pollCount++;
            if (pollCount >= 20) clearInterval(pollTimer);
        }, 150);

        scheduleScan();

        console.log('[BiliQualityScoring] 独立品质标签已启用');
    }

    // 在 document-start 阶段尽早挂钩 fetch，避免漏截首屏早期搜索请求
    if (!hasMainScript()) {
        hookFetch();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
