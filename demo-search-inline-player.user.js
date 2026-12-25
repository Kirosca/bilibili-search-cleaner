// ==UserScript==
// @name         Bilibili 搜索页直接播放视频
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @description  在 B 站搜索页点击视频卡片直接弹窗播放、中键/Ctrl+点击仍新标签打开原页。
// @author       Kirosca
// @match        *://search.bilibili.com/*
// @match        *://www.bilibili.com/video/*
// @icon         https://www.bilibili.com/favicon.ico
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    /**
     * 【架构与松耦合事件总线协议 (v1.0.0)】
     * 1. 双端隔离：
     *    - 搜索页顶层（search.bilibili.com）：原生 <dialog> Top Layer 弹窗、左键拦截、悬停 280ms 意图预热、顶栏轻信息与三连互动。
     *    - 视频页内层（www.bilibili.com/video/*）：仅在非顶层且带 ?bili_modal_player=1 时激活，拦截无关请求、网页全屏分层撤遮罩、player.reload 热切流。
     * 2. 跨脚本松耦合事件总线（在 unsafeWindow / window 上派发与监听 CustomEvent，可与主脚本零侵入联动）：
     *    - 对外派发：
     *      • bili-inline-player:open     detail: { vid, bvid, aid, p, t, title, cleanUrl }
     *      • bili-inline-player:ready    detail: { vid, bvid, aid, p, title }
     *      • bili-inline-player:progress detail: { vid, bvid, aid, p, currentTime, duration }
     *      • bili-inline-player:action   detail: { vid, bvid, aid, action: 'like'|'coin'|'fav'|'toview', value }
     *      • bili-inline-player:close    detail: { vid, bvid, aid, p, currentTime, duration }
     *    - 接收外部指令：
     *      • bili-inline-player:request-open  detail: { url?, vid?, p?, t?, title?, author?, authorUrl?, cover?, badgeText? }
     *      • bili-inline-player:request-close
     */
    const INLINE_PLAYER_EVENTS = Object.freeze({
        OPEN: 'bili-inline-player:open',
        READY: 'bili-inline-player:ready',
        PROGRESS: 'bili-inline-player:progress',
        ACTION: 'bili-inline-player:action',
        CLOSE: 'bili-inline-player:close',
        REQUEST_OPEN: 'bili-inline-player:request-open',
        REQUEST_CLOSE: 'bili-inline-player:request-close'
    });

    const MODAL_QUERY_KEY = 'bili_modal_player';
    const MODAL_QUERY_VAL = '1';
    const PREWARM_QUERY_KEY = 'bili_modal_prewarm';
    const PREWARM_QUERY_VAL = '1';
    const SHELL_ONLY_QUERY_KEY = 'bili_modal_shell_only';
    const SHELL_ONLY_QUERY_VAL = '1';
    const FULLPAGE_QUERY_KEY = 'bili_modal_fullpage';
    const FULLPAGE_QUERY_VAL = '1';
    const REQ_QUERY_KEY = 'bili_modal_req';
    const SEARCH_ORIGIN = 'https://search.bilibili.com';
    const VIDEO_ORIGIN = 'https://www.bilibili.com';

    const SESSION_ACTIVE_KEY = '__bili_modal_player_active__';

    const host = location.hostname;
    const isTopWindow = window.self === window.top;

    // =========================================================================
    // 模式 1：视频详情页 iframe 纯净播放器模式（仅在弹窗 iframe 内触发，普通打开零侵入）
    // =========================================================================
    if (host === 'www.bilibili.com') {
        if (isTopWindow) return;

        let isModalEmbed = false;
        let initialPrewarm = false;
        let initialShellOnly = false;
        let initialFullPage = false;
        try {
            const params = new URLSearchParams(location.search);
            if (params.get(MODAL_QUERY_KEY) === MODAL_QUERY_VAL) {
                isModalEmbed = true;
                sessionStorage.setItem(SESSION_ACTIVE_KEY, '1');
            } else if (sessionStorage.getItem(SESSION_ACTIVE_KEY) === '1') {
                isModalEmbed = true;
            }
            initialFullPage = params.get(FULLPAGE_QUERY_KEY) === FULLPAGE_QUERY_VAL;
            initialPrewarm = !initialFullPage && params.get(PREWARM_QUERY_KEY) === PREWARM_QUERY_VAL;
            initialShellOnly = initialPrewarm && params.get(SHELL_ONLY_QUERY_KEY) === SHELL_ONLY_QUERY_VAL;
        } catch (e) {}

        if (!isModalEmbed) return;

        initPurePlayerMode(initialPrewarm, initialShellOnly, initialFullPage);
        return;
    }

    // =========================================================================
    // 模式 2：搜索页弹窗拦截 + 卡片快播 + 轻互动 + 进度回写演示（仅限顶层窗口）
    // =========================================================================
    if (host === 'search.bilibili.com' && isTopWindow) {
        initSearchModalMode();
    }

    // -------------------------------------------------------------------------
    // 公共工具
    // -------------------------------------------------------------------------
    const RE_AV_VID = /^av(\d+)$/i;
    const RE_BV_VID = /^BV[0-9A-Za-z]+$/i;
    const RE_VIDEO_PATH = /^\/video\/(BV[0-9A-Za-z]+|av\d+)/i;
    const RE_RESTRICTED_REDIRECT = /\/(bangumi|cheese)\//i;

    function extractVidFromPath(pathname) {
        const m = String(pathname || '').match(RE_VIDEO_PATH);
        return m ? m[1] : '';
    }

    function isAvVidString(v) {
        return RE_AV_VID.test(String(v || ''));
    }

    function buildVidQuery(vid) {
        const s = String(vid || '');
        return RE_AV_VID.test(s) ? `aid=${encodeURIComponent(s.slice(2))}` : `bvid=${encodeURIComponent(s)}`;
    }

    function normalizePages(rawPages) {
        if (!Array.isArray(rawPages)) return [];
        return rawPages.map((pg, idx) => ({
            page: pg.page || idx + 1,
            cid: pg.cid || 0,
            part: pg.part || ''
        }));
    }

    function buildVideoMetaFromApiData(vid, d) {
        const pages = normalizePages(d && d.pages);
        return {
            aid: (d && d.aid) || 0,
            bvid: (d && d.bvid) || (isAvVidString(vid) ? '' : vid),
            cid: (d && d.cid) || (pages[0] && pages[0].cid) || 0,
            title: (d && d.title) || '',
            ownerMid: (d && d.owner && d.owner.mid) || 0,
            ownerName: (d && d.owner && d.owner.name) || '',
            pages,
            redirect_url: (d && d.redirect_url) || ''
        };
    }

    function getCookie(name) {
        try {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
            return m ? decodeURIComponent(m[1]) : '';
        } catch (e) {
            return '';
        }
    }

    // -------------------------------------------------------------------------
    // 视频页 iframe 内部：网络降载 + 预热防污染 + player.reload 切流 + 进度回传
    // -------------------------------------------------------------------------
    function initPurePlayerMode(initialPrewarm, initialShellOnly, initialFullPage) {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        let isPrewarmMode = Boolean(initialPrewarm);
        let isShellOnlyPrewarm = Boolean(initialPrewarm && initialShellOnly);
        let isFullPageMode = Boolean(initialFullPage);
        const initialDocVid = isShellOnlyPrewarm ? '' : extractVidFromPath(location.pathname);
        let initialDocContentBlocked = false;
        let initialFullPageStartSec = isFullPageMode
            ? Math.max(0, Math.floor(Number(new URLSearchParams(location.search).get('t') || '0') || 0))
            : 0;
        let isPausedByModal = false;
        let isWaitingForReveal = !isPrewarmMode;
        let savedMutedBeforePause = null;
        let needRestoreMute = true;
        let activeGateToken = 0;
        let activeLoadedVid = isShellOnlyPrewarm ? '' : extractVidFromPath(location.pathname);
        let activeLoadedP = isShellOnlyPrewarm ? '' : new URLSearchParams(location.search).get('p') || '';
        let activePendingReqId = Number(new URLSearchParams(location.search).get(REQ_QUERY_KEY) || '0') || 0;
        let preloadingKey = '';
        let awaitingPreloadFirstFrame = false;
        let preloadCheckTimer = null;
        let preloadFirstFrameCleanup = null;
        let activeLoadSwapTimer = null;
        let unmuteFallbackTimer = null;
        let cachedPlayerContainer = null;
        let promotedPreloadReqId = 0;
        let promotedPreloadStartSec = 0;
        let promotedPreloadEmbedUrl = '';

        if (isFullPageMode && document.documentElement) {
            document.documentElement.classList.add('bili-modal-fullpage');
        }

        function makeVideoKey(v, pVal) {
            const normV = String(v || '').toLowerCase();
            const normP = String(pVal || '') === '1' ? '' : String(pVal || '');
            return normV ? `${normV}#${normP}` : '';
        }

        function clearActiveLoadSwap() {
            if (activeLoadSwapTimer) {
                clearInterval(activeLoadSwapTimer);
                activeLoadSwapTimer = null;
            }
            if (unmuteFallbackTimer) {
                clearTimeout(unmuteFallbackTimer);
                unmuteFallbackTimer = null;
            }
        }

        function revealAudioNow(expectedToken) {
            if (unmuteFallbackTimer) {
                clearTimeout(unmuteFallbackTimer);
                unmuteFallbackTimer = null;
            }
            if (expectedToken !== undefined && expectedToken !== activeGateToken) return;
            if (isPrewarmMode || isPausedByModal) return;
            isWaitingForReveal = false;
            const video = document.querySelector('#bilibili-player video');
            if (video) {
                if (needRestoreMute) {
                    video.muted = savedMutedBeforePause !== null ? savedMutedBeforePause : false;
                    needRestoreMute = false;
                    savedMutedBeforePause = null;
                }
                if (video.paused) {
                    video.play().catch(() => {});
                }
            }
        }

        function scheduleFallbackUnmute(expectedToken) {
            if (unmuteFallbackTimer) clearTimeout(unmuteFallbackTimer);
            unmuteFallbackTimer = setTimeout(() => {
                unmuteFallbackTimer = null;
                revealAudioNow(expectedToken);
            }, 120);
        }

        function clearActivePreload() {
            if (preloadCheckTimer) {
                clearInterval(preloadCheckTimer);
                preloadCheckTimer = null;
            }
            if (preloadFirstFrameCleanup) {
                try {
                    preloadFirstFrameCleanup();
                } catch (e) {}
                preloadFirstFrameCleanup = null;
            }
            preloadingKey = '';
            awaitingPreloadFirstFrame = false;
            promotedPreloadReqId = 0;
            promotedPreloadStartSec = 0;
            promotedPreloadEmbedUrl = '';
        }

        function isPlayerSwapped(biliPlayer, targetCid, oldVideo, prevVideoSrc) {
            let manifestCid = 0;
            if (biliPlayer && typeof biliPlayer.getManifest === 'function') {
                try {
                    const manifest = biliPlayer.getManifest();
                    manifestCid = manifest && manifest.cid ? Number(manifest.cid) : 0;
                } catch (e) {}
            }
            const cidMatched = Boolean(manifestCid && targetCid && manifestCid === Number(targetCid));
            const v = document.querySelector('#bilibili-player video');
            const curSrc = v ? v.currentSrc || v.src || '' : '';
            return Boolean(cidMatched || (v && ((v !== oldVideo && curSrc) || (curSrc && curSrc !== prevVideoSrc))));
        }

        installNetworkBlocker();
        injectPurePlayerCss();

        function enforceSilentPause(video) {
            if (!video) return;
            try {
                video.muted = true;
                if (!video.paused) video.pause();
            } catch (e) {}
        }

        function onMediaPlayAttempt(e) {
            const target = e.target;
            if (!target || target.tagName !== 'VIDEO') return;
            if (isPrewarmMode || isPausedByModal) {
                // 悬停预载首帧期间：在第一帧解码出来（readyState>=2 && videoWidth>0）之前只静音不 pause，避免掐断 MSE/DASH 首片拉流
                if (isPrewarmMode && awaitingPreloadFirstFrame && (target.readyState < 2 || target.videoWidth === 0)) {
                    try {
                        target.muted = true;
                    } catch (err) {}
                    return;
                }
                enforceSilentPause(target);
                return;
            }
            // 冷启动/切换视频在遮罩尚未撤掉前先保持静音（但不暂停，让首帧正常解码），避免声音比画面先出来
            if (isWaitingForReveal) {
                if (savedMutedBeforePause === null) {
                    savedMutedBeforePause = Boolean(target.muted);
                }
                needRestoreMute = true;
                try {
                    target.muted = true;
                } catch (err) {}
            }
        }
        document.addEventListener('play', onMediaPlayAttempt, true);
        document.addEventListener('playing', onMediaPlayAttempt, true);
        document.addEventListener('loadedmetadata', onMediaPlayAttempt, true);

        // 回传当前视频播放进度给搜索页（供封面底部进度条零延迟刷新 & 「↗ 原页」空降进度）
        let lastProgressReportAt = 0;
        function reportCurrentProgress(force) {
            if (isPrewarmMode || !activeLoadedVid) return;
            const now = Date.now();
            if (!force && now - lastProgressReportAt < 3000) return;
            const video = document.querySelector('#bilibili-player video');
            if (!video) return;
            const duration = Number(video.duration) || 0;
            const currentTime = Number(video.currentTime) || 0;
            if (duration > 0 && currentTime > 0) {
                lastProgressReportAt = now;
                postToParent({
                    type: 'BILI_MODAL_PROGRESS',
                    vid: activeLoadedVid,
                    currentTime: Math.floor(currentTime),
                    duration: Math.floor(duration)
                });
            }
        }
        document.addEventListener(
            'timeupdate',
            (e) => {
                if (isPrewarmMode || isPausedByModal) return;
                if (e.target && e.target.tagName === 'VIDEO') {
                    reportCurrentProgress(false);
                }
            },
            true
        );

        let webScreenWatcher = null;
        let webScreenRaf = 0;
        let webScreenTimeout = null;
        let screenAttrObserver = null;
        let observedScreenContainer = null;

        function bindScreenLockObserver(container) {
            if (!container || observedScreenContainer === container) return;
            if (screenAttrObserver) {
                screenAttrObserver.disconnect();
                screenAttrObserver = null;
            }
            observedScreenContainer = container;
            screenAttrObserver = new MutationObserver(() => {
                if (isFullPageMode || document.fullscreenElement) return;
                const mode = container.getAttribute('data-screen');
                if (mode && mode !== 'web' && mode !== 'full') {
                    requestAnimationFrame(() => {
                        if (!isFullPageMode && !document.fullscreenElement) {
                            ensureWebFullscreen();
                        }
                    });
                }
            });
            screenAttrObserver.observe(container, { attributes: true, attributeFilter: ['data-screen'] });
        }

        document.addEventListener('fullscreenchange', () => {
            if (isFullPageMode) return;
            if (!document.fullscreenElement) {
                requestAnimationFrame(() => {
                    if (isFullPageMode) return;
                    ensureWebFullscreen();
                    setTimeout(() => {
                        if (!isFullPageMode && !document.fullscreenElement) ensureWebFullscreen();
                    }, 80);
                });
            }
        });

        function stopWebScreenWatcher() {
            if (webScreenRaf) {
                cancelAnimationFrame(webScreenRaf);
                webScreenRaf = 0;
            }
            if (webScreenTimeout) {
                clearTimeout(webScreenTimeout);
                webScreenTimeout = null;
            }
            if (webScreenWatcher) {
                webScreenWatcher.disconnect();
                webScreenWatcher = null;
            }
        }

        function isFullPageDomReady() {
            const video = document.querySelector('#bilibili-player video');
            const ctrlEl = document.querySelector(
                '#bilibili-player .bpx-player-control-wrap, #bilibili-player .bpx-player-sending-area'
            );
            return Boolean(video && ctrlEl);
        }

        function ensureWebFullscreen() {
            if (isFullPageMode) return false;
            if (!cachedPlayerContainer || !cachedPlayerContainer.isConnected) {
                cachedPlayerContainer = document.querySelector('#bilibili-player .bpx-player-container');
            }
            const container = cachedPlayerContainer;
            if (!container) return false;
            bindScreenLockObserver(container);
            document.documentElement.classList.add('bili-modal-player-mounted');
            if (container.getAttribute('data-screen') === 'web') {
                return true;
            }
            const webBtn = document.querySelector('#bilibili-player .bpx-player-ctrl-web');
            if (webBtn) {
                webBtn.click();
                return container.getAttribute('data-screen') === 'web';
            }
            return false;
        }

        function startWebScreenBootstrap() {
            if (tryEarlyInitialStateCheck()) return;
            if (isFullPageMode) {
                document.documentElement.classList.add('bili-modal-fullpage');
                if (isFullPageDomReady()) {
                    stopWebScreenWatcher();
                    onBootstrapReady();
                    return;
                }
            } else if (ensureWebFullscreen()) {
                stopWebScreenWatcher();
                onBootstrapReady();
                return;
            }
            if (document.readyState === 'complete' && !isPrewarmMode && !initialMetaDispatched && !initialErrorReported && !document.getElementById('bilibili-player') && activeLoadedVid) {
                initialMetaDispatched = true;
                fetchVideoMeta(activeLoadedVid, activeLoadedP, activePendingReqId).catch((err) => {
                    if (err && err.isModalFatal) {
                        initialErrorReported = true;
                        stopWebScreenWatcher();
                        postModalError(activePendingReqId, err.message, err.redirectUrl);
                    }
                });
            }
            if (webScreenWatcher) return;
            webScreenWatcher = new MutationObserver(() => {
                if (webScreenRaf) return;
                webScreenRaf = requestAnimationFrame(() => {
                    webScreenRaf = 0;
                    if (tryEarlyInitialStateCheck()) return;
                    const ready = isFullPageMode ? isFullPageDomReady() : ensureWebFullscreen();
                    if (ready) {
                        stopWebScreenWatcher();
                        onBootstrapReady();
                    }
                });
            });
            if (document.documentElement) {
                webScreenWatcher.observe(document.documentElement, { childList: true, subtree: true });
                webScreenTimeout = setTimeout(() => {
                    stopWebScreenWatcher();
                }, 15000);
            }
        }

        function extractInitialStateMeta() {
            try {
                const vd = pageWin.__INITIAL_STATE__ && pageWin.__INITIAL_STATE__.videoData;
                if (!vd || (!vd.aid && !vd.bvid)) return null;
                const pages = Array.isArray(vd.pages)
                    ? vd.pages.map((pg, idx) => ({
                          page: pg.page || idx + 1,
                          cid: pg.cid || 0,
                          part: pg.part || ''
                      }))
                    : [];
                return {
                    aid: vd.aid || 0,
                    bvid: vd.bvid || activeLoadedVid,
                    cid: vd.cid || (pages[0] && pages[0].cid) || 0,
                    title: vd.title || '',
                    pages,
                    redirect_url: vd.redirect_url || ''
                };
            } catch (e) {
                return null;
            }
        }

        function postVideoMetaToParent(meta, reqId) {
            if (!meta) return;
            postToParent({
                type: 'BILI_MODAL_META',
                reqId: reqId || 0,
                vid: meta.bvid || activeLoadedVid,
                meta
            });
        }

        function isRedirectRestricted(redirectUrl) {
            return Boolean(redirectUrl && /\/(bangumi|cheese)\//i.test(String(redirectUrl)));
        }

        function postModalError(reqId, message, redirectUrl) {
            postToParent({
                type: 'BILI_MODAL_ERROR',
                reqId: reqId || 0,
                message: message || '视频加载失败或已失效，请前往原页查看',
                redirectUrl: redirectUrl || ''
            });
        }

        let bootstrapNotified = false;
        let initialMetaDispatched = false;
        let initialErrorReported = false;

        function tryEarlyInitialStateCheck() {
            if (initialErrorReported) return true;
            if (initialMetaDispatched) return false;
            const initMeta = extractInitialStateMeta();
            if (!initMeta) return false;
            initialMetaDispatched = true;
            postVideoMetaToParent(initMeta, isPrewarmMode ? 0 : activePendingReqId);
            if (!isPrewarmMode && isRedirectRestricted(initMeta.redirect_url)) {
                initialErrorReported = true;
                stopWebScreenWatcher();
                postModalError(activePendingReqId, '该内容为番剧或课程视频，请前往原页观看', initMeta.redirect_url);
                return true;
            }
            return false;
        }

        function onBootstrapReady() {
            if (bootstrapNotified || initialErrorReported) return;
            bootstrapNotified = true;
            try {
                window.dispatchEvent(new Event('resize'));
            } catch (e) {}

            if (tryEarlyInitialStateCheck()) return;

            if (isPrewarmMode) {
                document.querySelectorAll('video').forEach(enforceSilentPause);
                postToParent({
                    type: 'BILI_MODAL_PREWARM_READY',
                    vid: activeLoadedVid
                });
            } else {
                if (isFullPageMode && initialFullPageStartSec > 0) {
                    const secToSeek = initialFullPageStartSec;
                    initialFullPageStartSec = 0;
                    applyPendingStartTime(secToSeek);
                }
                if (!initialMetaDispatched && activeLoadedVid) {
                    initialMetaDispatched = true;
                    fetchVideoMeta(activeLoadedVid, activeLoadedP, activePendingReqId).catch((err) => {
                        if (err && err.isModalFatal) {
                            initialErrorReported = true;
                            postModalError(activePendingReqId, err.message, err.redirectUrl);
                        }
                    });
                }
                waitForStableFrame(activePendingReqId);
            }
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', startWebScreenBootstrap, { once: true });
        } else {
            startWebScreenBootstrap();
        }
        window.addEventListener('load', startWebScreenBootstrap, { once: true });

        // 分层门控：冷启动在网页全屏+控制栏挂载即撤遮罩；热切流额外等待第一帧解码完成（readyState>=2 && videoWidth>0），彻底消除中间黑屏
        function waitForStableFrame(reqId, requireFirstFrame) {
            const myToken = ++activeGateToken;
            let settled = false;
            const startAt = Date.now();
            const MAX_WAIT_MS = 2800;

            function finish(reason) {
                if (settled || myToken !== activeGateToken) return;
                settled = true;
                cleanup();

                // 仅在冷启动（!requireFirstFrame）时触发一次 resize 对齐网页全屏；热切时弹窗尺寸未变，跳过重型 resize 避免卡顿 300~500ms
                if (!requireFirstFrame) {
                    try {
                        window.dispatchEvent(new Event('resize'));
                    } catch (e) {}
                }

                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        if (myToken !== activeGateToken) return;
                        const video = document.querySelector('#bilibili-player video');
                        if (video && !isPrewarmMode && !isPausedByModal && video.paused) {
                            video.play().catch(() => {});
                        }
                        const rawTitle = (document.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
                        postToParent({
                            type: 'BILI_MODAL_FRAME_READY',
                            reqId,
                            reason,
                            title: rawTitle,
                            vid: activeLoadedVid
                        });
                        // 先由父页瞬间撤掉遮罩并回传 BILI_MODAL_UNMUTE 后再放声（120ms 兜底防卡静音）
                        scheduleFallbackUnmute(myToken);
                    });
                });
            }

            function checkReady() {
                if (settled || myToken !== activeGateToken) return;
                const webOk = isFullPageMode ? true : ensureWebFullscreen();
                const video = document.querySelector('#bilibili-player video');
                const ctrlEl = document.querySelector(
                    '#bilibili-player .bpx-player-control-wrap, #bilibili-player .bpx-player-sending-area'
                );

                if (isFullPageMode && initialFullPageStartSec > 0 && video) {
                    const secToSeek = initialFullPageStartSec;
                    initialFullPageStartSec = 0;
                    applyPendingStartTime(secToSeek);
                }

                if (video && !isPrewarmMode && !isPausedByModal) {
                    if (isWaitingForReveal) {
                        if (savedMutedBeforePause === null) {
                            savedMutedBeforePause = Boolean(video.muted);
                        }
                        needRestoreMute = true;
                        video.muted = true;
                    }
                    // 切流前曾暂停过旧 video，这里保持静音主动触发 play() 以驱动 MSE/DASH 立即拉流解码，避免卡满 2.8s 超时
                    if (video.paused) {
                        video.play().catch(() => {});
                    }
                }

                const frameOk = !requireFirstFrame || Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
                const shellOk = Boolean(video && ctrlEl && frameOk);
                if (webOk && shellOk) {
                    finish('stable');
                    return;
                }
                if (Date.now() - startAt >= MAX_WAIT_MS) {
                    finish('timeout');
                }
            }

            const pollTimer = setInterval(checkReady, 80);
            const onMediaEvent = () => checkReady();
            document.addEventListener('loadeddata', onMediaEvent, true);
            document.addEventListener('playing', onMediaEvent, true);
            document.addEventListener('canplay', onMediaEvent, true);

            function cleanup() {
                clearInterval(pollTimer);
                document.removeEventListener('loadeddata', onMediaEvent, true);
                document.removeEventListener('playing', onMediaEvent, true);
                document.removeEventListener('canplay', onMediaEvent, true);
            }

            checkReady();
        }

        async function fetchVideoMeta(vid, p, reqId) {
            const isAv = /^av(\d+)$/i.test(vid);
            const query = isAv ? `aid=${encodeURIComponent(vid.slice(2))}` : `bvid=${encodeURIComponent(vid)}`;
            const resp = await pageWin.fetch(`https://api.bilibili.com/x/web-interface/view?${query}`, {
                credentials: 'include'
            });
            const json = await resp.json();
            if (!json || json.code !== 0 || !json.data) {
                const err = new Error((json && json.message) || '视频已失效或无法播放');
                err.isModalFatal = true;
                throw err;
            }
            const d = json.data;
            if (isRedirectRestricted(d.redirect_url)) {
                const err = new Error('该内容为番剧或课程视频，请前往原页观看');
                err.isModalFatal = true;
                err.redirectUrl = d.redirect_url;
                throw err;
            }
            const pageNum = Math.max(1, Number(p) || 1);
            const rawPages = Array.isArray(d.pages) ? d.pages : [];
            const pages = rawPages.map((pg, idx) => ({
                page: pg.page || idx + 1,
                cid: pg.cid || 0,
                part: pg.part || ''
            }));
            const pageObj = pages[pageNum - 1] || pages[0];
            const meta = {
                aid: d.aid,
                bvid: d.bvid || vid,
                cid: (pageObj && pageObj.cid) || d.cid,
                p: pageNum,
                title: d.title || '',
                pages,
                redirect_url: d.redirect_url || ''
            };
            postVideoMetaToParent(meta, reqId);
            return meta;
        }

        function appendReqParam(rawUrl, reqId) {
            if (!rawUrl || !reqId) return rawUrl;
            try {
                const u = new URL(rawUrl, VIDEO_ORIGIN);
                u.searchParams.set(REQ_QUERY_KEY, String(reqId));
                return u.toString();
            } catch (e) {
                return rawUrl;
            }
        }

        function fallbackNavigate(url) {
            postToParent({ type: 'BILI_MODAL_NAVIGATING' });
            location.replace(url);
        }

        function applyPendingStartTime(sec) {
            const targetSec = Math.floor(Number(sec) || 0);
            if (targetSec <= 0) return;
            try {
                if (pageWin.player && typeof pageWin.player.seek === 'function') {
                    pageWin.player.seek(targetSec);
                    return;
                }
            } catch (e) {}
            const applyToVideo = () => {
                const v = document.querySelector('#bilibili-player video');
                if (!v) return false;
                if (v.readyState >= 1) {
                    try {
                        if (Math.abs((v.currentTime || 0) - targetSec) > 1.5) {
                            v.currentTime = targetSec;
                        }
                    } catch (e) {}
                    return true;
                }
                v.addEventListener(
                    'loadedmetadata',
                    () => {
                        try {
                            if (Math.abs((v.currentTime || 0) - targetSec) > 1.5) {
                                v.currentTime = targetSec;
                            }
                        } catch (e) {}
                    },
                    { once: true }
                );
                return true;
            };
            if (!applyToVideo()) {
                setTimeout(applyToVideo, 250);
            }
        }

        function handleLoadVideo({ vid, bvid, p, t, embedUrl, reqId, aid, cid, title }) {
            // 切换视频时自动回到纯净播放器模式
            if (isFullPageMode) {
                setFullPageModeLocal(false, true, reqId);
            }
            // 切换前先回传上一个视频的观看进度
            reportCurrentProgress(true);
            const startTimeSec = Math.max(0, Math.floor(Number(t) || 0));

            const wasPrewarm = isPrewarmMode;
            const currentVideoEl = document.querySelector('#bilibili-player video');
            if (!wasPrewarm && savedMutedBeforePause === null && currentVideoEl) {
                savedMutedBeforePause = Boolean(currentVideoEl.muted);
            }
            needRestoreMute = true;

            const targetP = String(p || '');
            const currentNormP = activeLoadedP === '1' ? '' : activeLoadedP;
            const targetNormP = targetP === '1' ? '' : targetP;
            const targetKey = makeVideoKey(vid, targetP);
            const targetEmbedUrl = appendReqParam(embedUrl, reqId);

            // 若后台悬停预载正在为同一视频拉流，直接无缝扶正为前台播放（不重复调用 player.reload 打断已加载进度）
            if (preloadingKey && targetKey && preloadingKey === targetKey && preloadCheckTimer) {
                isPrewarmMode = false;
                isPausedByModal = false;
                isWaitingForReveal = true;
                needRestoreMute = true;
                promotedPreloadReqId = reqId;
                promotedPreloadStartSec = startTimeSec;
                promotedPreloadEmbedUrl = targetEmbedUrl;
                return;
            }

            clearActivePreload();
            clearActiveLoadSwap();

            isShellOnlyPrewarm = false;
            isPrewarmMode = false;
            isPausedByModal = false;
            isWaitingForReveal = true;
            const switchToken = ++activeGateToken;

            // 命中同一视频同一分P（含悬停已预载好首帧的视频）：直接恢复音量并播放，实现 <50ms 瞬开
            if (
                activeLoadedVid &&
                vid &&
                activeLoadedVid.toLowerCase() === vid.toLowerCase() &&
                currentNormP === targetNormP
            ) {
                if (startTimeSec > 0) {
                    applyPendingStartTime(startTimeSec);
                }
                const video = document.querySelector('#bilibili-player video');
                const alreadyHasFrame = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && ensureWebFullscreen());
                if (alreadyHasFrame) {
                    if (video && video.paused) {
                        video.play().catch(() => {});
                    }
                    const rawTitle = (document.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
                    postToParent({
                        type: 'BILI_MODAL_FRAME_READY',
                        reqId,
                        reason: 'instant',
                        title: rawTitle,
                        vid: activeLoadedVid
                    });
                    scheduleFallbackUnmute(switchToken);
                    return;
                }
                if (video && video.paused) {
                    video.play().catch(() => {});
                }
                waitForStableFrame(reqId, true);
                return;
            }

            const oldVideo = document.querySelector('#bilibili-player video');
            const prevVideoSrc = oldVideo ? oldVideo.currentSrc || oldVideo.src || '' : '';
            document.querySelectorAll('video').forEach(enforceSilentPause);

            const biliPlayer = pageWin.player;
            if (biliPlayer && typeof biliPlayer.reload === 'function' && vid) {
                const resolvedBvid = bvid && /^BV/i.test(bvid) ? bvid : /^BV/i.test(vid) ? vid : '';
                const hasInlineCid = Boolean(aid && cid);
                const metaPromise = hasInlineCid
                    ? Promise.resolve({
                          aid,
                          bvid: resolvedBvid,
                          cid,
                          p: Math.max(1, Number(targetP) || 1),
                          title: title || ''
                      })
                    : fetchVideoMeta(vid, targetP, reqId);

                metaPromise
                    .then((meta) => {
                        if (switchToken !== activeGateToken) return;
                        const pathVid = meta.bvid || (meta.aid ? `av${meta.aid}` : vid);
                        try {
                            const nextParams = new URLSearchParams();
                            if (meta.p > 1) nextParams.set('p', String(meta.p));
                            if (startTimeSec > 0) nextParams.set('t', String(startTimeSec));
                            const qs = nextParams.toString();
                            const nextPath = qs ? `/video/${pathVid}/?${qs}` : `/video/${pathVid}/`;
                            history.replaceState(null, '', nextPath);
                            if (meta.title) document.title = `${meta.title}_哔哩哔哩_bilibili`;
                        } catch (e) {}

                        // 切流前先置空，防止中途关闭弹窗导致 activeLoadedVid 与实际播放流失步
                        activeLoadedVid = '';
                        activeLoadedP = '';

                        const reloadOpts = {
                            aid: meta.aid,
                            cid: meta.cid,
                            p: meta.p
                        };
                        if (meta.bvid && /^BV/i.test(meta.bvid)) {
                            reloadOpts.bvid = meta.bvid;
                        }
                        biliPlayer.reload(reloadOpts);

                        const waitStart = Date.now();
                        clearActiveLoadSwap();
                        activeLoadSwapTimer = setInterval(() => {
                            if (switchToken !== activeGateToken) {
                                clearActiveLoadSwap();
                                return;
                            }
                            if (isPlayerSwapped(biliPlayer, meta.cid, oldVideo, prevVideoSrc)) {
                                clearActiveLoadSwap();
                                activeLoadedVid = pathVid;
                                activeLoadedP = meta.p > 1 ? String(meta.p) : '';
                                if (startTimeSec > 0) {
                                    applyPendingStartTime(startTimeSec);
                                }
                                waitForStableFrame(reqId, true);
                            } else if (Date.now() - waitStart >= 2500) {
                                clearActiveLoadSwap();
                                fallbackNavigate(targetEmbedUrl);
                            }
                        }, 30);
                    })
                    .catch((err) => {
                        if (switchToken === activeGateToken) {
                            if (err && err.isModalFatal) {
                                postModalError(reqId, err.message, err.redirectUrl);
                                return;
                            }
                            fallbackNavigate(targetEmbedUrl);
                        }
                    });
                return;
            }

            fallbackNavigate(targetEmbedUrl);
        }

        // 后台悬停静默预载首帧（弹窗关闭且常驻播放器就绪时触发：静音暂停 + 拦截心跳上报不污染历史）
        function handlePreloadVideo({ vid, bvid, p, aid, cid, title }) {
            if (!isPausedByModal && !isPrewarmMode) return;
            if (!vid || !aid || !cid) return;
            if (isFullPageMode) {
                setFullPageModeLocal(false, true, 0);
            }
            const biliPlayer = pageWin.player;
            if (!biliPlayer || typeof biliPlayer.reload !== 'function') return;

            const targetP = String(p || '');
            const targetKey = makeVideoKey(vid, targetP);
            const currentKey = makeVideoKey(activeLoadedVid, activeLoadedP);
            if (!targetKey || targetKey === currentKey || targetKey === preloadingKey) return;

            const currentVideoEl = document.querySelector('#bilibili-player video');
            if (!isPrewarmMode && savedMutedBeforePause === null && currentVideoEl) {
                savedMutedBeforePause = Boolean(currentVideoEl.muted);
            }

            clearActivePreload();
            clearActiveLoadSwap();
            isShellOnlyPrewarm = false;
            isPrewarmMode = true;
            isPausedByModal = true;
            isWaitingForReveal = true;
            needRestoreMute = true;

            const preloadToken = ++activeGateToken;
            const oldVideo = document.querySelector('#bilibili-player video');
            const prevVideoSrc = oldVideo ? oldVideo.currentSrc || oldVideo.src || '' : '';
            document.querySelectorAll('video').forEach(enforceSilentPause);

            const resolvedBvid = bvid && /^BV/i.test(bvid) ? bvid : /^BV/i.test(vid) ? vid : '';
            const pathVid = resolvedBvid || (aid ? `av${aid}` : vid);
            const targetPNum = Math.max(1, Number(targetP) || 1);
            try {
                const nextPath = targetPNum > 1 ? `/video/${pathVid}/?p=${targetPNum}` : `/video/${pathVid}/`;
                history.replaceState(null, '', nextPath);
                if (title) document.title = `${title}_哔哩哔哩_bilibili`;
            } catch (e) {}

            activeLoadedVid = '';
            activeLoadedP = '';
            preloadingKey = targetKey;
            awaitingPreloadFirstFrame = true;

            const reloadOpts = { aid: Number(aid), cid: Number(cid), p: targetPNum };
            if (resolvedBvid) reloadOpts.bvid = resolvedBvid;
            try {
                biliPlayer.reload(reloadOpts);
            } catch (e) {
                clearActivePreload();
                return;
            }

            const waitStart = Date.now();
            preloadCheckTimer = setInterval(() => {
                if (preloadToken !== activeGateToken) {
                    clearActivePreload();
                    return;
                }
                if (isPlayerSwapped(biliPlayer, cid, oldVideo, prevVideoSrc)) {
                    const reqToPromote = promotedPreloadReqId;
                    const startSecToPromote = promotedPreloadStartSec;
                    clearActivePreload();
                    activeLoadedVid = pathVid;
                    activeLoadedP = targetPNum > 1 ? String(targetPNum) : '';
                    if (reqToPromote) {
                        // 预载途中用户点击了该卡片：直接无缝出画播放
                        if (startSecToPromote > 0) {
                            applyPendingStartTime(startSecToPromote);
                        }
                        waitForStableFrame(reqToPromote, true);
                    } else {
                        // 纯后台静默预载：先保持静音并驱动拉流直到真正解码出第一帧，再暂停归零并通知父页零遮罩瞬开
                        const notifyPreloadReady = (el) => {
                            if (preloadToken !== activeGateToken) return;
                            awaitingPreloadFirstFrame = false;
                            preloadFirstFrameCleanup = null;
                            if (el) {
                                enforceSilentPause(el);
                                try {
                                    if (el.currentTime > 0.2) el.currentTime = 0;
                                } catch (err) {}
                            }
                            postToParent({
                                type: 'BILI_MODAL_PRELOAD_READY',
                                vid: pathVid,
                                rawVid: vid,
                                p: targetPNum > 1 ? String(targetPNum) : ''
                            });
                        };
                        const targetV = document.querySelector('#bilibili-player video');
                        if (targetV && targetV.readyState >= 2 && targetV.videoWidth > 0) {
                            notifyPreloadReady(targetV);
                        } else if (targetV) {
                            // 保持静音并允许播放一小瞬以驱动 DASH 首片拉取，一旦首帧上屏立刻暂停
                            awaitingPreloadFirstFrame = true;
                            try {
                                targetV.muted = true;
                                if (targetV.paused) targetV.play().catch(() => {});
                            } catch (err) {}
                            const onFirstFrame = () => {
                                if (preloadFirstFrameCleanup) {
                                    preloadFirstFrameCleanup();
                                    preloadFirstFrameCleanup = null;
                                }
                                if (preloadToken !== activeGateToken) return;
                                if (targetV.videoWidth > 0) {
                                    notifyPreloadReady(targetV);
                                }
                            };
                            preloadFirstFrameCleanup = () => {
                                targetV.removeEventListener('loadeddata', onFirstFrame);
                                targetV.removeEventListener('canplay', onFirstFrame);
                            };
                            targetV.addEventListener('loadeddata', onFirstFrame, { once: true });
                            targetV.addEventListener('canplay', onFirstFrame, { once: true });
                        }
                    }
                } else if (Date.now() - waitStart >= 2500) {
                    const fallbackUrl = promotedPreloadEmbedUrl;
                    clearActivePreload();
                    if (fallbackUrl) {
                        fallbackNavigate(fallbackUrl);
                    }
                }
            }, 60);
        }

        function handlePauseModal() {
            clearActivePreload();
            clearActiveLoadSwap();
            reportCurrentProgress(true);
            if (isFullPageMode) {
                setFullPageModeLocal(false, true, 0);
            }
            if (!isPrewarmMode && savedMutedBeforePause === null) {
                const video = document.querySelector('#bilibili-player video');
                if (video) savedMutedBeforePause = Boolean(video.muted);
            }
            needRestoreMute = true;
            isPausedByModal = true;
            activeGateToken++;
            document.querySelectorAll('video').forEach(enforceSilentPause);
        }

        // 将仍在路上的后台预热直接升级为正式前台加载（避免悬停后立即点击同一卡片时重新赋 src 打断已加载进度）
        function handleActivatePrewarm({ reqId }) {
            activePendingReqId = Number(reqId || 0) || activePendingReqId;
            if (!isPrewarmMode && !isPausedByModal && bootstrapNotified) {
                waitForStableFrame(activePendingReqId);
                return;
            }
            isPrewarmMode = false;
            isPausedByModal = false;
            isWaitingForReveal = true;
            needRestoreMute = true;
            postToParent({ type: 'BILI_MODAL_PREWARM_ACTIVATED', reqId: activePendingReqId });
            if (bootstrapNotified) {
                waitForStableFrame(activePendingReqId);
            }
        }

        function handleResizeModal() {
            try {
                if (pageWin.player && typeof pageWin.player.resize === 'function') {
                    pageWin.player.resize();
                }
            } catch (e) {}
            try {
                window.dispatchEvent(new Event('resize'));
                requestAnimationFrame(() => {
                    try {
                        window.dispatchEvent(new Event('resize'));
                    } catch (err) {}
                });
            } catch (e) {}
        }

        function buildFullPageUrl(vid, bvid, p, tSec, reqId) {
            const pathVid = bvid && /^BV/i.test(bvid) ? bvid : vid;
            const u = new URL(`${VIDEO_ORIGIN}/video/${pathVid}/`);
            const pNum = Math.max(1, Number(p) || 1);
            if (pNum > 1) u.searchParams.set('p', String(pNum));
            const sec = Math.max(0, Math.floor(Number(tSec) || 0));
            if (sec > 0) u.searchParams.set('t', String(sec));
            u.searchParams.set(MODAL_QUERY_KEY, MODAL_QUERY_VAL);
            u.searchParams.set(FULLPAGE_QUERY_KEY, FULLPAGE_QUERY_VAL);
            if (reqId) u.searchParams.set(REQ_QUERY_KEY, String(reqId));
            return u.toString();
        }

        function setFullPageModeLocal(enable, silent, reqId) {
            const nextEnable = Boolean(enable);
            isFullPageMode = nextEnable;
            const root = document.documentElement;
            if (root) {
                root.classList.toggle('bili-modal-fullpage', nextEnable);
            }
            if (nextEnable) {
                const container =
                    cachedPlayerContainer && cachedPlayerContainer.isConnected
                        ? cachedPlayerContainer
                        : document.querySelector('#bilibili-player .bpx-player-container');
                if (container && container.getAttribute('data-screen') === 'web') {
                    const webBtn = document.querySelector('#bilibili-player .bpx-player-ctrl-web');
                    if (webBtn) webBtn.click();
                }
            } else {
                ensureWebFullscreen();
            }
            try {
                window.scrollTo(0, 0);
            } catch (e) {}
            handleResizeModal();
            if (!silent) {
                postToParent({
                    type: 'BILI_MODAL_FULLPAGE_STATE',
                    enabled: nextEnable,
                    mode: 'instant',
                    reqId: reqId || 0
                });
            }
        }

        function handleSetFullPage({ enable, vid, bvid, p, t, reqId }) {
            if (!enable) {
                setFullPageModeLocal(false, false, reqId);
                return;
            }
            const targetVid = vid || activeLoadedVid || initialDocVid;
            const canInstant = Boolean(
                initialDocVid &&
                    targetVid &&
                    initialDocVid.toLowerCase() === String(targetVid).toLowerCase() &&
                    !initialDocContentBlocked
            );
            if (canInstant) {
                setFullPageModeLocal(true, false, reqId);
                return;
            }
            if (!targetVid) {
                setFullPageModeLocal(true, false, reqId);
                return;
            }
            let curSec = Math.max(0, Math.floor(Number(t) || 0));
            if (activeLoadedVid && activeLoadedVid.toLowerCase() === String(targetVid).toLowerCase()) {
                const v = document.querySelector('#bilibili-player video');
                if (v && Number.isFinite(v.currentTime) && v.currentTime > 0) {
                    curSec = Math.floor(v.currentTime);
                }
            }
            document.querySelectorAll('video').forEach(enforceSilentPause);
            postToParent({
                type: 'BILI_MODAL_FULLPAGE_STATE',
                enabled: true,
                mode: 'reloading',
                reqId: reqId || 0
            });
            fallbackNavigate(buildFullPageUrl(targetVid, bvid, p, curSec, reqId));
        }

        window.addEventListener('message', (e) => {
            if (e.origin !== SEARCH_ORIGIN || !e.data || typeof e.data !== 'object') return;
            if (e.data.type === 'BILI_MODAL_LOAD_VIDEO') {
                handleLoadVideo(e.data);
            } else if (e.data.type === 'BILI_MODAL_PRELOAD_VIDEO') {
                handlePreloadVideo(e.data);
            } else if (e.data.type === 'BILI_MODAL_ACTIVATE_PREWARM') {
                handleActivatePrewarm(e.data);
            } else if (e.data.type === 'BILI_MODAL_RESIZE') {
                handleResizeModal();
            } else if (e.data.type === 'BILI_MODAL_UNMUTE') {
                revealAudioNow();
            } else if (e.data.type === 'BILI_MODAL_SET_FULLPAGE') {
                handleSetFullPage(e.data);
            } else if (e.data.type === 'BILI_MODAL_PAUSE') {
                handlePauseModal();
            }
        });

        // 捕获阶段阻止 iframe 内滚轮穿透滚动底层搜索页（完整页模式下放行自然滚动，由 overscroll-behavior: contain 隔离）
        window.addEventListener(
            'wheel',
            (e) => {
                if (isFullPageMode) return;
                if (
                    e.target &&
                    e.target.closest &&
                    e.target.closest('.bui-select-list-wrap, .bpx-player-ctrl-subtitle-menu, .bpx-player-ctrl-quality-menu')
                ) {
                    return;
                }
                e.preventDefault();
            },
            { passive: false, capture: true }
        );

        window.addEventListener(
            'keydown',
            (e) => {
                if (e.key === 'Escape' && !e.isComposing && !document.fullscreenElement) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    postToParent({ type: 'BILI_MODAL_CLOSE' });
                }
            },
            true
        );

        function postToParent(payload) {
            try {
                window.parent.postMessage(payload, SEARCH_ORIGIN);
            } catch (e) {}
        }

        function installNetworkBlocker() {
            const ALWAYS_BLOCK_PATTERNS = [
                /\/x\/web-interface\/search\/default/i,
                /\/x\/player\/online\/total/i,
                /\/x\/elec\//i,
                /\/x\/msgfeed\//i,
                /\/x\/polymer\/web-dynamic\/v1\/feed\/nav/i,
                /\/x\/ad\//i,
                /data\.bilibili\.com/i,
                /cm\.bilibili\.com/i,
                /api\.live\.bilibili\.com/i
            ];
            // 内容接口在冷启动/悬停预热/完整页重载时放行（保证零刷新显示完整页），仅在进页空壳预热期拦截省流
            const CONTENT_BLOCK_PATTERNS = [
                /\/x\/v2\/reply(\/|$|\?)/i,
                /\/x\/web-interface\/archive\/related/i,
                /\/x\/web-interface\/index\/top\/rcmd/i,
                /\/x\/web-interface\/wbi\/index\/top\/feed/i,
                /\/x\/web-interface\/archive\/(has\/like|coins|favoured)/i,
                /\/x\/web-interface\/view\/conclusion\//i,
                /\/x\/web-interface\/card(\?|$)/i,
                /\/x\/relation\/stat/i
            ];
            const PREWARM_ONLY_PATTERNS = [
                /\/x\/click-interface\/web\/heartbeat/i,
                /\/x\/click-interface\/click\/web\/h5/i,
                /\/x\/report\//i
            ];
            // 纯空壳预热阶段额外拦截弹幕列表；不拦截 playurl，避免 bpx-player 因空流进入“加载遇到问题”错误态
            const SHELL_ONLY_PATTERNS = [/\/x\/v2\/dm\//i];

            function shouldBlockUrl(rawUrl) {
                if (!rawUrl) return false;
                const urlStr = typeof rawUrl === 'string' ? rawUrl : rawUrl.url || String(rawUrl);
                for (let i = 0; i < ALWAYS_BLOCK_PATTERNS.length; i++) {
                    if (ALWAYS_BLOCK_PATTERNS[i].test(urlStr)) return true;
                }
                if (isPrewarmMode) {
                    for (let i = 0; i < PREWARM_ONLY_PATTERNS.length; i++) {
                        if (PREWARM_ONLY_PATTERNS[i].test(urlStr)) return true;
                    }
                }
                if (isShellOnlyPrewarm) {
                    for (let i = 0; i < SHELL_ONLY_PATTERNS.length; i++) {
                        if (SHELL_ONLY_PATTERNS[i].test(urlStr)) return true;
                    }
                    for (let i = 0; i < CONTENT_BLOCK_PATTERNS.length; i++) {
                        if (CONTENT_BLOCK_PATTERNS[i].test(urlStr)) {
                            initialDocContentBlocked = true;
                            return true;
                        }
                    }
                }
                return false;
            }

            const ARRAY_DATA_PATTERNS = [/\/x\/web-interface\/archive\/related/i];
            const EMPTY_OBJ_JSON = '{"code":0,"message":"0","data":{}}';
            const EMPTY_ARR_JSON = '{"code":0,"message":"0","data":[]}';

            function getMockPayload(rawUrl) {
                const urlStr = typeof rawUrl === 'string' ? rawUrl : (rawUrl && rawUrl.url) || String(rawUrl || '');
                for (let i = 0; i < ARRAY_DATA_PATTERNS.length; i++) {
                    if (ARRAY_DATA_PATTERNS[i].test(urlStr)) {
                        return { text: EMPTY_ARR_JSON, obj: { code: 0, message: '0', data: [] } };
                    }
                }
                return { text: EMPTY_OBJ_JSON, obj: { code: 0, message: '0', data: {} } };
            }

            try {
                const origFetch = pageWin.fetch;
                if (typeof origFetch === 'function') {
                    pageWin.fetch = function (input) {
                        if (shouldBlockUrl(input)) {
                            const mock = getMockPayload(input);
                            const RespCtor = typeof pageWin.Response === 'function' ? pageWin.Response : Response;
                            return Promise.resolve(
                                new RespCtor(mock.text, {
                                    status: 200,
                                    headers: { 'Content-Type': 'application/json; charset=utf-8' }
                                })
                            );
                        }
                        return origFetch.apply(this, arguments);
                    };
                }
            } catch (e) {}

            try {
                const nav = pageWin.navigator;
                if (nav && typeof nav.sendBeacon === 'function') {
                    const origSendBeacon = nav.sendBeacon.bind(nav);
                    nav.sendBeacon = function (url, data) {
                        if (shouldBlockUrl(url)) return true;
                        return origSendBeacon(url, data);
                    };
                }
            } catch (e) {}

            try {
                const XHR = pageWin.XMLHttpRequest;
                if (XHR && XHR.prototype) {
                    const origOpen = XHR.prototype.open;
                    const origSend = XHR.prototype.send;
                    const origAbort = XHR.prototype.abort;
                    XHR.prototype.open = function (method, url) {
                        this.__biliModalBlocked = shouldBlockUrl(url);
                        this.__biliModalBlockedUrl = typeof url === 'string' ? url : String(url || '');
                        this.__biliModalAborted = false;
                        if (this.__biliModalTimer) {
                            clearTimeout(this.__biliModalTimer);
                            this.__biliModalTimer = null;
                        }
                        return origOpen.apply(this, arguments);
                    };
                    XHR.prototype.abort = function () {
                        if (this.__biliModalBlocked) {
                            this.__biliModalAborted = true;
                            if (this.__biliModalTimer) {
                                clearTimeout(this.__biliModalTimer);
                                this.__biliModalTimer = null;
                            }
                            return;
                        }
                        return origAbort.apply(this, arguments);
                    };
                    XHR.prototype.send = function () {
                        if (this.__biliModalBlocked) {
                            const self = this;
                            const mock = getMockPayload(self.__biliModalBlockedUrl);
                            let resolvedUrl = self.__biliModalBlockedUrl;
                            try {
                                resolvedUrl = new URL(resolvedUrl, location.href).toString();
                            } catch (e) {}
                            self.__biliModalTimer = setTimeout(() => {
                                self.__biliModalTimer = null;
                                if (self.__biliModalAborted) return;
                                try {
                                    Object.defineProperty(self, 'readyState', { configurable: true, value: 4 });
                                    Object.defineProperty(self, 'status', { configurable: true, value: 200 });
                                    Object.defineProperty(self, 'statusText', { configurable: true, value: 'OK' });
                                    Object.defineProperty(self, 'responseURL', { configurable: true, value: resolvedUrl });
                                    Object.defineProperty(self, 'responseText', { configurable: true, value: mock.text });
                                    Object.defineProperty(self, 'response', {
                                        configurable: true,
                                        value: self.responseType === 'json' ? mock.obj : mock.text
                                    });
                                    const EvtCtor = typeof pageWin.Event === 'function' ? pageWin.Event : Event;
                                    self.dispatchEvent(new EvtCtor('readystatechange'));
                                    self.dispatchEvent(new EvtCtor('load'));
                                    self.dispatchEvent(new EvtCtor('loadend'));
                                } catch (err) {}
                            }, 0);
                            return;
                        }
                        return origSend.apply(this, arguments);
                    };
                }
            } catch (e) {}
        }

        function injectPurePlayerCss() {
            const css = `
                /* 双模式共享：隐藏 B 站顶部导航栏（避免双顶栏）、页脚、广告与右侧浮窗 */
                #biliMainHeader,
                .bili-header,
                .fixed-header,
                .fixed-sidenav-storage,
                .palette-button-wrap,
                .pop-live-small-mode,
                .bili-mini-mask,
                .ad-report,
                footer {
                    display: none !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }

                /* 白名单隔离：隐藏第三方浏览器扩展挂载到 html / body 下的悬浮控件（不误伤 Vue 管理的 #app 内部祖先容器，避免 hydration 覆写 class 引发黑屏） */
                html > :not(head):not(body):not(style):not(script):not(link),
                body > :not(#app):not(style):not(script):not(link) {
                    display: none !important;
                    visibility: hidden !important;
                    opacity: 0 !important;
                    pointer-events: none !important;
                    clip-path: inset(100%) !important;
                }

                /* 纯净播放器模式（默认） */
                html:not(.bili-modal-fullpage),
                html:not(.bili-modal-fullpage) body {
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100vw !important;
                    height: 100vh !important;
                    overflow: hidden !important;
                    overscroll-behavior: none !important;
                    background: #000 !important;
                    min-width: 0 !important;
                }

                html:not(.bili-modal-fullpage) .right-container,
                html:not(.bili-modal-fullpage) .left-container-under-player,
                html:not(.bili-modal-fullpage) #commentapp,
                html:not(.bili-modal-fullpage) #comment,
                html:not(.bili-modal-fullpage) .video-info-container,
                html:not(.bili-modal-fullpage) .video-toolbar-container,
                html:not(.bili-modal-fullpage) .video-desc-container,
                html:not(.bili-modal-fullpage) .video-tag-container,
                html:not(.bili-modal-fullpage) .arc_toolbar_report,
                html:not(.bili-modal-fullpage) .video-pod {
                    display: none !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }

                html:not(.bili-modal-fullpage) #app,
                html:not(.bili-modal-fullpage) #mirror-vdcon,
                html:not(.bili-modal-fullpage) .video-container-v1,
                html:not(.bili-modal-fullpage) .left-container,
                html:not(.bili-modal-fullpage) #playerWrap,
                html:not(.bili-modal-fullpage) .player-wrap {
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100vw !important;
                    height: 100vh !important;
                    max-width: none !important;
                    min-width: 0 !important;
                    transform: none !important;
                    overflow: hidden !important;
                    background: #000 !important;
                }

                html:not(.bili-modal-fullpage) #bilibili-player {
                    position: fixed !important;
                    inset: 0 !important;
                    width: 100vw !important;
                    height: 100vh !important;
                    max-width: none !important;
                    max-height: none !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    z-index: 2147483647 !important;
                    background: #000 !important;
                }

                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-container {
                    width: 100% !important;
                    height: 100% !important;
                    display: flex !important;
                    flex-direction: column !important;
                    box-shadow: none !important;
                }

                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-primary-area {
                    flex: 1 1 auto !important;
                    min-height: 0 !important;
                    height: 100% !important;
                    display: flex !important;
                    flex-direction: column !important;
                }

                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-video-area {
                    flex: 1 1 auto !important;
                    min-height: 0 !important;
                    height: auto !important;
                    position: relative !important;
                }

                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-sending-area,
                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-ctrl-wide,
                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-ctrl-web,
                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-ending-related,
                html:not(.bili-modal-fullpage) #bilibili-player .bpx-player-ending-related-item {
                    display: none !important;
                }

                /* 完整详情页模式（保留原页主体，隐藏顶栏/页脚/广告，自然滚动且不穿透父页） */
                html.bili-modal-fullpage,
                html.bili-modal-fullpage body {
                    width: 100% !important;
                    height: auto !important;
                    min-height: 100vh !important;
                    overflow-x: hidden !important;
                    overflow-y: auto !important;
                    overscroll-behavior: contain !important;
                    background: var(--bg1, #fff) !important;
                }

                html.bili-modal-fullpage #mirror-vdcon,
                html.bili-modal-fullpage .video-container-v1 {
                    padding-top: 12px;
                }
            `;

            const style = document.createElement('style');
            style.id = 'bili-modal-pure-player-style';
            style.textContent = css;
            (document.head || document.documentElement).appendChild(style);
        }
    }

    // -------------------------------------------------------------------------
    // 搜索页：直接接管左键点击 + 顶栏轻信息/分P/轻互动 + 可选后台预热
    // -------------------------------------------------------------------------
    function initSearchModalMode() {
        const hostWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const STORE_KEY_EXPANDED = 'bili_demo_modal_expanded';
        const STORE_KEY_WINDOW_SCALE = 'bili_demo_modal_scale';
        const DEFAULT_WINDOW_SCALE = 80;
        const MIN_WINDOW_SCALE = 50;
        const MAX_WINDOW_SCALE = 92;

        // 跨 Tampermonkey 沙箱安全派发标准 CustomEvent（兼容 Chrome / Edge / Firefox Xray）
        function emitBridgeEvent(eventName, payload) {
            try {
                const jsonStr = JSON.stringify(payload || {});
                const safeDetail =
                    hostWin.JSON && typeof hostWin.JSON.parse === 'function'
                        ? hostWin.JSON.parse(jsonStr)
                        : JSON.parse(jsonStr);
                const EvtCtor = typeof hostWin.CustomEvent === 'function' ? hostWin.CustomEvent : CustomEvent;
                hostWin.dispatchEvent(new EvtCtor(eventName, { detail: safeDetail }));
            } catch (e) {
                try {
                    window.dispatchEvent(new CustomEvent(eventName, { detail: payload || {} }));
                } catch (err) {}
            }
        }

        const FULLPAGE_ICON_ENTER =
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="7.2" height="5" rx="1"/><line x1="11.2" y1="3.5" x2="14" y2="3.5"/><line x1="11.2" y1="6.5" x2="14" y2="6.5"/><line x1="2" y1="10.2" x2="14" y2="10.2"/><line x1="2" y1="13" x2="10.5" y2="13"/></svg>';
        const FULLPAGE_ICON_EXIT =
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="3" width="12.4" height="10" rx="1.5"/><polygon points="6.6,5.8 10.6,8 6.6,10.2" fill="currentColor" stroke="none"/></svg>';

        let isExpanded = Boolean(GM_getValue(STORE_KEY_EXPANDED, false));
        let isFullPageMode = false;
        let windowScale = Number(GM_getValue(STORE_KEY_WINDOW_SCALE, DEFAULT_WINDOW_SCALE));
        if (!Number.isFinite(windowScale)) windowScale = DEFAULT_WINDOW_SCALE;
        windowScale = Math.min(MAX_WINDOW_SCALE, Math.max(MIN_WINDOW_SCALE, Math.round(windowScale)));

        let modalBackdrop = null;
        let modalDialog = null;
        let modalTitleEl = null;
        let modalAuthorEl = null;
        let modalPartSelect = null;
        let modalMoreBtn = null;
        let modalActionsPopover = null;
        let modalLikeBtn = null;
        let modalCoinBtn = null;
        let modalCoinPopover = null;
        let modalFavBtn = null;
        let modalFavPopover = null;
        let modalToviewBtn = null;
        let modalFullPageBtn = null;
        let modalOpenOriginBtn = null;
        let modalExpandBtn = null;
        let modalLoadingEl = null;
        let modalLoadingTextEl = null;
        let modalLoadingFallbackBtn = null;
        let modalCoverBgEl = null;
        let modalIframeWrap = null;
        let activeIframe = null;

        let isPrewarmReady = false;
        let prewarmStarted = false;
        let prewarmStartedAt = 0;
        let prewarmIsShellOnly = false;
        let prewarmingTargetKey = '';
        let pendingLoadAfterPrewarm = null;
        let readyFirstFrameKey = '';
        let activatePrewarmTimer = null;
        let hoverPrewarmTimer = null;
        let hoverCandidateCard = null;
        let preconnectInjected = false;
        let prewarmObserver = null;
        let prewarmObserverTimer = null;
        let currentCleanUrl = '';
        let fallbackRedirectUrl = '';
        let savedScrollX = 0;
        let savedScrollY = 0;
        let currentReqId = 0;
        let lastEscPopoverCloseAt = 0;
        let loadingSlowTimer = null;
        let loadingFallbackTimer = null;

        // 轻量视频元数据缓存（上限 100 条，消除重复 /x/web-interface/view 请求）+ 冷启动并行拉取去重池
        const VIDEO_META_CACHE_LIMIT = 100;
        const videoMetaCache = new Map();
        const inflightViewMap = new Map();

        function getCachedVideoMeta(vid) {
            if (!vid) return null;
            const key = String(vid).toLowerCase();
            if (!videoMetaCache.has(key)) return null;
            const val = videoMetaCache.get(key);
            // LRU 刷新
            videoMetaCache.delete(key);
            videoMetaCache.set(key, val);
            return val;
        }

        function setCachedVideoMeta(vid, meta) {
            if (!meta) return;
            const keys = [];
            if (vid) keys.push(String(vid).toLowerCase());
            if (meta.bvid) {
                const bKey = String(meta.bvid).toLowerCase();
                if (!keys.includes(bKey)) keys.push(bKey);
            }
            if (meta.aid) {
                const aKey = `av${meta.aid}`;
                if (!keys.includes(aKey)) keys.push(aKey);
            }
            keys.forEach((key) => {
                if (videoMetaCache.has(key)) videoMetaCache.delete(key);
                videoMetaCache.set(key, meta);
            });
            while (videoMetaCache.size > VIDEO_META_CACHE_LIMIT) {
                const oldestKey = videoMetaCache.keys().next().value;
                if (oldestKey === undefined) break;
                videoMetaCache.delete(oldestKey);
            }
        }

        // 当前弹窗内视频的完整元数据与互动状态
        let currentVideoCtx = {
            vid: '',
            aid: 0,
            bvid: '',
            p: 1,
            pages: [],
            title: '',
            currentTime: 0,
            duration: 0,
            liked: false,
            coins: 0,
            faved: false,
            inToview: false
        };

        function injectSearchStyles() {
            if (document.getElementById('bili-modal-search-style')) return;
            const style = document.createElement('style');
            style.id = 'bili-modal-search-style';
            style.textContent = `
                /* 弹窗打开期间冻结背后搜索页所有 CSS 动画与过渡，避免弄脏底层纹理触发全屏 backdrop-filter 每帧重绘 */
                html.bili-modal-open body > :not(#bili-modal-backdrop):not(#bili-modal-toast),
                html.bili-modal-open body > :not(#bili-modal-backdrop):not(#bili-modal-toast) * {
                    animation-play-state: paused !important;
                    transition: none !important;
                }
                dialog#bili-modal-backdrop {
                    position: fixed;
                    inset: 0;
                    margin: 0;
                    padding: 12px 16px 44px;
                    border: none;
                    max-width: none;
                    max-height: none;
                    width: 100%;
                    height: 100%;
                    background: transparent;
                    box-sizing: border-box;
                    overflow: hidden;
                    z-index: 2147483647;
                }
                dialog#bili-modal-backdrop.is-prewarming:not([open]) {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    visibility: hidden;
                    opacity: 0;
                    pointer-events: none;
                    z-index: -1;
                }
                dialog#bili-modal-backdrop[open] {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    visibility: visible;
                    opacity: 1;
                    pointer-events: auto;
                }
                dialog#bili-modal-backdrop::backdrop {
                    background: rgba(12, 13, 16, 0.72);
                    backdrop-filter: blur(32px) saturate(35%);
                    -webkit-backdrop-filter: blur(32px) saturate(35%);
                }
                dialog#bili-modal-backdrop.is-expanded,
                dialog#bili-modal-backdrop.is-fullpage {
                    padding: 0;
                }
                dialog#bili-modal-backdrop.is-expanded::backdrop,
                dialog#bili-modal-backdrop.is-fullpage::backdrop {
                    backdrop-filter: none;
                    -webkit-backdrop-filter: none;
                }
                #bili-modal-dialog {
                    --bili-modal-h: clamp(340px, calc(var(--bili-modal-scale, 80) * 1vh), 92vh);
                    position: relative;
                    width: min(calc((var(--bili-modal-h) - 40px) * 16 / 9), calc(var(--bili-modal-scale, 80) * 1vw), 92vw);
                    height: var(--bili-modal-h);
                    background: #141518;
                    border-radius: 12px;
                    overflow: visible;
                    display: flex;
                    flex-direction: column;
                    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
                    border: 1px solid rgba(255, 255, 255, 0.12);
                    contain: layout style;
                    transform-origin: center center;
                }
                #bili-modal-dialog.is-resizing {
                    user-select: none;
                    will-change: width, height;
                }
                #bili-modal-dialog.is-resizing #bili-modal-iframe-wrap {
                    pointer-events: none;
                }
                #bili-modal-dialog.is-expanded,
                #bili-modal-dialog.is-fullpage {
                    width: 100%;
                    height: 100%;
                    border-radius: 0;
                    border: none;
                }
                #bili-modal-dialog.is-expanded #bili-modal-header,
                #bili-modal-dialog.is-fullpage #bili-modal-header,
                #bili-modal-dialog.is-expanded #bili-modal-body,
                #bili-modal-dialog.is-fullpage #bili-modal-body {
                    border-radius: 0;
                }
                #bili-modal-dialog.is-fullpage #bili-modal-expand {
                    display: none;
                }
                #bili-modal-dialog.is-fullpage #bili-modal-body {
                    background: #fff;
                }
                #bili-modal-fullpage svg {
                    width: 15px;
                    height: 15px;
                    display: block;
                    pointer-events: none;
                }
                #bili-modal-resize-handle {
                    position: absolute;
                    right: -6px;
                    bottom: -6px;
                    width: 18px;
                    height: 18px;
                    cursor: nwse-resize;
                    z-index: 40;
                    touch-action: none;
                    opacity: 0;
                    transition: opacity 0.15s ease;
                }
                #bili-modal-resize-handle::after {
                    content: '';
                    position: absolute;
                    right: 5px;
                    bottom: 5px;
                    width: 14px;
                    height: 14px;
                    border-right: 2px solid #00aeec;
                    border-bottom: 2px solid #00aeec;
                    border-bottom-right-radius: 12px;
                    box-sizing: border-box;
                }
                #bili-modal-resize-handle:hover,
                #bili-modal-dialog.is-resizing #bili-modal-resize-handle {
                    opacity: 1;
                }
                #bili-modal-dialog.is-expanded #bili-modal-resize-handle,
                #bili-modal-dialog.is-fullpage #bili-modal-resize-handle {
                    display: none;
                }
                #bili-modal-resize-badge {
                    position: absolute;
                    right: 18px;
                    bottom: 18px;
                    z-index: 41;
                    padding: 3px 8px;
                    border-radius: 6px;
                    background: rgba(20, 21, 24, 0.88);
                    border: 1px solid rgba(255, 255, 255, 0.16);
                    color: #e3e5e7;
                    font-size: 12px;
                    font-variant-numeric: tabular-nums;
                    pointer-events: none;
                    opacity: 0;
                    transition: opacity 0.15s ease;
                }
                #bili-modal-dialog.is-resizing #bili-modal-resize-badge {
                    opacity: 1;
                }
                #bili-modal-header {
                    height: 40px;
                    flex: 0 0 40px;
                    background: #18191c;
                    border-radius: 11px 11px 0 0;
                    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 0 10px 0 14px;
                    gap: 10px;
                    user-select: none;
                    position: relative;
                    z-index: 10;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
                }
                .bili-modal-meta {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    min-width: 0;
                    flex: 1;
                }
                #bili-modal-title {
                    color: #f1f2f3;
                    font-size: 14px;
                    font-weight: 600;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                #bili-modal-author {
                    color: #9499a0;
                    font-size: 12px;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    max-width: 140px;
                    flex-shrink: 0;
                    background: rgba(255, 255, 255, 0.07);
                    padding: 2px 8px;
                    border-radius: 999px;
                    text-decoration: none;
                }
                #bili-modal-author:not([href]) {
                    pointer-events: none;
                }
                #bili-modal-author:empty {
                    display: none;
                }
                #bili-modal-part-select {
                    display: none;
                    max-width: 170px;
                    height: 28px;
                    padding: 0 8px;
                    border-radius: 6px;
                    border: 1px solid rgba(255, 255, 255, 0.16);
                    background: #23252a;
                    color: #e3e5e7;
                    font-size: 12px;
                    cursor: pointer;
                    outline: none;
                    flex-shrink: 0;
                }
                #bili-modal-part-select.is-visible {
                    display: inline-block;
                }
                .bili-modal-actions {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    flex-shrink: 0;
                    position: relative;
                }
                .bili-modal-divider {
                    width: 1px;
                    height: 16px;
                    background: rgba(255, 255, 255, 0.12);
                    margin: 0 2px;
                }
                .bili-modal-btn {
                    appearance: none;
                    border: 1px solid rgba(255, 255, 255, 0.14);
                    background: rgba(255, 255, 255, 0.06);
                    color: #e3e5e7;
                    font-size: 12px;
                    height: 28px;
                    padding: 0 9px;
                    border-radius: 6px;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    white-space: nowrap;
                    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
                }
                .bili-modal-btn:hover {
                    background: rgba(255, 255, 255, 0.14);
                    border-color: rgba(255, 255, 255, 0.26);
                    color: #fff;
                }
                .bili-modal-btn.is-active {
                    background: rgba(0, 174, 236, 0.2);
                    border-color: #00aeec;
                    color: #5cd3ff;
                }
                .bili-modal-btn.is-active-pink {
                    background: rgba(251, 114, 153, 0.2);
                    border-color: #fb7299;
                    color: #ff9ab5;
                }
                .bili-modal-btn-icon {
                    width: 28px;
                    padding: 0;
                    justify-content: center;
                    font-size: 13px;
                    position: relative;
                }
                .bili-modal-btn-primary:hover {
                    background: #00aeec;
                    border-color: #00aeec;
                    color: #fff;
                }
                .bili-modal-btn-close:hover {
                    background: #fb7299;
                    border-color: #fb7299;
                    color: #fff;
                }
                @media (max-width: 960px) {
                    #bili-modal-author {
                        max-width: 96px;
                    }
                }
                /* 折叠互动菜单浮层（收纳点赞/投币/收藏/稍后再看及其子面板） */
                #bili-modal-actions-popover {
                    position: absolute;
                    top: 34px;
                    right: 0;
                    width: 344px;
                    background: #202227;
                    border: 1px solid rgba(255, 255, 255, 0.16);
                    border-radius: 10px;
                    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65);
                    padding: 8px;
                    display: none;
                    flex-direction: column;
                    gap: 8px;
                    z-index: 30;
                }
                #bili-modal-actions-popover.is-open {
                    display: flex;
                }
                .bili-actions-grid {
                    display: grid;
                    grid-template-columns: repeat(4, 1fr);
                    gap: 6px;
                }
                .bili-actions-grid .bili-modal-btn {
                    height: 30px;
                    padding: 0 6px;
                    justify-content: center;
                    font-size: 12px;
                }
                #bili-modal-fav-popover,
                #bili-modal-coin-popover {
                    border-top: 1px solid rgba(255, 255, 255, 0.1);
                    padding-top: 8px;
                    display: none;
                    flex-direction: column;
                    gap: 4px;
                }
                #bili-modal-fav-popover {
                    max-height: 220px;
                    overflow-y: auto;
                }
                #bili-modal-coin-popover {
                    gap: 8px;
                }
                #bili-modal-fav-popover.is-open,
                #bili-modal-coin-popover.is-open {
                    display: flex;
                }
                .bili-coin-choices {
                    display: flex;
                    gap: 8px;
                }
                .bili-coin-choice-btn {
                    flex: 1;
                    height: 32px;
                    border-radius: 7px;
                    border: 1px solid rgba(255, 255, 255, 0.16);
                    background: rgba(255, 255, 255, 0.06);
                    color: #f1f2f3;
                    font-size: 12px;
                    font-weight: 600;
                    cursor: pointer;
                    transition: background 0.15s ease, border-color 0.15s ease;
                }
                .bili-coin-choice-btn:hover:not(:disabled) {
                    background: rgba(0, 174, 236, 0.24);
                    border-color: #00aeec;
                    color: #fff;
                }
                .bili-coin-choice-btn:disabled {
                    opacity: 0.42;
                    cursor: not-allowed;
                }
                .bili-coin-like-row {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    font-size: 12px;
                    color: #c9ccd0;
                    cursor: pointer;
                    user-select: none;
                }
                .bili-fav-pop-title {
                    font-size: 12px;
                    color: #9499a0;
                    padding: 2px 6px 6px;
                    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                    margin-bottom: 2px;
                }
                .bili-fav-item {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 6px 8px;
                    border-radius: 6px;
                    color: #e3e5e7;
                    font-size: 12px;
                    cursor: pointer;
                    transition: background 0.12s ease;
                }
                .bili-fav-item:hover {
                    background: rgba(255, 255, 255, 0.08);
                }
                .bili-fav-item-left {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    min-width: 0;
                    flex: 1;
                }
                .bili-fav-item-name {
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .bili-fav-item-count {
                    color: #9499a0;
                    font-size: 11px;
                    flex-shrink: 0;
                }
                #bili-modal-body {
                    position: relative;
                    flex: 1;
                    background: #000;
                    border-radius: 0 0 11px 11px;
                    overflow: hidden;
                }
                #bili-modal-iframe-wrap {
                    width: 100%;
                    height: 100%;
                }
                #bili-modal-iframe-wrap iframe {
                    width: 100%;
                    height: 100%;
                    border: none;
                    display: block;
                    background: #000;
                }
                #bili-modal-loading {
                    position: absolute;
                    inset: 0;
                    z-index: 3;
                    background: #0b0c0e;
                    color: #e6e8eb;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 12px;
                    font-size: 13px;
                    overflow: hidden;
                    opacity: 1;
                    visibility: visible;
                }
                #bili-modal-loading.is-hidden {
                    opacity: 0;
                    visibility: hidden;
                    pointer-events: none;
                }
                #bili-modal-cover-bg {
                    position: absolute;
                    inset: -24px;
                    background-size: cover;
                    background-position: center;
                    filter: blur(14px) brightness(0.42);
                    transform: scale(1.06);
                    z-index: 0;
                }
                .bili-modal-loading-fg {
                    position: relative;
                    z-index: 1;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 12px;
                    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.7);
                }
                .bili-modal-spinner {
                    width: 32px;
                    height: 32px;
                    border: 3px solid rgba(255, 255, 255, 0.22);
                    border-top-color: #00aeec;
                    border-radius: 50%;
                    animation: biliModalSpin 0.75s linear infinite;
                }
                #bili-modal-loading.is-error .bili-modal-spinner {
                    display: none;
                }
                #bili-modal-loading-fallback-btn {
                    display: none;
                    margin-top: 4px;
                    padding: 6px 16px;
                    height: auto;
                    font-size: 13px;
                    background: #00aeec;
                    border-color: #00aeec;
                    color: #fff;
                }
                #bili-modal-loading.is-slow #bili-modal-loading-fallback-btn,
                #bili-modal-loading.is-error #bili-modal-loading-fallback-btn {
                    display: inline-flex;
                }
                @keyframes biliModalSpin {
                    to { transform: rotate(360deg); }
                }
                #bili-modal-toast {
                    position: fixed;
                    left: 50%;
                    bottom: 32px;
                    transform: translateX(-50%) translateY(10px);
                    z-index: 2147483647;
                    background: rgba(24, 25, 28, 0.94);
                    color: #fff;
                    padding: 9px 16px;
                    border-radius: 8px;
                    font-size: 13px;
                    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
                    border: 1px solid rgba(255, 255, 255, 0.14);
                    opacity: 0;
                    pointer-events: none;
                    transition: opacity 0.2s ease, transform 0.2s ease;
                }
                #bili-modal-toast.is-show {
                    opacity: 1;
                    transform: translateX(-50%) translateY(0);
                }
            `;
            (document.head || document.documentElement).appendChild(style);
        }

        function ensureModalDom() {
            if (modalBackdrop) return;
            injectSearchStyles();

            modalBackdrop = document.createElement('dialog');
            modalBackdrop.id = 'bili-modal-backdrop';
            modalBackdrop.classList.add('is-prewarming');
            modalBackdrop.innerHTML = `
                <div id="bili-modal-dialog">
                    <div id="bili-modal-header">
                        <div class="bili-modal-meta">
                            <span id="bili-modal-title">正在加载视频...</span>
                            <a id="bili-modal-author" target="_blank" rel="noopener noreferrer"></a>
                            <select id="bili-modal-part-select" title="快捷切换分P"></select>
                        </div>
                        <div class="bili-modal-actions">
                            <button type="button" class="bili-modal-btn bili-modal-btn-icon" id="bili-modal-more-btn" title="互动（点赞 / 投币 / 收藏 / 稍后再看）">⋯</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-icon" id="bili-modal-fullpage" title="显示全部内容（评论 / 简介 / 推荐）" aria-label="显示全部内容" aria-pressed="false">${FULLPAGE_ICON_ENTER}</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-icon" id="bili-modal-expand" title="切换铺满 / 自定义尺寸">⛶</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-icon bili-modal-btn-primary" id="bili-modal-open-origin" title="在新标签页打开完整详情页（含评论与简介）">↗</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-icon bili-modal-btn-close" id="bili-modal-close" title="关闭弹窗 (Esc)">✕</button>
                            <div id="bili-modal-actions-popover">
                                <div class="bili-actions-grid">
                                    <button type="button" class="bili-modal-btn" id="bili-modal-like" title="点赞 / 取消点赞">👍 点赞</button>
                                    <button type="button" class="bili-modal-btn" id="bili-modal-coin" title="给视频投币">💰 投币</button>
                                    <button type="button" class="bili-modal-btn" id="bili-modal-fav" title="选择收藏夹收藏">⭐ 收藏</button>
                                    <button type="button" class="bili-modal-btn" id="bili-modal-toview" title="加入 / 移除稍后再看">🕒 稍后再看</button>
                                </div>
                                <div id="bili-modal-coin-popover"></div>
                                <div id="bili-modal-fav-popover"></div>
                            </div>
                        </div>
                    </div>
                    <div id="bili-modal-body">
                        <div id="bili-modal-loading">
                            <div id="bili-modal-cover-bg"></div>
                            <div class="bili-modal-loading-fg">
                                <div class="bili-modal-spinner"></div>
                                <span id="bili-modal-loading-text">正在加载 B 站原版播放器...</span>
                                <button type="button" class="bili-modal-btn" id="bili-modal-loading-fallback-btn">↗ 原页打开</button>
                            </div>
                        </div>
                        <div id="bili-modal-iframe-wrap"></div>
                    </div>
                    <div id="bili-modal-resize-handle" title="拖动调节窗口大小（双击复位默认 ${DEFAULT_WINDOW_SCALE}%）"></div>
                    <div id="bili-modal-resize-badge">${windowScale}%</div>
                </div>
            `;
            document.body.appendChild(modalBackdrop);

            modalDialog = modalBackdrop.querySelector('#bili-modal-dialog');
            modalTitleEl = modalBackdrop.querySelector('#bili-modal-title');
            modalAuthorEl = modalBackdrop.querySelector('#bili-modal-author');
            modalPartSelect = modalBackdrop.querySelector('#bili-modal-part-select');
            modalMoreBtn = modalBackdrop.querySelector('#bili-modal-more-btn');
            modalActionsPopover = modalBackdrop.querySelector('#bili-modal-actions-popover');
            modalLikeBtn = modalBackdrop.querySelector('#bili-modal-like');
            modalCoinBtn = modalBackdrop.querySelector('#bili-modal-coin');
            modalCoinPopover = modalBackdrop.querySelector('#bili-modal-coin-popover');
            modalFavBtn = modalBackdrop.querySelector('#bili-modal-fav');
            modalFavPopover = modalBackdrop.querySelector('#bili-modal-fav-popover');
            modalToviewBtn = modalBackdrop.querySelector('#bili-modal-toview');
            modalFullPageBtn = modalBackdrop.querySelector('#bili-modal-fullpage');
            modalOpenOriginBtn = modalBackdrop.querySelector('#bili-modal-open-origin');
            modalExpandBtn = modalBackdrop.querySelector('#bili-modal-expand');
            modalLoadingEl = modalBackdrop.querySelector('#bili-modal-loading');
            modalLoadingTextEl = modalBackdrop.querySelector('#bili-modal-loading-text');
            modalLoadingFallbackBtn = modalBackdrop.querySelector('#bili-modal-loading-fallback-btn');
            modalCoverBgEl = modalBackdrop.querySelector('#bili-modal-cover-bg');
            modalIframeWrap = modalBackdrop.querySelector('#bili-modal-iframe-wrap');

            const modalResizeHandle = modalBackdrop.querySelector('#bili-modal-resize-handle');
            const modalResizeBadge = modalBackdrop.querySelector('#bili-modal-resize-badge');
            let resizeNotifyFallbackTimer = null;
            let flipAnimRaf = 0;
            let flipAnimEndTimer = null;

            function notifyIframeResize() {
                if (activeIframe && activeIframe.contentWindow) {
                    try {
                        activeIframe.contentWindow.postMessage({ type: 'BILI_MODAL_RESIZE' }, VIDEO_ORIGIN);
                    } catch (err) {}
                }
            }

            function clearFlipAnimation() {
                if (flipAnimRaf) {
                    cancelAnimationFrame(flipAnimRaf);
                    flipAnimRaf = 0;
                }
                if (flipAnimEndTimer) {
                    clearTimeout(flipAnimEndTimer);
                    flipAnimEndTimer = null;
                }
                modalDialog.style.transition = '';
                modalDialog.style.transform = '';
                modalDialog.style.willChange = '';
            }

            function updateFullPageButtonUI() {
                if (!modalFullPageBtn) return;
                modalFullPageBtn.classList.toggle('is-active', isFullPageMode);
                modalFullPageBtn.setAttribute('aria-pressed', isFullPageMode ? 'true' : 'false');
                modalFullPageBtn.setAttribute('aria-label', isFullPageMode ? '返回纯净播放器' : '显示全部内容');
                modalFullPageBtn.title = isFullPageMode ? '返回纯净播放器' : '显示全部内容（评论 / 简介 / 推荐）';
                modalFullPageBtn.innerHTML = isFullPageMode ? FULLPAGE_ICON_EXIT : FULLPAGE_ICON_ENTER;
            }

            function applyModalSizeState(animateFlip) {
                const shouldFlip = Boolean(animateFlip && modalBackdrop.open && !modalBackdrop.classList.contains('is-prewarming'));
                const beforeRect = shouldFlip ? modalDialog.getBoundingClientRect() : null;
                if (shouldFlip) clearFlipAnimation();

                modalDialog.style.setProperty('--bili-modal-scale', String(windowScale));
                modalBackdrop.classList.toggle('is-expanded', isExpanded);
                modalDialog.classList.toggle('is-expanded', isExpanded);
                modalBackdrop.classList.toggle('is-fullpage', isFullPageMode);
                modalDialog.classList.toggle('is-fullpage', isFullPageMode);
                modalExpandBtn.textContent = isExpanded ? '🗗' : '⛶';
                modalExpandBtn.title = isExpanded ? `还原窗口 (${Math.round(windowScale)}%)` : '铺满窗口';
                if (modalResizeBadge) modalResizeBadge.textContent = `${Math.round(windowScale)}%`;
                updateFullPageButtonUI();

                if (shouldFlip && beforeRect && beforeRect.width > 0 && beforeRect.height > 0) {
                    const afterRect = modalDialog.getBoundingClientRect();
                    if (afterRect.width > 0 && afterRect.height > 0) {
                        const sx = beforeRect.width / afterRect.width;
                        const sy = beforeRect.height / afterRect.height;
                        if (Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005) {
                            modalDialog.style.willChange = 'transform';
                            modalDialog.style.transition = 'none';
                            modalDialog.style.transform = `scale(${sx}, ${sy})`;
                            // 强制提交首帧倒置变换，下一帧纯 GPU 合成过渡到目标尺寸（iframe 零重复回流）
                            void modalDialog.offsetWidth;
                            flipAnimRaf = requestAnimationFrame(() => {
                                flipAnimRaf = 0;
                                modalDialog.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)';
                                modalDialog.style.transform = 'scale(1, 1)';
                                flipAnimEndTimer = setTimeout(() => {
                                    clearFlipAnimation();
                                    notifyIframeResize();
                                }, 230);
                            });
                            return;
                        }
                    }
                    clearTimeout(resizeNotifyFallbackTimer);
                    resizeNotifyFallbackTimer = setTimeout(notifyIframeResize, 60);
                }
            }

            // 挂到外层供 openModal / closeModal / 消息监听复用
            modalBackdrop.__applySizeState = applyModalSizeState;

            // 恢复记忆的窗口尺寸与铺满状态
            applyModalSizeState(false);

            modalBackdrop.addEventListener('click', (e) => {
                if (e.target === modalBackdrop) {
                    closeModal();
                    return;
                }
                if (
                    modalActionsPopover.classList.contains('is-open') &&
                    !modalActionsPopover.contains(e.target) &&
                    !modalMoreBtn.contains(e.target)
                ) {
                    closeAnyOpenActionPopover();
                }
            });
            modalBackdrop.addEventListener('cancel', (e) => {
                e.preventDefault();
                if (closeAnyOpenActionPopover()) {
                    lastEscPopoverCloseAt = Date.now();
                    return;
                }
                if (Date.now() - lastEscPopoverCloseAt < 120) return;
                closeModal();
            });
            // 阻止弹窗遮罩层滚轮/触控穿透到底层搜索页（无需修改 html/body overflow，彻底避免滚动条回顶与页面横跳）
            modalBackdrop.addEventListener(
                'wheel',
                (e) => {
                    if (modalActionsPopover && modalActionsPopover.contains(e.target)) return;
                    e.preventDefault();
                },
                { passive: false }
            );
            modalBackdrop.addEventListener(
                'touchmove',
                (e) => {
                    if (modalActionsPopover && modalActionsPopover.contains(e.target)) return;
                    e.preventDefault();
                },
                { passive: false }
            );

            modalBackdrop.querySelector('#bili-modal-close').addEventListener('click', closeModal);

            modalMoreBtn.addEventListener('click', () => {
                const nextOpen = !modalActionsPopover.classList.contains('is-open');
                if (nextOpen) {
                    modalActionsPopover.classList.add('is-open');
                    modalMoreBtn.classList.add('is-active');
                } else {
                    closeAnyOpenActionPopover();
                }
            });

            modalFullPageBtn.addEventListener('click', () => {
                const loadingBusy =
                    modalLoadingEl &&
                    (!modalLoadingEl.classList.contains('is-hidden') || modalLoadingEl.classList.contains('is-error'));
                if (!activeIframe || !activeIframe.contentWindow || !isPrewarmReady || loadingBusy) {
                    showToast('视频加载中，请稍候再试');
                    return;
                }
                closeAnyOpenActionPopover();
                const nextEnable = !isFullPageMode;
                const reqId = ++currentReqId;
                try {
                    activeIframe.contentWindow.postMessage(
                        {
                            type: 'BILI_MODAL_SET_FULLPAGE',
                            enable: nextEnable,
                            vid: currentVideoCtx.vid,
                            bvid: currentVideoCtx.bvid,
                            p: currentVideoCtx.p > 1 ? String(currentVideoCtx.p) : '',
                            t: currentVideoCtx.currentTime || 0,
                            reqId
                        },
                        VIDEO_ORIGIN
                    );
                } catch (e) {
                    showToast('切换失败，请稍后重试');
                }
            });

            modalExpandBtn.addEventListener('click', () => {
                isExpanded = !isExpanded;
                GM_setValue(STORE_KEY_EXPANDED, isExpanded);
                applyModalSizeState(true);
            });

            if (modalResizeHandle) {
                let activePointerId = null;
                let cornerOffsetX = 0;
                let cornerOffsetY = 0;
                let dragRaf = 0;
                let pendingClientX = 0;
                let pendingClientY = 0;

                const flushCornerResize = () => {
                    dragRaf = 0;
                    if (activePointerId === null) return;
                    const vw = window.innerWidth || 1;
                    const vh = window.innerHeight || 1;
                    const targetRight = pendingClientX + cornerOffsetX;
                    const targetBottom = pendingClientY + cornerOffsetY;
                    const desiredW = Math.max(480, (targetRight - vw / 2) * 2);
                    const desiredH = Math.max(340, (targetBottom - vh / 2) * 2);
                    const scaleFromH = (desiredH / vh) * 100;
                    const scaleFromW = (((desiredW * 9) / 16 + 40) / vh) * 100;
                    const rawScale = (scaleFromH + scaleFromW) / 2;
                    windowScale = Math.min(MAX_WINDOW_SCALE, Math.max(MIN_WINDOW_SCALE, Number(rawScale.toFixed(2))));
                    applyModalSizeState(false);
                };

                const onResizePointerMove = (e) => {
                    if (activePointerId === null || e.pointerId !== activePointerId) return;
                    pendingClientX = e.clientX;
                    pendingClientY = e.clientY;
                    if (!dragRaf) {
                        dragRaf = requestAnimationFrame(flushCornerResize);
                    }
                };

                const finishCornerResize = (e) => {
                    if (activePointerId === null) return;
                    if (e && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
                    if (dragRaf) {
                        cancelAnimationFrame(dragRaf);
                        dragRaf = 0;
                    }
                    try {
                        if (modalResizeHandle.hasPointerCapture(activePointerId)) {
                            modalResizeHandle.releasePointerCapture(activePointerId);
                        }
                    } catch (err) {}
                    activePointerId = null;
                    window.removeEventListener('pointermove', onResizePointerMove);
                    window.removeEventListener('pointerup', finishCornerResize);
                    window.removeEventListener('pointercancel', finishCornerResize);
                    modalDialog.classList.remove('is-resizing');
                    windowScale = Math.round(windowScale);
                    GM_setValue(STORE_KEY_WINDOW_SCALE, windowScale);
                    applyModalSizeState(false);
                    clearTimeout(resizeNotifyFallbackTimer);
                    notifyIframeResize();
                };

                modalResizeHandle.addEventListener('pointerdown', (e) => {
                    if (e.button !== 0 || isExpanded || isFullPageMode) return;
                    e.preventDefault();
                    e.stopPropagation();
                    clearFlipAnimation();
                    const rect = modalDialog.getBoundingClientRect();
                    cornerOffsetX = rect.right - e.clientX;
                    cornerOffsetY = rect.bottom - e.clientY;
                    activePointerId = e.pointerId;
                    try {
                        modalResizeHandle.setPointerCapture(e.pointerId);
                    } catch (err) {}
                    modalDialog.classList.add('is-resizing');
                    window.addEventListener('pointermove', onResizePointerMove);
                    window.addEventListener('pointerup', finishCornerResize);
                    window.addEventListener('pointercancel', finishCornerResize);
                });

                modalResizeHandle.addEventListener('dblclick', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    windowScale = DEFAULT_WINDOW_SCALE;
                    isExpanded = false;
                    GM_setValue(STORE_KEY_WINDOW_SCALE, windowScale);
                    GM_setValue(STORE_KEY_EXPANDED, false);
                    modalDialog.classList.remove('is-resizing');
                    applyModalSizeState(true);
                });
            }

            // FLIP GPU 缩放动画结束时立即清理并通知 iframe 重算播放器画布与弹幕轨道密度
            modalDialog.addEventListener('transitionend', (e) => {
                if (e.target !== modalDialog || e.propertyName !== 'transform') return;
                clearFlipAnimation();
                notifyIframeResize();
            });

            function buildOriginUrlWithProgress(baseUrl) {
                if (!baseUrl) return '';
                const sec = Math.floor(currentVideoCtx.currentTime || 0);
                if (sec < 5) return baseUrl;
                try {
                    const u = new URL(baseUrl, VIDEO_ORIGIN);
                    u.searchParams.set('t', String(sec));
                    return u.toString();
                } catch (e) {
                    return baseUrl;
                }
            }

            modalOpenOriginBtn.addEventListener('click', () => {
                if (!currentCleanUrl) return;
                const urlToOpen = buildOriginUrlWithProgress(currentCleanUrl);
                closeModal();
                window.open(urlToOpen, '_blank', 'noopener');
            });

            modalLoadingFallbackBtn.addEventListener('click', () => {
                const targetUrl = fallbackRedirectUrl || buildOriginUrlWithProgress(currentCleanUrl);
                if (!targetUrl) return;
                closeModal();
                window.open(targetUrl, '_blank', 'noopener');
            });

            // 快捷分P切换
            modalPartSelect.addEventListener('change', () => {
                const nextP = Number(modalPartSelect.value) || 1;
                if (!currentVideoCtx.bvid || nextP === currentVideoCtx.p) return;
                if (isFullPageMode) {
                    isFullPageMode = false;
                    applyModalSizeState(true);
                }
                const pageObj = currentVideoCtx.pages[nextP - 1];
                currentVideoCtx.p = nextP;
                currentVideoCtx.currentTime = 0;

                const cleanBase = `${VIDEO_ORIGIN}/video/${currentVideoCtx.bvid}/`;
                currentCleanUrl = nextP > 1 ? `${cleanBase}?p=${nextP}` : cleanBase;
                const embedObj = new URL(cleanBase);
                if (nextP > 1) embedObj.searchParams.set('p', String(nextP));
                embedObj.searchParams.set(MODAL_QUERY_KEY, MODAL_QUERY_VAL);

                const reqId = ++currentReqId;
                showLoadingOverlay(reqId, Boolean(activeIframe && isPrewarmReady));
                dispatchLoadToIframe({
                    vid: currentVideoCtx.bvid,
                    p: String(nextP),
                    aid: currentVideoCtx.aid,
                    cid: pageObj ? pageObj.cid : 0,
                    title: currentVideoCtx.title,
                    embedUrl: embedObj.toString(),
                    reqId
                });
            });

            // 一键点赞 / 取消点赞
            modalLikeBtn.addEventListener('click', handleToggleLike);

            // 一键投币（展开 1币/2币 + 同时点赞浮层）
            modalCoinBtn.addEventListener('click', handleToggleCoinPopover);

            // 一键收藏（展开收藏夹勾选浮层）
            modalFavBtn.addEventListener('click', handleToggleFavPopover);

            // 一键稍后再看
            modalToviewBtn.addEventListener('click', handleToggleToview);
        }

        function closeAnyOpenActionPopover() {
            let closed = false;
            if (modalFavPopover && modalFavPopover.classList.contains('is-open')) {
                modalFavPopover.classList.remove('is-open');
                closed = true;
            }
            if (modalCoinPopover && modalCoinPopover.classList.contains('is-open')) {
                modalCoinPopover.classList.remove('is-open');
                closed = true;
            }
            if (modalActionsPopover && modalActionsPopover.classList.contains('is-open')) {
                modalActionsPopover.classList.remove('is-open');
                closed = true;
            }
            if (modalMoreBtn) modalMoreBtn.classList.remove('is-active');
            return closed;
        }

        function updateActionButtonsUI() {
            if (!modalLikeBtn) return;
            modalLikeBtn.classList.toggle('is-active', Boolean(currentVideoCtx.liked));
            modalLikeBtn.textContent = currentVideoCtx.liked ? '👍 已赞' : '👍 点赞';

            const c = Number(currentVideoCtx.coins) || 0;
            if (modalCoinBtn) {
                modalCoinBtn.classList.toggle('is-active', c > 0);
                modalCoinBtn.textContent = c > 0 ? `💰 已投(${c})` : '💰 投币';
            }

            modalFavBtn.classList.toggle('is-active-pink', Boolean(currentVideoCtx.faved));
            modalFavBtn.textContent = currentVideoCtx.faved ? '⭐ 已藏' : '⭐ 收藏';

            modalToviewBtn.classList.toggle('is-active', Boolean(currentVideoCtx.inToview));
            modalToviewBtn.textContent = currentVideoCtx.inToview ? '🕒 已加稍后' : '🕒 稍后再看';
        }

        function renderPartSelector(pages, activeP) {
            if (!modalPartSelect) return;
            if (!Array.isArray(pages) || pages.length <= 1) {
                modalPartSelect.classList.remove('is-visible');
                modalPartSelect.innerHTML = '';
                return;
            }
            modalPartSelect.innerHTML = '';
            pages.forEach((pg, idx) => {
                const pNum = pg.page || idx + 1;
                const opt = document.createElement('option');
                opt.value = String(pNum);
                const partTitle = (pg.part || `分P ${pNum}`).trim();
                opt.textContent = `P${pNum} ${partTitle}`;
                if (pNum === activeP) opt.selected = true;
                modalPartSelect.appendChild(opt);
            });
            modalPartSelect.classList.add('is-visible');
        }

        function applyVideoMetaToCtx(meta, initialP) {
            if (!meta) return;
            if (meta.aid) currentVideoCtx.aid = meta.aid;
            if (meta.bvid) currentVideoCtx.bvid = meta.bvid;
            if (Array.isArray(meta.pages)) {
                currentVideoCtx.pages = meta.pages;
                renderPartSelector(currentVideoCtx.pages, Number(initialP) || currentVideoCtx.p || 1);
            }
            if (meta.title) {
                currentVideoCtx.title = meta.title;
                if (modalTitleEl && (!modalTitleEl.textContent || modalTitleEl.textContent.startsWith('http'))) {
                    modalTitleEl.textContent = meta.title;
                    modalTitleEl.title = meta.title;
                }
            }
            if (meta.ownerMid && !currentVideoCtx.authorUrl) {
                currentVideoCtx.authorUrl = `https://space.bilibili.com/${meta.ownerMid}`;
                if (modalAuthorEl) {
                    const authorName = meta.ownerName || (modalAuthorEl.textContent || '').replace(/^UP:\s*/, '');
                    if (authorName && !modalAuthorEl.textContent) {
                        modalAuthorEl.textContent = `UP: ${authorName}`;
                    }
                    modalAuthorEl.href = currentVideoCtx.authorUrl;
                    modalAuthorEl.title = authorName ? `访问 UP 主空间：${authorName}` : '访问 UP 主空间';
                }
            }
        }

        // 统一 /x/web-interface/view 拉取（带 inflightViewMap 并发去重）
        function fetchViewApiJson(vid) {
            const cacheKey = String(vid || '').toLowerCase();
            let promise = inflightViewMap.get(cacheKey);
            if (!promise) {
                promise = fetch(`https://api.bilibili.com/x/web-interface/view?${buildVidQuery(vid)}`, {
                    credentials: 'include'
                })
                    .then((r) => r.json())
                    .finally(() => {
                        inflightViewMap.delete(cacheKey);
                    });
                inflightViewMap.set(cacheKey, promise);
            }
            return promise;
        }

        // 悬停卡片轻量预拉取 /view 元数据（返回缓存对象，供点击秒切或后台静默预载首帧复用）
        async function prefetchVideoMeta(vid) {
            if (!vid) return null;
            const existing = getCachedVideoMeta(vid);
            if (existing) return existing;
            try {
                const json = await fetchViewApiJson(vid);
                if (!json || json.code !== 0 || !json.data) return null;
                const meta = buildVideoMetaFromApiData(vid, json.data);
                setCachedVideoMeta(vid, meta);
                return meta;
            } catch (e) {
                return null;
            }
        }

        // 冷启动且未命中缓存时，父页首拍并行拉取 1 次 /view，使顶栏分P与收藏夹在 100ms 内立即可用（带并发去重）
        async function hydrateColdStartMeta(vid, targetPNum, reqId) {
            if (!vid || getCachedVideoMeta(vid)) return;
            try {
                const json = await fetchViewApiJson(vid);
                if (!json || json.code !== 0 || !json.data) {
                    if (reqId === currentReqId) {
                        showLoadingError((json && json.message) || '视频已失效或无法播放');
                    }
                    return;
                }
                const meta = buildVideoMetaFromApiData(vid, json.data);
                setCachedVideoMeta(vid, meta);
                if (reqId !== currentReqId) return;
                applyVideoMetaToCtx(meta, targetPNum);
                if (meta.redirect_url && RE_RESTRICTED_REDIRECT.test(meta.redirect_url)) {
                    showLoadingError('该内容为番剧或课程视频，请前往原页观看', meta.redirect_url);
                }
            } catch (e) {}
        }

        // 单次请求 /x/web-interface/archive/relation 同时回显点赞与收藏状态
        async function hydrateModalRelation(vid, reqId) {
            if (!getCookie('bili_jct') || !vid) return;
            try {
                const resp = await fetch(`https://api.bilibili.com/x/web-interface/archive/relation?${buildVidQuery(vid)}`, {
                    credentials: 'include'
                });
                const json = await resp.json();
                if (reqId !== currentReqId || !json || json.code !== 0 || !json.data) return;
                currentVideoCtx.liked = Boolean(json.data.like);
                currentVideoCtx.coins = Number(json.data.coin) || 0;
                currentVideoCtx.faved = Boolean(json.data.favorite);
                updateActionButtonsUI();
            } catch (e) {}
        }

        let favListLoadingReqId = 0;

        async function handleToggleLike() {
            const csrf = getCookie('bili_jct');
            if (!csrf) {
                showToast('🔒 请先登录 B 站后再点赞');
                return;
            }
            if (!modalLikeBtn || modalLikeBtn.disabled) return;
            const snap = {
                reqId: currentReqId,
                aid: currentVideoCtx.aid,
                bvid: currentVideoCtx.bvid
            };
            if (!snap.bvid && !snap.aid) return;
            const nextLike = !currentVideoCtx.liked;
            modalLikeBtn.disabled = true;
            try {
                const params = { like: nextLike ? '1' : '2', csrf };
                if (snap.bvid) params.bvid = snap.bvid;
                else params.aid = String(snap.aid);
                const resp = await fetch('https://api.bilibili.com/x/web-interface/archive/like', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                    body: new URLSearchParams(params).toString()
                });
                const json = await resp.json();
                if (snap.reqId !== currentReqId) return;
                if (json && json.code === 0) {
                    currentVideoCtx.liked = nextLike;
                    updateActionButtonsUI();
                    showToast(nextLike ? '👍 点赞成功' : '已取消点赞');
                    emitBridgeEvent(INLINE_PLAYER_EVENTS.ACTION, {
                        vid: currentVideoCtx.vid,
                        bvid: snap.bvid || currentVideoCtx.bvid,
                        aid: snap.aid || currentVideoCtx.aid,
                        action: 'like',
                        value: nextLike
                    });
                } else if (json && json.code === 65006) {
                    currentVideoCtx.liked = true;
                    updateActionButtonsUI();
                    showToast('👍 你已经点过赞了');
                } else {
                    showToast(`点赞失败：${(json && json.message) || '请稍后重试'}`);
                }
            } catch (e) {
                if (snap.reqId === currentReqId) {
                    showToast('点赞请求失败，请检查网络');
                }
            } finally {
                if (snap.reqId === currentReqId && modalLikeBtn) {
                    modalLikeBtn.disabled = false;
                }
            }
        }

        async function handleToggleToview() {
            const csrf = getCookie('bili_jct');
            if (!csrf) {
                showToast('🔒 请先登录 B 站后再加入稍后再看');
                return;
            }
            if (!modalToviewBtn || modalToviewBtn.disabled) return;
            const snap = {
                reqId: currentReqId,
                aid: currentVideoCtx.aid,
                bvid: currentVideoCtx.bvid
            };
            if (!snap.bvid && !snap.aid) return;
            const nextInToview = !currentVideoCtx.inToview;
            if (!nextInToview && !snap.aid) {
                showToast('正在获取视频信息，请稍候再试');
                return;
            }
            modalToviewBtn.disabled = true;
            try {
                const url = nextInToview
                    ? 'https://api.bilibili.com/x/v2/history/toview/add'
                    : 'https://api.bilibili.com/x/v2/history/toview/del';
                const params = nextInToview
                    ? (snap.bvid ? { bvid: snap.bvid, csrf } : { aid: String(snap.aid), csrf })
                    : { aid: String(snap.aid), csrf };
                const resp = await fetch(url, {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                    body: new URLSearchParams(params).toString()
                });
                const json = await resp.json();
                if (snap.reqId !== currentReqId) return;
                if (json && json.code === 0) {
                    currentVideoCtx.inToview = nextInToview;
                    updateActionButtonsUI();
                    showToast(nextInToview ? '🕒 已加入「稍后再看」' : '已从「稍后再看」移除');
                    emitBridgeEvent(INLINE_PLAYER_EVENTS.ACTION, {
                        vid: currentVideoCtx.vid,
                        bvid: snap.bvid || currentVideoCtx.bvid,
                        aid: snap.aid || currentVideoCtx.aid,
                        action: 'toview',
                        value: nextInToview
                    });
                } else {
                    showToast(`操作失败：${(json && json.message) || '请稍后重试'}`);
                }
            } catch (e) {
                if (snap.reqId === currentReqId) {
                    showToast('稍后再看请求失败');
                }
            } finally {
                if (snap.reqId === currentReqId && modalToviewBtn) {
                    modalToviewBtn.disabled = false;
                }
            }
        }

        function handleToggleCoinPopover() {
            if (!modalCoinPopover) return;
            if (modalCoinPopover.classList.contains('is-open')) {
                modalCoinPopover.classList.remove('is-open');
                return;
            }
            if (modalFavPopover) modalFavPopover.classList.remove('is-open');

            const csrf = getCookie('bili_jct');
            if (!csrf) {
                showToast('🔒 请先登录 B 站后再投币');
                return;
            }
            const alreadyCoins = Number(currentVideoCtx.coins) || 0;
            if (alreadyCoins >= 2) {
                showToast('💰 本视频你已投满 2 枚硬币');
                return;
            }
            const snap = {
                reqId: currentReqId,
                aid: currentVideoCtx.aid,
                bvid: currentVideoCtx.bvid
            };
            if (!snap.aid) {
                showToast('视频信息加载中，请稍候 1 秒再点');
                return;
            }

            const canTwo = alreadyCoins === 0;
            modalCoinPopover.innerHTML = `
                <div class="bili-fav-pop-title">选择投币数量${alreadyCoins > 0 ? `（已投 ${alreadyCoins} 枚）` : ''}</div>
                <div class="bili-coin-choices">
                    <button type="button" class="bili-coin-choice-btn" data-multiply="1">💰 1 币</button>
                    <button type="button" class="bili-coin-choice-btn" data-multiply="2" ${canTwo ? '' : 'disabled'}>💰💰 2 币</button>
                </div>
                <label class="bili-coin-like-row">
                    <input type="checkbox" id="bili-coin-also-like" ${currentVideoCtx.liked ? '' : 'checked'}>
                    <span>同时点赞内容</span>
                </label>
            `;
            modalCoinPopover.classList.add('is-open');

            const likeCheckbox = modalCoinPopover.querySelector('#bili-coin-also-like');
            const choiceBtns = modalCoinPopover.querySelectorAll('.bili-coin-choice-btn');
            choiceBtns.forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const multiply = Number(btn.dataset.multiply) || 1;
                    const selectLike = likeCheckbox && likeCheckbox.checked ? 1 : 0;
                    choiceBtns.forEach((b) => {
                        b.disabled = true;
                    });
                    try {
                        const body = new URLSearchParams({
                            aid: String(snap.aid),
                            multiply: String(multiply),
                            select_like: String(selectLike),
                            cross_domain: 'true',
                            csrf
                        });
                        const resp = await fetch('https://api.bilibili.com/x/web-interface/coin/add', {
                            method: 'POST',
                            credentials: 'include',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                            body: body.toString()
                        });
                        const json = await resp.json();
                        if (snap.reqId !== currentReqId) return;
                        if (json && json.code === 0) {
                            currentVideoCtx.coins = Math.min(2, (Number(currentVideoCtx.coins) || 0) + multiply);
                            if (selectLike || (json.data && json.data.like)) {
                                currentVideoCtx.liked = true;
                            }
                            updateActionButtonsUI();
                            modalCoinPopover.classList.remove('is-open');
                            showToast(
                                `💰 投币成功（+${multiply}）${selectLike && ! ( alreadyCoins > 0 ) ? '，已同时点赞' : ''}`
                            );
                            emitBridgeEvent(INLINE_PLAYER_EVENTS.ACTION, {
                                vid: currentVideoCtx.vid,
                                bvid: snap.bvid || currentVideoCtx.bvid,
                                aid: snap.aid || currentVideoCtx.aid,
                                action: 'coin',
                                value: currentVideoCtx.coins
                            });
                        } else {
                            showToast(`投币失败：${(json && json.message) || '请稍后重试'}`);
                            choiceBtns.forEach((b) => {
                                if (b.dataset.multiply === '1' || canTwo) b.disabled = false;
                            });
                        }
                    } catch (err) {
                        if (snap.reqId === currentReqId) {
                            showToast('投币请求失败，请检查网络');
                            choiceBtns.forEach((b) => {
                                if (b.dataset.multiply === '1' || canTwo) b.disabled = false;
                            });
                        }
                    }
                });
            });
        }

        async function handleToggleFavPopover() {
            if (modalFavPopover.classList.contains('is-open')) {
                modalFavPopover.classList.remove('is-open');
                return;
            }
            if (modalCoinPopover) modalCoinPopover.classList.remove('is-open');
            if (favListLoadingReqId === currentReqId && currentReqId > 0) return;
            const csrf = getCookie('bili_jct');
            const uid = getCookie('DedeUserID');
            if (!csrf || !uid) {
                showToast('🔒 请先登录 B 站后再收藏');
                return;
            }
            const snap = {
                reqId: currentReqId,
                aid: currentVideoCtx.aid,
                bvid: currentVideoCtx.bvid
            };
            if (!snap.aid) {
                showToast('视频信息加载中，请稍候 1 秒再点');
                return;
            }

            favListLoadingReqId = snap.reqId;
            modalFavPopover.innerHTML = '<div class="bili-fav-pop-title">正在加载收藏夹...</div>';
            modalFavPopover.classList.add('is-open');

            try {
                const resp = await fetch(
                    `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${encodeURIComponent(uid)}&rid=${encodeURIComponent(snap.aid)}&type=2`,
                    { credentials: 'include' }
                );
                const json = await resp.json();
                if (snap.reqId !== currentReqId || !modalFavPopover.classList.contains('is-open')) return;
                const list = json && json.code === 0 && json.data && Array.isArray(json.data.list) ? json.data.list : [];
                if (!list.length) {
                    modalFavPopover.innerHTML = '<div class="bili-fav-pop-title">未获取到收藏夹</div>';
                    return;
                }

                currentVideoCtx.faved = list.some((f) => f.fav_state === 1);
                updateActionButtonsUI();

                modalFavPopover.innerHTML = '<div class="bili-fav-pop-title">点击勾选收藏夹</div>';
                list.forEach((folder) => {
                    const row = document.createElement('label');
                    row.className = 'bili-fav-item';
                    const left = document.createElement('span');
                    left.className = 'bili-fav-item-left';

                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = folder.fav_state === 1;

                    const nameEl = document.createElement('span');
                    nameEl.className = 'bili-fav-item-name';
                    nameEl.textContent = folder.title;

                    const countEl = document.createElement('span');
                    countEl.className = 'bili-fav-item-count';
                    countEl.textContent = String(folder.media_count ?? '');

                    left.appendChild(cb);
                    left.appendChild(nameEl);
                    row.appendChild(left);
                    row.appendChild(countEl);
                    modalFavPopover.appendChild(row);

                    cb.addEventListener('change', async () => {
                        const add = cb.checked;
                        cb.disabled = true;
                        try {
                            const dealBody = new URLSearchParams({
                                rid: String(snap.aid),
                                type: '2',
                                add_media_ids: add ? String(folder.id) : '',
                                del_media_ids: add ? '' : String(folder.id),
                                csrf
                            });
                            const dealResp = await fetch('https://api.bilibili.com/x/v3/fav/resource/deal', {
                                method: 'POST',
                                credentials: 'include',
                                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                                body: dealBody.toString()
                            });
                            const dealJson = await dealResp.json();
                            if (snap.reqId !== currentReqId) return;
                            if (dealJson && dealJson.code === 0) {
                                folder.fav_state = add ? 1 : 0;
                                currentVideoCtx.faved = list.some((f) => f.fav_state === 1);
                                updateActionButtonsUI();
                                showToast(add ? `⭐ 已收藏到「${folder.title}」` : `已从「${folder.title}」移除`);
                                emitBridgeEvent(INLINE_PLAYER_EVENTS.ACTION, {
                                    vid: currentVideoCtx.vid,
                                    bvid: snap.bvid || currentVideoCtx.bvid,
                                    aid: snap.aid || currentVideoCtx.aid,
                                    action: 'fav',
                                    value: currentVideoCtx.faved
                                });
                            } else {
                                cb.checked = !add;
                                showToast(`收藏失败：${(dealJson && dealJson.message) || '请稍后重试'}`);
                            }
                        } catch (err) {
                            if (snap.reqId === currentReqId) {
                                cb.checked = !add;
                                showToast('收藏请求失败');
                            }
                        } finally {
                            cb.disabled = false;
                        }
                    });
                });
            } catch (e) {
                if (snap.reqId === currentReqId) {
                    modalFavPopover.innerHTML = '<div class="bili-fav-pop-title">收藏夹加载失败</div>';
                }
            } finally {
                if (favListLoadingReqId === snap.reqId) {
                    favListLoadingReqId = 0;
                }
            }
        }

        function createPersistentIframe(initialUrl) {
            ensureModalDom();
            if (activeIframe) return activeIframe;

            const iframe = document.createElement('iframe');
            iframe.setAttribute(
                'sandbox',
                'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation'
            );
            iframe.src = initialUrl;
            iframe.setAttribute('allowfullscreen', 'true');
            iframe.setAttribute('allow', 'autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write');
            iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
            modalIframeWrap.appendChild(iframe);
            activeIframe = iframe;
            return iframe;
        }

        function stopPrewarmObserver() {
            if (prewarmObserverTimer) {
                clearTimeout(prewarmObserverTimer);
                prewarmObserverTimer = null;
            }
            if (prewarmObserver) {
                prewarmObserver.disconnect();
                prewarmObserver = null;
            }
        }

        function clearLoadingTimers() {
            clearTimeout(loadingSlowTimer);
            clearTimeout(loadingFallbackTimer);
            loadingSlowTimer = null;
            loadingFallbackTimer = null;
        }

        function clearHoverPrewarmTimer() {
            if (hoverPrewarmTimer) {
                clearTimeout(hoverPrewarmTimer);
                hoverPrewarmTimer = null;
            }
            hoverCandidateCard = null;
        }

        function clearActivatePrewarmTimer() {
            if (activatePrewarmTimer) {
                clearInterval(activatePrewarmTimer);
                activatePrewarmTimer = null;
            }
        }

        function ensurePreconnectHints() {
            if (preconnectInjected || !document.head) return;
            preconnectInjected = true;
            [
                { origin: 'https://www.bilibili.com', cred: true },
                { origin: 'https://api.bilibili.com', cred: true },
                { origin: 'https://s1.hdslb.com', cred: false }
            ].forEach(({ origin, cred }) => {
                const link = document.createElement('link');
                link.rel = 'preconnect';
                link.href = origin;
                link.crossOrigin = cred ? 'use-credentials' : 'anonymous';
                document.head.appendChild(link);
            });
        }

        function buildTargetKey(vid, p) {
            const normP = String(Number(p) || 1);
            return `${String(vid || '').toLowerCase()}:${normP}`;
        }

        function destroyIframe() {
            clearLoadingTimers();
            clearHoverPrewarmTimer();
            clearActivatePrewarmTimer();
            stopPrewarmObserver();
            isPrewarmReady = false;
            prewarmStarted = false;
            prewarmStartedAt = 0;
            prewarmIsShellOnly = false;
            prewarmingTargetKey = '';
            pendingLoadAfterPrewarm = null;
            readyFirstFrameKey = '';
            if (activeIframe) {
                try {
                    activeIframe.src = 'about:blank';
                } catch (e) {}
                activeIframe.remove();
                activeIframe = null;
            }
            if (modalIframeWrap) {
                modalIframeWrap.innerHTML = '';
            }
        }

        function startPrewarmWithParsed(parsed, shellOnly) {
            if (prewarmStarted || activeIframe || !document.body || !parsed) return false;
            stopPrewarmObserver();
            clearHoverPrewarmTimer();
            ensurePreconnectHints();
            prewarmStarted = true;
            prewarmStartedAt = Date.now();
            prewarmIsShellOnly = Boolean(shellOnly);
            prewarmingTargetKey = prewarmIsShellOnly ? '' : buildTargetKey(parsed.vid, parsed.p);
            const prewarmUrl = new URL(parsed.embedUrl);
            prewarmUrl.searchParams.set(PREWARM_QUERY_KEY, PREWARM_QUERY_VAL);
            if (prewarmIsShellOnly) {
                prewarmUrl.searchParams.set(SHELL_ONLY_QUERY_KEY, SHELL_ONLY_QUERY_VAL);
            }
            createPersistentIframe(prewarmUrl.toString());
            return true;
        }

        function findFirstVideoForPrewarm() {
            const anchors = document.querySelectorAll('.bili-video-card a[href*="/video/"], .video-list-item a[href*="/video/"]');
            for (let i = 0; i < anchors.length; i++) {
                const anchor = anchors[i];
                const card = anchor.closest('.bili-video-card, .video-list-item');
                if (
                    card &&
                    (card.classList.contains('bili-video-card__is-ad') ||
                        card.querySelector('.bili-video-card__info--ad, .ad-tag, [class*="ad-mark"]'))
                ) {
                    continue;
                }
                const parsed = parseVideoHref(anchor.getAttribute('href'));
                if (parsed) return parsed;
            }
            return null;
        }

        function startPrewarmIfPossible() {
            if (prewarmStarted || activeIframe || !document.body) return false;
            if (document.visibilityState && document.visibilityState !== 'visible') return false;
            const first = findFirstVideoForPrewarm();
            if (!first) return false;
            return startPrewarmWithParsed(first, true);
        }

        function schedulePrewarm() {
            if (prewarmStarted || activeIframe || prewarmObserver) return;
            const run = () => {
                if (startPrewarmIfPossible()) return;
                if (prewarmObserver) return;
                prewarmObserver = new MutationObserver(() => {
                    if (startPrewarmIfPossible()) stopPrewarmObserver();
                });
                if (document.body) {
                    prewarmObserver.observe(document.body, { childList: true, subtree: true });
                    prewarmObserverTimer = setTimeout(() => stopPrewarmObserver(), 10000);
                }
            };
            const waitIdleThenRun = () => {
                if (prewarmStarted || activeIframe) return;
                if (document.visibilityState && document.visibilityState !== 'visible') {
                    const onVisible = () => {
                        if (document.visibilityState === 'visible') {
                            document.removeEventListener('visibilitychange', onVisible);
                            waitIdleThenRun();
                        }
                    };
                    document.addEventListener('visibilitychange', onVisible);
                    return;
                }
                // 避开搜索页最忙的前 400ms 后即并行启动纯播放器空壳预热（无需死等整页图片 load）
                setTimeout(() => {
                    if (prewarmStarted || activeIframe) return;
                    run();
                }, 400);
            };
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', waitIdleThenRun, { once: true });
            } else {
                waitIdleThenRun();
            }
        }

        function pauseSearchPagePreviews() {
            try {
                document.querySelectorAll('video').forEach((v) => {
                    if (!v.paused) v.pause();
                });
            } catch (e) {}
        }

        function showLoadingError(message, redirectUrl) {
            if (!modalLoadingEl) return;
            clearLoadingTimers();
            fallbackRedirectUrl = redirectUrl || '';
            modalLoadingEl.classList.remove('is-hidden', 'is-slow');
            modalLoadingEl.classList.add('is-error');
            if (modalLoadingTextEl) {
                modalLoadingTextEl.textContent = message || '播放器加载超时或视频已失效，请前往原页查看';
            }
            if (activeIframe && activeIframe.contentWindow) {
                try {
                    activeIframe.contentWindow.postMessage({ type: 'BILI_MODAL_PAUSE' }, VIDEO_ORIGIN);
                } catch (e) {}
            }
            if (isFullPageMode) {
                isFullPageMode = false;
                if (modalBackdrop && modalBackdrop.__applySizeState) modalBackdrop.__applySizeState(false);
            }
        }

        function showLoadingOverlay(reqId, isHotSwitch) {
            if (!modalLoadingEl) return;
            fallbackRedirectUrl = '';
            clearLoadingTimers();
            modalLoadingEl.classList.remove('is-error', 'is-slow', 'is-hidden');
            if (modalLoadingTextEl) {
                modalLoadingTextEl.textContent = isHotSwitch ? '正在加载视频...' : '正在加载 B 站原版播放器...';
            }
            // 首次冷启动可能需 5~10 秒：5 秒时给出温和提示与可选跳转按钮（不误报超时），15 秒仍无响应才报超时
            loadingSlowTimer = setTimeout(() => {
                if (
                    modalLoadingEl &&
                    currentReqId === reqId &&
                    !modalLoadingEl.classList.contains('is-hidden') &&
                    !modalLoadingEl.classList.contains('is-error')
                ) {
                    modalLoadingEl.classList.add('is-slow');
                    if (modalLoadingTextEl) {
                        modalLoadingTextEl.textContent = isHotSwitch
                            ? '切换较慢，仍在努力加载中...'
                            : '首次加载较慢，仍在努力加载中...';
                    }
                }
            }, 5000);
            loadingFallbackTimer = setTimeout(() => {
                if (modalLoadingEl && currentReqId === reqId && !modalLoadingEl.classList.contains('is-hidden')) {
                    showLoadingError('播放器加载超时或该视频不支持内嵌播放，请前往原页查看');
                }
            }, 15000);
        }

        function buildEmbedUrlWithReq(embedUrl, reqId) {
            if (!embedUrl || !reqId) return embedUrl;
            try {
                const u = new URL(embedUrl, VIDEO_ORIGIN);
                u.searchParams.set(REQ_QUERY_KEY, String(reqId));
                return u.toString();
            } catch (e) {
                return embedUrl;
            }
        }

        function dispatchLoadToIframe(payload) {
            clearActivatePrewarmTimer();
            pendingLoadAfterPrewarm = null;
            const urlWithReq = buildEmbedUrlWithReq(payload.embedUrl, payload.reqId);
            const targetKey = buildTargetKey(payload.vid, payload.p);

            if (activeIframe && isPrewarmReady && activeIframe.contentWindow) {
                prewarmingTargetKey = '';
                try {
                    activeIframe.contentWindow.postMessage(
                        Object.assign({ type: 'BILI_MODAL_LOAD_VIDEO' }, payload, { embedUrl: urlWithReq }),
                        VIDEO_ORIGIN
                    );
                    return;
                } catch (e) {}
            }

            // 纯空壳预热正在进行且已跑满 1.5s：不中断重置，等外壳就绪瞬间接力 player.reload()，100% 复用已加载进度
            if (
                activeIframe &&
                !isPrewarmReady &&
                prewarmIsShellOnly &&
                prewarmStartedAt &&
                Date.now() - prewarmStartedAt >= 1500
            ) {
                pendingLoadAfterPrewarm = { payload, urlWithReq };
                return;
            }

            // 悬停预热同一卡片后立刻点击（iframe 仍在加载途中）：不重置 src，无缝升级为前台播放
            if (activeIframe && !isPrewarmReady && prewarmingTargetKey && prewarmingTargetKey === targetKey) {
                const startedAt = Date.now();
                const sendActivate = () => {
                    if (!activeIframe || !activeIframe.contentWindow || payload.reqId !== currentReqId) {
                        clearActivatePrewarmTimer();
                        return;
                    }
                    try {
                        activeIframe.contentWindow.postMessage(
                            { type: 'BILI_MODAL_ACTIVATE_PREWARM', reqId: payload.reqId },
                            VIDEO_ORIGIN
                        );
                    } catch (e) {}
                    if (Date.now() - startedAt > 6000) {
                        clearActivatePrewarmTimer();
                    }
                };
                sendActivate();
                activatePrewarmTimer = setInterval(sendActivate, 80);
                return;
            }

            isPrewarmReady = false;
            prewarmIsShellOnly = false;
            prewarmingTargetKey = '';
            if (activeIframe) {
                activeIframe.src = urlWithReq;
            } else {
                createPersistentIframe(urlWithReq);
            }
        }

        function syncToastContainer(intoModal) {
            const toast = document.getElementById('bili-modal-toast');
            if (!toast) return;
            const target = intoModal && modalBackdrop ? modalBackdrop : document.body;
            if (target && toast.parentElement !== target) {
                target.appendChild(toast);
            }
        }

        function openModal({ vid, p, t, cleanUrl, embedUrl, title, author, authorUrl, cover }) {
            ensureModalDom();
            stopPrewarmObserver();
            pauseSearchPagePreviews();
            closeAnyOpenActionPopover();
            if (isFullPageMode) {
                isFullPageMode = false;
                if (modalBackdrop.__applySizeState) modalBackdrop.__applySizeState(false);
            }
            favListLoadingReqId = 0;
            if (modalLikeBtn) modalLikeBtn.disabled = false;
            if (modalToviewBtn) modalToviewBtn.disabled = false;

            const reqId = ++currentReqId;
            currentCleanUrl = cleanUrl;

            const isAvVid = /^av(\d+)$/i.test(vid);
            const targetPNum = Math.max(1, Number(p) || 1);
            const initialStartSec = Math.max(0, Math.floor(Number(t) || 0));
            currentVideoCtx = {
                vid,
                aid: isAvVid ? Number(vid.slice(2)) || 0 : 0,
                bvid: isAvVid ? '' : vid,
                p: targetPNum,
                pages: [],
                title: title || '',
                authorUrl: authorUrl || '',
                currentTime: initialStartSec,
                duration: 0,
                liked: false,
                coins: 0,
                faved: false,
                inToview: false
            };

            modalTitleEl.textContent = title || cleanUrl;
            modalTitleEl.title = title || cleanUrl;
            modalAuthorEl.textContent = author ? `UP: ${author}` : '';
            if (author && authorUrl) {
                modalAuthorEl.href = authorUrl;
                modalAuthorEl.title = `访问 UP 主空间：${author}`;
            } else {
                modalAuthorEl.removeAttribute('href');
                modalAuthorEl.title = author || '';
            }
            renderPartSelector([], 1);
            updateActionButtonsUI();

            const cachedMeta = getCachedVideoMeta(vid);
            let dispatchAid = 0;
            let dispatchCid = 0;
            let dispatchTitle = title || '';
            let cachedRedirectUrl = '';
            if (cachedMeta) {
                applyVideoMetaToCtx(cachedMeta, targetPNum);
                if (cachedMeta.redirect_url && /\/(bangumi|cheese)\//i.test(cachedMeta.redirect_url)) {
                    cachedRedirectUrl = cachedMeta.redirect_url;
                }
                dispatchAid = cachedMeta.aid || 0;
                const pageObj =
                    Array.isArray(cachedMeta.pages) && cachedMeta.pages.length
                        ? cachedMeta.pages[targetPNum - 1] || cachedMeta.pages[0]
                        : null;
                dispatchCid = (pageObj && pageObj.cid) || cachedMeta.cid || 0;
                dispatchTitle = cachedMeta.title || dispatchTitle;
            }

            const isColdBoot = !activeIframe || !isPrewarmReady;
            const targetKey = buildTargetKey(vid, p);
            const hasFirstFrameReady = Boolean(!isColdBoot && readyFirstFrameKey && readyFirstFrameKey === targetKey);
            if (modalCoverBgEl) {
                modalCoverBgEl.style.backgroundImage = 'none';
                if (cover) {
                    modalCoverBgEl.style.backgroundImage = `url("${cover.replace(/"/g, '\\"')}")`;
                }
            }
            if (hasFirstFrameReady && !cachedRedirectUrl) {
                clearLoadingTimers();
                fallbackRedirectUrl = '';
                if (modalLoadingEl) {
                    modalLoadingEl.classList.remove('is-error', 'is-slow');
                    modalLoadingEl.classList.add('is-hidden');
                }
            } else {
                readyFirstFrameKey = '';
                showLoadingOverlay(reqId, !isColdBoot);
            }

            if (!modalBackdrop.open) {
                savedScrollX = window.scrollX || document.documentElement.scrollLeft || 0;
                savedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
                modalBackdrop.classList.remove('is-prewarming');
                modalBackdrop.showModal();
                document.documentElement.classList.add('bili-modal-open');
                // 防止浏览器因 dialog 自动聚焦导致页面滚动回顶
                if ((window.scrollY || 0) !== savedScrollY) {
                    window.scrollTo(savedScrollX, savedScrollY);
                }
            }
            syncToastContainer(true);

            if (cachedRedirectUrl) {
                showLoadingError('该内容为番剧或课程视频，请前往原页观看', cachedRedirectUrl);
                return;
            }

            // 冷启动且未命中缓存时，父页并行拉取 1 次 /view（100ms 内回显顶栏分P与收藏 aid）；热切流则由单侧按需复用
            if (!cachedMeta && isColdBoot) {
                hydrateColdStartMeta(vid, targetPNum, reqId);
            }
            hydrateModalRelation(vid, reqId);
            dispatchLoadToIframe({
                vid,
                bvid: currentVideoCtx.bvid || '',
                p: p || '',
                t: initialStartSec,
                aid: dispatchAid,
                cid: dispatchCid,
                title: dispatchTitle,
                embedUrl,
                reqId
            });

            emitBridgeEvent(INLINE_PLAYER_EVENTS.OPEN, {
                vid,
                bvid: currentVideoCtx.bvid || '',
                aid: currentVideoCtx.aid || 0,
                p: targetPNum,
                t: initialStartSec,
                title: currentVideoCtx.title || '',
                cleanUrl
            });
        }

        function closeModal() {
            if (!modalBackdrop || !modalBackdrop.open) return;
            const closingSnap = {
                vid: currentVideoCtx.vid,
                bvid: currentVideoCtx.bvid,
                aid: currentVideoCtx.aid,
                p: currentVideoCtx.p,
                currentTime: currentVideoCtx.currentTime || 0,
                duration: currentVideoCtx.duration || 0
            };
            clearLoadingTimers();
            clearActivatePrewarmTimer();
            pendingLoadAfterPrewarm = null;
            currentReqId++;
            closeAnyOpenActionPopover();
            favListLoadingReqId = 0;
            if (modalLikeBtn) modalLikeBtn.disabled = false;
            if (modalToviewBtn) modalToviewBtn.disabled = false;

            if (activeIframe && activeIframe.contentWindow) {
                try {
                    activeIframe.contentWindow.postMessage({ type: 'BILI_MODAL_PAUSE' }, VIDEO_ORIGIN);
                } catch (e) {}
            }
            if (isFullPageMode) {
                isFullPageMode = false;
                if (modalBackdrop && modalBackdrop.__applySizeState) modalBackdrop.__applySizeState(false);
            }

            syncToastContainer(false);
            modalBackdrop.close();
            modalBackdrop.classList.add('is-prewarming');
            document.documentElement.classList.remove('bili-modal-open');
            if ((window.scrollY || 0) !== savedScrollY) {
                window.scrollTo(savedScrollX, savedScrollY);
            }
            currentCleanUrl = '';
            fallbackRedirectUrl = '';
            if (modalCoverBgEl) {
                modalCoverBgEl.style.backgroundImage = 'none';
            }

            if (closingSnap.vid) {
                emitBridgeEvent(INLINE_PLAYER_EVENTS.CLOSE, closingSnap);
            }
        }

        let toastTimer = null;
        function showToast(msg) {
            injectSearchStyles();
            let toast = document.getElementById('bili-modal-toast');
            const targetContainer = modalBackdrop && modalBackdrop.open ? modalBackdrop : document.body;
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'bili-modal-toast';
                targetContainer.appendChild(toast);
            } else if (targetContainer && toast.parentElement !== targetContainer) {
                targetContainer.appendChild(toast);
            }
            toast.textContent = msg;
            toast.classList.add('is-show');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => toast.classList.remove('is-show'), 2200);
        }

        function parseStartTimeParam(tRaw, startProgressRaw) {
            if (tRaw) {
                const s = String(tRaw).trim();
                if (/^\d+(\.\d+)?$/.test(s)) {
                    return Math.max(0, Math.floor(Number(s)));
                }
                const hms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/i);
                if (hms && (hms[1] || hms[2] || hms[3])) {
                    const hh = Number(hms[1] || 0);
                    const mm = Number(hms[2] || 0);
                    const ss = Number(hms[3] || 0);
                    return Math.max(0, Math.floor(hh * 3600 + mm * 60 + ss));
                }
            }
            if (startProgressRaw && /^\d+$/.test(String(startProgressRaw).trim())) {
                return Math.max(0, Math.floor(Number(startProgressRaw) / 1000));
            }
            return 0;
        }

        function parseVideoHref(rawHref) {
            if (!rawHref) return null;
            let urlObj;
            try {
                urlObj = new URL(rawHref, location.origin);
            } catch (e) {
                return null;
            }
            if (!/(^|\.)bilibili\.com$/i.test(urlObj.hostname)) return null;
            const match = urlObj.pathname.match(/^\/video\/(BV[0-9A-Za-z]+|av\d+)\/?/i);
            if (!match) return null;

            const vid = match[1];
            const cleanBase = `${VIDEO_ORIGIN}/video/${vid}/`;
            const cleanObj = new URL(cleanBase);
            const embedObj = new URL(cleanBase);

            const p = urlObj.searchParams.get('p') || '';
            const tSec = parseStartTimeParam(
                urlObj.searchParams.get('t'),
                urlObj.searchParams.get('start_progress')
            );
            if (p) {
                cleanObj.searchParams.set('p', p);
                embedObj.searchParams.set('p', p);
            }
            if (tSec > 0) {
                cleanObj.searchParams.set('t', String(tSec));
                embedObj.searchParams.set('t', String(tSec));
            }
            embedObj.searchParams.set(MODAL_QUERY_KEY, MODAL_QUERY_VAL);

            return {
                vid,
                p,
                t: tSec,
                cleanUrl: cleanObj.toString(),
                embedUrl: embedObj.toString()
            };
        }

        function normalizeCoverUrl(raw) {
            if (!raw) return '';
            const trimmed = String(raw).trim();
            if (!trimmed || trimmed.startsWith('data:')) return '';
            if (trimmed.startsWith('//')) return `https:${trimmed}`;
            return trimmed;
        }

        function extractCardMeta(anchorEl) {
            const card = anchorEl.closest('.bili-video-card, .video-list-item');
            let title = '';
            let author = '';
            let authorUrl = '';
            let cover = '';
            if (card) {
                const titleNode = card.querySelector('.bili-video-card__info--tit, h3[title]');
                title = (titleNode?.getAttribute('title') || titleNode?.textContent || '').trim();
                const authorNameNode =
                    card.querySelector('span.bili-video-card__info--author') ||
                    card.querySelector('.bili-video-card__info--author');
                const authorLinkNode =
                    authorNameNode?.closest('a[href]') ||
                    card.querySelector('a.bili-video-card__info--owner[href]') ||
                    card.querySelector('a[href*="space.bilibili.com/"]') ||
                    card.querySelector('a.bili-video-card__info--author[href]');
                author = (authorNameNode?.textContent || authorLinkNode?.textContent || '').replace(/\s+/g, ' ').trim();
                const rawAuthorHref = authorLinkNode?.getAttribute('href') || '';
                if (rawAuthorHref) {
                    try {
                        authorUrl = new URL(rawAuthorHref, location.origin).toString();
                    } catch (e) {}
                }
                const imgNode = card.querySelector('.bili-video-card__cover img, picture img, img');
                cover = normalizeCoverUrl(
                    imgNode?.currentSrc || imgNode?.getAttribute('src') || imgNode?.getAttribute('data-src') || ''
                );
            }
            if (!title) {
                title = (
                    anchorEl.getAttribute('title') ||
                    anchorEl.querySelector('img')?.getAttribute('alt') ||
                    anchorEl.textContent ||
                    ''
                ).trim();
            }
            return { title, author, authorUrl, cover };
        }

        function sendBackgroundPreload(parsed, meta) {
            if (!parsed || !meta || !meta.aid || !meta.cid) return;
            if (meta.redirect_url && /\/(bangumi|cheese)\//i.test(meta.redirect_url)) return;
            if (!activeIframe || !isPrewarmReady || (modalBackdrop && modalBackdrop.open)) return;
            const targetPreloadKey = buildTargetKey(parsed.vid, parsed.p);
            if (readyFirstFrameKey && targetPreloadKey === readyFirstFrameKey) return;
            const targetPNum = Math.max(1, Number(parsed.p) || 1);
            const pageObj =
                Array.isArray(meta.pages) && meta.pages.length
                    ? meta.pages[targetPNum - 1] || meta.pages[0]
                    : null;
            const targetCid = (pageObj && pageObj.cid) || meta.cid;
            try {
                readyFirstFrameKey = '';
                activeIframe.contentWindow.postMessage(
                    {
                        type: 'BILI_MODAL_PRELOAD_VIDEO',
                        vid: parsed.vid,
                        bvid: meta.bvid || '',
                        p: parsed.p || '',
                        aid: meta.aid,
                        cid: targetCid,
                        title: meta.title || ''
                    },
                    VIDEO_ORIGIN
                );
            } catch (err) {}
        }

        // 悬停意图预热（Hover-Intent）：
        // 1) 未创建常驻实例前：停留满 280ms 静默预热播放器实例；
        // 2) 已有常驻实例后：停留满 160ms 静默预拉取元数据并让后台播放器预载视频首帧（静音暂停+拦截历史心跳），点击 <50ms 瞬开
        const HOVER_INTENT_MS = 280;
        const HOVER_STREAM_PRELOAD_MS = 160;
        document.addEventListener(
            'pointerover',
            (e) => {
                if (modalBackdrop && modalBackdrop.open) return;
                if (!e.target || !e.target.closest) return;
                if (modalBackdrop && modalBackdrop.contains(e.target)) return;
                const card = e.target.closest('.bili-video-card, .video-list-item');
                if (!card) return;
                if (card === hoverCandidateCard) return;
                if (
                    card.classList.contains('bili-video-card__is-ad') ||
                    card.querySelector('.bili-video-card__info--ad, .ad-tag, [class*="ad-mark"]')
                ) {
                    return;
                }
                const anchor = card.querySelector('a[href*="/video/"]');
                if (!anchor) return;
                const parsed = parseVideoHref(anchor.getAttribute('href'));
                if (!parsed) return;

                clearHoverPrewarmTimer();
                hoverCandidateCard = card;
                if (!activeIframe && !prewarmStarted) {
                    ensurePreconnectHints();
                    hoverPrewarmTimer = setTimeout(() => {
                        hoverPrewarmTimer = null;
                        if (activeIframe || prewarmStarted) return;
                        startPrewarmWithParsed(parsed);
                    }, HOVER_INTENT_MS);
                } else if (activeIframe && isPrewarmReady) {
                    hoverPrewarmTimer = setTimeout(async () => {
                        hoverPrewarmTimer = null;
                        if (!activeIframe || !isPrewarmReady || (modalBackdrop && modalBackdrop.open)) return;
                        const meta = await prefetchVideoMeta(parsed.vid);
                        if (hoverCandidateCard !== card) return;
                        sendBackgroundPreload(parsed, meta);
                    }, HOVER_STREAM_PRELOAD_MS);
                }
            },
            { passive: true }
        );

        // 左键按下抢跑（pointerdown 比 click 早 80~120ms）：提前发出 /view 与后台切流，松手打开弹窗时直接衔接已发出的流
        document.addEventListener(
            'pointerdown',
            (e) => {
                if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                if (modalBackdrop && (modalBackdrop.open || modalBackdrop.contains(e.target))) return;
                if (
                    e.target &&
                    e.target.closest &&
                    e.target.closest('button, .bili-watch-later, .bili-watch-later--pip, [class*="watch-later"], [class*="watchlater"]')
                ) {
                    return;
                }
                const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
                if (!anchor) return;
                const parsed = parseVideoHref(anchor.getAttribute('href'));
                if (!parsed) return;
                if (!anchor.closest('.bili-video-card, .video-list-item')) return;

                clearHoverPrewarmTimer();
                ensurePreconnectHints();
                const cached = getCachedVideoMeta(parsed.vid);
                if (activeIframe && isPrewarmReady) {
                    if (cached) {
                        sendBackgroundPreload(parsed, cached);
                    } else {
                        prefetchVideoMeta(parsed.vid).then((meta) => {
                            if (meta && !(modalBackdrop && modalBackdrop.open)) {
                                sendBackgroundPreload(parsed, meta);
                            }
                        });
                    }
                } else if (!cached) {
                    prefetchVideoMeta(parsed.vid);
                }
            },
            { passive: true, capture: true }
        );

        document.addEventListener(
            'pointerout',
            (e) => {
                if (!hoverCandidateCard || !hoverPrewarmTimer) return;
                const rt = e.relatedTarget;
                if (rt && hoverCandidateCard.contains(rt)) return;
                clearHoverPrewarmTimer();
            },
            { passive: true }
        );

        // 直接接管搜索页视频卡片左键点击（中键/Ctrl/Shift/Alt+点击仍保留原生新标签页打开）
        document.addEventListener(
            'click',
            (e) => {
                if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                if (modalBackdrop && modalBackdrop.contains(e.target)) return;
                if (
                    e.target &&
                    e.target.closest &&
                    e.target.closest('button, .bili-watch-later, .bili-watch-later--pip, [class*="watch-later"], [class*="watchlater"]')
                ) {
                    return;
                }

                const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
                if (!anchor) return;

                const parsed = parseVideoHref(anchor.getAttribute('href'));
                if (!parsed) return;

                const inCard = anchor.closest('.bili-video-card, .video-list-item');
                if (!inCard) return;

                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();

                const { title, author, authorUrl, cover } = extractCardMeta(anchor);
                openModal({
                    vid: parsed.vid,
                    p: parsed.p,
                    t: parsed.t,
                    cleanUrl: parsed.cleanUrl,
                    embedUrl: parsed.embedUrl,
                    title,
                    author,
                    authorUrl,
                    cover
                });
            },
            true
        );

        window.addEventListener(
            'keydown',
            (e) => {
                if (e.key === 'Escape' && !e.isComposing && modalBackdrop && modalBackdrop.open) {
                    e.preventDefault();
                    if (closeAnyOpenActionPopover()) {
                        lastEscPopoverCloseAt = Date.now();
                        return;
                    }
                    closeModal();
                }
            },
            true
        );

        window.addEventListener('message', (e) => {
            if (e.origin !== VIDEO_ORIGIN || !e.data || typeof e.data !== 'object') return;
            if (!activeIframe || e.source !== activeIframe.contentWindow) return;
            if (e.data.type === 'BILI_MODAL_PREWARM_READY') {
                isPrewarmReady = true;
                prewarmIsShellOnly = false;
                prewarmingTargetKey = '';
                if (pendingLoadAfterPrewarm && pendingLoadAfterPrewarm.payload.reqId === currentReqId) {
                    const pending = pendingLoadAfterPrewarm;
                    pendingLoadAfterPrewarm = null;
                    try {
                        activeIframe.contentWindow.postMessage(
                            Object.assign({ type: 'BILI_MODAL_LOAD_VIDEO' }, pending.payload, { embedUrl: pending.urlWithReq }),
                            VIDEO_ORIGIN
                        );
                    } catch (err) {
                        activeIframe.src = pending.urlWithReq;
                    }
                }
            } else if (e.data.type === 'BILI_MODAL_PRELOAD_READY') {
                const k = buildTargetKey(e.data.rawVid || e.data.vid, e.data.p);
                if (k) readyFirstFrameKey = k;
            } else if (e.data.type === 'BILI_MODAL_PREWARM_ACTIVATED') {
                clearActivatePrewarmTimer();
                prewarmingTargetKey = '';
            } else if (e.data.type === 'BILI_MODAL_FULLPAGE_STATE') {
                if (e.data.reqId && e.data.reqId === currentReqId) {
                    isFullPageMode = Boolean(e.data.enabled);
                    if (modalBackdrop && modalBackdrop.__applySizeState) {
                        modalBackdrop.__applySizeState(e.data.mode === 'instant');
                    }
                    if (e.data.mode === 'reloading') {
                        showLoadingOverlay(e.data.reqId, false);
                        if (modalLoadingTextEl) {
                            modalLoadingTextEl.textContent = '正在加载完整详情页...';
                        }
                    }
                }
            } else if (e.data.type === 'BILI_MODAL_NAVIGATING') {
                isPrewarmReady = false;
                prewarmingTargetKey = '';
                readyFirstFrameKey = '';
            } else if (e.data.type === 'BILI_MODAL_META') {
                if (e.data.meta) {
                    setCachedVideoMeta(e.data.vid || e.data.meta.bvid, e.data.meta);
                    if (e.data.reqId && e.data.reqId === currentReqId) {
                        applyVideoMetaToCtx(e.data.meta, currentVideoCtx.p);
                        if (e.data.meta.redirect_url && /\/(bangumi|cheese)\//i.test(e.data.meta.redirect_url)) {
                            showLoadingError('该内容为番剧或课程视频，请前往原页观看', e.data.meta.redirect_url);
                        }
                    }
                }
            } else if (e.data.type === 'BILI_MODAL_ERROR') {
                if (e.data.reqId && e.data.reqId === currentReqId) {
                    showLoadingError(e.data.message, e.data.redirectUrl);
                }
            } else if (e.data.type === 'BILI_MODAL_FRAME_READY') {
                isPrewarmReady = true;
                prewarmingTargetKey = '';
                clearActivatePrewarmTimer();
                if (e.data.reqId === currentReqId) {
                    readyFirstFrameKey = buildTargetKey(currentVideoCtx.vid || e.data.vid, currentVideoCtx.p);
                    clearLoadingTimers();
                    if (modalLoadingEl) {
                        modalLoadingEl.classList.remove('is-error', 'is-slow');
                        modalLoadingEl.classList.add('is-hidden');
                    }
                    // 等撤遮罩这一帧提交后再通知 iframe 取消静音，确保画面先露出来再出声
                    requestAnimationFrame(() => {
                        if (activeIframe && activeIframe.contentWindow && e.data.reqId === currentReqId) {
                            try {
                                activeIframe.contentWindow.postMessage({ type: 'BILI_MODAL_UNMUTE', reqId: e.data.reqId }, VIDEO_ORIGIN);
                            } catch (err) {}
                        }
                    });
                    if (e.data.title && modalTitleEl && (!modalTitleEl.textContent || modalTitleEl.textContent.startsWith('http'))) {
                        modalTitleEl.textContent = e.data.title;
                        modalTitleEl.title = e.data.title;
                    }
                    try {
                        activeIframe.focus({ preventScroll: true });
                    } catch (err) {}
                    emitBridgeEvent(INLINE_PLAYER_EVENTS.READY, {
                        vid: currentVideoCtx.vid,
                        bvid: currentVideoCtx.bvid,
                        aid: currentVideoCtx.aid,
                        p: currentVideoCtx.p,
                        title: currentVideoCtx.title || e.data.title || ''
                    });
                }
            } else if (e.data.type === 'BILI_MODAL_PROGRESS') {
                const msgVid = String(e.data.vid || '').toLowerCase();
                const curTime = Number(e.data.currentTime) || 0;
                const dur = Number(e.data.duration) || 0;
                const matchesCurrent =
                    msgVid &&
                    (msgVid === String(currentVideoCtx.bvid || '').toLowerCase() ||
                        msgVid === String(currentVideoCtx.vid || '').toLowerCase());
                if (matchesCurrent) {
                    currentVideoCtx.currentTime = curTime;
                    if (dur > 0) currentVideoCtx.duration = dur;
                }
                if (msgVid && dur > 0 && curTime > 0) {
                    const cached = getCachedVideoMeta(e.data.vid);
                    emitBridgeEvent(INLINE_PLAYER_EVENTS.PROGRESS, {
                        vid: e.data.vid,
                        bvid: (matchesCurrent && currentVideoCtx.bvid) || (cached && cached.bvid) || (/^BV/i.test(e.data.vid) ? e.data.vid : ''),
                        aid: (matchesCurrent && currentVideoCtx.aid) || (cached && cached.aid) || 0,
                        p: matchesCurrent ? currentVideoCtx.p : 1,
                        currentTime: curTime,
                        duration: dur
                    });
                }
            } else if (e.data.type === 'BILI_MODAL_CLOSE') {
                if (closeAnyOpenActionPopover()) {
                    lastEscPopoverCloseAt = Date.now();
                    return;
                }
                closeModal();
            }
        });

        // 监听外部脚本（如主脚本）通过标准 CustomEvent 主动唤起或关闭弹窗播放器
        function handleExternalOpenRequest(e) {
            const d = e && e.detail;
            if (!d || typeof d !== 'object') return;
            const rawUrl = d.url || (d.vid ? `${VIDEO_ORIGIN}/video/${d.vid}/` : '');
            const parsed = parseVideoHref(rawUrl);
            if (!parsed) return;
            const p = d.p !== undefined ? String(d.p || '') : parsed.p;
            const t = d.t !== undefined ? Math.max(0, Math.floor(Number(d.t) || 0)) : parsed.t;
            const rebuilt = parseVideoHref(
                `${VIDEO_ORIGIN}/video/${parsed.vid}/?${new URLSearchParams(
                    Object.assign({}, p ? { p } : {}, t > 0 ? { t: String(t) } : {})
                ).toString()}`
            ) || parsed;

            openModal({
                vid: rebuilt.vid,
                p: rebuilt.p,
                t: rebuilt.t,
                cleanUrl: rebuilt.cleanUrl,
                embedUrl: rebuilt.embedUrl,
                title: d.title || '',
                author: d.author || '',
                authorUrl: d.authorUrl || '',
                cover: normalizeCoverUrl(d.cover || ''),
                badgeText: d.badgeText || ''
            });
        }

        function handleExternalCloseRequest() {
            closeModal();
        }

        const eventTargets = hostWin !== window ? [hostWin, window] : [window];
        eventTargets.forEach((targetWin) => {
            try {
                targetWin.addEventListener(INLINE_PLAYER_EVENTS.REQUEST_OPEN, handleExternalOpenRequest);
                targetWin.addEventListener(INLINE_PLAYER_EVENTS.REQUEST_CLOSE, handleExternalCloseRequest);
            } catch (e) {}
        });

        try {
            hostWin.__BILI_INLINE_PLAYER__ = Object.freeze({
                version: '1.0.0',
                events: Object.assign({}, INLINE_PLAYER_EVENTS)
            });
        } catch (e) {}

        schedulePrewarm();
    }
})();
