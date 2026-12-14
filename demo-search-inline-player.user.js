// ==UserScript==
// @name         Bilibili 搜索页弹窗原版播放器 Demo (方案A)
// @namespace    http://tampermonkey.net/
// @version      0.2.0
// @description  在 B 站搜索页点击视频卡片时原地弹窗播放（后台预热常驻 iframe + SPA 无刷新切换 + 拦截无关接口 + 封面占位零跳变），不离开搜索页；中键/Ctrl+点击仍新标签打开原页。
// @author       Kirosca
// @match        *://search.bilibili.com/*
// @match        *://www.bilibili.com/video/*
// @icon         https://www.bilibili.com/favicon.ico
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    const MODAL_QUERY_KEY = 'bili_modal_player';
    const MODAL_QUERY_VAL = '1';
    const PREWARM_QUERY_KEY = 'bili_modal_prewarm';
    const PREWARM_QUERY_VAL = '1';
    const SEARCH_ORIGIN = 'https://search.bilibili.com';
    const VIDEO_ORIGIN = 'https://www.bilibili.com';

    const SESSION_ACTIVE_KEY = '__bili_modal_player_active__';
    const SESSION_REQ_KEY = '__bili_modal_pending_req__';

    const host = location.hostname;
    const isTopWindow = window.self === window.top;

    // =========================================================================
    // 模式 1：视频详情页 iframe 纯净播放器模式（仅在弹窗 iframe 内触发，普通打开零侵入）
    // =========================================================================
    if (host === 'www.bilibili.com') {
        if (isTopWindow) return;

        let isModalEmbed = false;
        let initialPrewarm = false;
        try {
            const params = new URLSearchParams(location.search);
            if (params.get(MODAL_QUERY_KEY) === MODAL_QUERY_VAL) {
                isModalEmbed = true;
                sessionStorage.setItem(SESSION_ACTIVE_KEY, '1');
            } else if (sessionStorage.getItem(SESSION_ACTIVE_KEY) === '1') {
                isModalEmbed = true;
            }
            initialPrewarm = params.get(PREWARM_QUERY_KEY) === PREWARM_QUERY_VAL;
        } catch (e) {}

        if (!isModalEmbed) return;

        initPurePlayerMode(initialPrewarm);
        return;
    }

    // =========================================================================
    // 模式 2：搜索页弹窗拦截 + 后台预热模式（仅限顶层窗口）
    // =========================================================================
    if (host === 'search.bilibili.com' && isTopWindow) {
        initSearchModalMode();
    }

    // -------------------------------------------------------------------------
    // 工具函数：提取当前 pathname 中的 BV / av 号
    // -------------------------------------------------------------------------
    function extractVidFromPath(pathname) {
        const m = String(pathname || '').match(/^\/video\/(BV[0-9A-Za-z]+|av\d+)/i);
        return m ? m[1] : '';
    }

    // -------------------------------------------------------------------------
    // 视频页 iframe 内部：网络降载 + 预热防污染 + SPA 切视频 + 双重就绪门控
    // -------------------------------------------------------------------------
    function initPurePlayerMode(initialPrewarm) {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        let isPrewarmMode = Boolean(initialPrewarm);
        let isPausedByModal = false;
        let activeGateToken = 0;
        let activeLoadedVid = extractVidFromPath(location.pathname);
        let activeLoadedP = new URLSearchParams(location.search).get('p') || '';

        // 1. 立刻注入无关接口拦截器（屏蔽评论、推荐、广告、直播，预热期额外拦截播放心跳与点击上报）
        installNetworkBlocker();

        // 2. 立刻注入纯净播放器与第三方悬浮控件白名单隔离 CSS
        injectPurePlayerCss();

        // 3. 预热态 / 弹窗关闭暂停态：强行拦截任何自动播放，确保绝不后台出声
        function enforceSilentPause(video) {
            if (!video) return;
            try {
                video.muted = true;
                if (!video.paused) video.pause();
            } catch (e) {}
        }

        function onMediaPlayAttempt(e) {
            if (!isPrewarmMode && !isPausedByModal) return;
            const target = e.target;
            if (target && target.tagName === 'VIDEO') {
                enforceSilentPause(target);
            }
        }
        document.addEventListener('play', onMediaPlayAttempt, true);
        document.addEventListener('playing', onMediaPlayAttempt, true);
        document.addEventListener('loadedmetadata', onMediaPlayAttempt, true);

        // 4. 自动切入 B 站原生网页全屏（提前在预热期就完成布局，彻底消除打开时宽度跳变）
        let webScreenWatcher = null;
        function ensureWebFullscreen() {
            const container = document.querySelector('#bilibili-player .bpx-player-container');
            if (!container) return false;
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
            if (ensureWebFullscreen()) {
                onBootstrapReady();
                return;
            }
            if (webScreenWatcher) return;
            webScreenWatcher = new MutationObserver(() => {
                if (ensureWebFullscreen()) {
                    if (webScreenWatcher) {
                        webScreenWatcher.disconnect();
                        webScreenWatcher = null;
                    }
                    onBootstrapReady();
                }
            });
            if (document.documentElement) {
                webScreenWatcher.observe(document.documentElement, { childList: true, subtree: true });
            }
        }

        let bootstrapNotified = false;
        function onBootstrapReady() {
            if (bootstrapNotified) return;
            bootstrapNotified = true;
            try {
                window.dispatchEvent(new Event('resize'));
            } catch (e) {}

            if (isPrewarmMode) {
                // 预热态：确保静音暂停并告知父窗口预热完成
                document.querySelectorAll('video').forEach(enforceSilentPause);
                postToParent({
                    type: 'BILI_MODAL_PREWARM_READY',
                    vid: extractVidFromPath(location.pathname)
                });
            } else {
                // 非预热态（如首次直接点击或降级 location.replace 后的新页面）：走严格双门控回报就绪
                let pendingReqId = 0;
                try {
                    pendingReqId = Number(sessionStorage.getItem(SESSION_REQ_KEY) || '0') || 0;
                } catch (e) {}
                waitForStableFrame(pendingReqId);
            }
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', startWebScreenBootstrap, { once: true });
        } else {
            startWebScreenBootstrap();
        }
        window.addEventListener('load', startWebScreenBootstrap, { once: true });

        // 5. 双条件就绪门控：必须同时满足 [网页全屏生效] + [视频首帧可渲染] 且经两帧 rAF 稳定后再撤掉封面遮罩
        function waitForStableFrame(reqId) {
            const myToken = ++activeGateToken;
            let settled = false;
            const startAt = Date.now();
            const MAX_WAIT_MS = 2800;

            function finish(reason) {
                if (settled || myToken !== activeGateToken) return;
                settled = true;
                cleanup();

                try {
                    window.dispatchEvent(new Event('resize'));
                } catch (e) {}

                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        if (myToken !== activeGateToken) return;
                        const rawTitle = (document.title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
                        postToParent({
                            type: 'BILI_MODAL_FRAME_READY',
                            reqId,
                            reason,
                            title: rawTitle,
                            vid: extractVidFromPath(location.pathname)
                        });
                    });
                });
            }

            function checkReady() {
                if (settled || myToken !== activeGateToken) return;
                const webOk = ensureWebFullscreen();
                const video = document.querySelector('#bilibili-player video');

                if (video && !isPrewarmMode && !isPausedByModal) {
                    if (video.muted && video.dataset.biliModalUnmuted !== '1') {
                        video.muted = false;
                        video.dataset.biliModalUnmuted = '1';
                    }
                    if (video.paused && video.readyState >= 2) {
                        video.play().catch(() => {});
                    }
                }

                const frameOk = Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
                if (webOk && frameOk) {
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

        // 6. 站内无刷新切换视频：优先调用 B 站原生 player.reload({ aid, bvid, cid, p })，严格校验视频流变更，否则自动降级 location.replace
        async function fetchVideoMeta(vid, p) {
            const isAv = /^av(\d+)$/i.test(vid);
            const query = isAv ? `aid=${encodeURIComponent(vid.slice(2))}` : `bvid=${encodeURIComponent(vid)}`;
            const resp = await pageWin.fetch(`https://api.bilibili.com/x/web-interface/view?${query}`, {
                credentials: 'include'
            });
            const json = await resp.json();
            if (!json || json.code !== 0 || !json.data) {
                throw new Error('view api failed');
            }
            const d = json.data;
            const pageNum = Math.max(1, Number(p) || 1);
            const pages = Array.isArray(d.pages) ? d.pages : [];
            const pageObj = pages[pageNum - 1] || pages[0];
            return {
                aid: d.aid,
                bvid: d.bvid || vid,
                cid: (pageObj && pageObj.cid) || d.cid,
                p: pageNum,
                title: d.title || ''
            };
        }

        function handleLoadVideo({ vid, p, embedUrl, reqId }) {
            isPrewarmMode = false;
            isPausedByModal = false;
            const switchToken = ++activeGateToken;
            try {
                sessionStorage.setItem(SESSION_REQ_KEY, String(reqId || 0));
            } catch (e) {}

            const targetP = p || '';

            // 命中当前播放器里实际正在加载/暂停的同一视频：直接恢复播放，零重载秒开
            if (
                activeLoadedVid &&
                vid &&
                activeLoadedVid.toLowerCase() === vid.toLowerCase() &&
                activeLoadedP === targetP
            ) {
                const video = document.querySelector('#bilibili-player video');
                if (video) {
                    video.muted = false;
                    video.dataset.biliModalUnmuted = '1';
                    video.play().catch(() => {});
                }
                waitForStableFrame(reqId);
                return;
            }

            // 切换其他视频前立刻暂停旧视频，严禁旧视频继续播放或误触发就绪
            const oldVideo = document.querySelector('#bilibili-player video');
            const prevVideoSrc = oldVideo ? oldVideo.currentSrc || oldVideo.src || '' : '';
            document.querySelectorAll('video').forEach(enforceSilentPause);

            const biliPlayer = pageWin.player;
            if (biliPlayer && typeof biliPlayer.reload === 'function' && vid) {
                fetchVideoMeta(vid, targetP)
                    .then((meta) => {
                        if (switchToken !== activeGateToken) return;
                        try {
                            const nextPath = targetP
                                ? `/video/${meta.bvid}/?p=${encodeURIComponent(targetP)}`
                                : `/video/${meta.bvid}/`;
                            history.replaceState(null, '', nextPath);
                            if (meta.title) document.title = `${meta.title}_哔哩哔哩_bilibili`;
                        } catch (e) {}

                        biliPlayer.reload({
                            aid: meta.aid,
                            bvid: meta.bvid,
                            cid: meta.cid,
                            p: meta.p
                        });

                        // 严格等待新视频流（blob src 变更或新 video 节点挂载）；1.5s 内未真正切换则强制降级 location.replace，绝不播放老视频
                        const waitStart = Date.now();
                        const srcCheckTimer = setInterval(() => {
                            if (switchToken !== activeGateToken) {
                                clearInterval(srcCheckTimer);
                                return;
                            }
                            const v = document.querySelector('#bilibili-player video');
                            const curSrc = v ? v.currentSrc || v.src || '' : '';
                            const swapped = Boolean(v && ((v !== oldVideo && curSrc) || (curSrc && curSrc !== prevVideoSrc)));
                            if (swapped) {
                                clearInterval(srcCheckTimer);
                                activeLoadedVid = meta.bvid;
                                activeLoadedP = targetP;
                                waitForStableFrame(reqId);
                            } else if (Date.now() - waitStart >= 1500) {
                                clearInterval(srcCheckTimer);
                                location.replace(embedUrl);
                            }
                        }, 60);
                    })
                    .catch(() => {
                        if (switchToken === activeGateToken) {
                            location.replace(embedUrl);
                        }
                    });
                return;
            }

            // 无原生 player.reload 时直接降级 location.replace（仍享浏览器资源缓存 + 无关接口拦截提速）
            location.replace(embedUrl);
        }

        function handlePauseModal() {
            isPausedByModal = true;
            activeGateToken++;
            document.querySelectorAll('video').forEach(enforceSilentPause);
        }

        // 7. 监听父窗口指令
        window.addEventListener('message', (e) => {
            if (e.origin !== SEARCH_ORIGIN || !e.data || typeof e.data !== 'object') return;
            if (e.data.type === 'BILI_MODAL_LOAD_VIDEO') {
                handleLoadVideo(e.data);
            } else if (e.data.type === 'BILI_MODAL_PAUSE') {
                handlePauseModal();
            }
        });

        // 8. 在播放器内按 Esc（非原生全屏状态下）直接关闭弹窗，避免先退出网页全屏
        window.addEventListener(
            'keydown',
            (e) => {
                if (e.key === 'Escape' && !document.fullscreenElement) {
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
                /\/x\/v2\/reply(\/|$|\?)/i,
                /\/x\/web-interface\/archive\/related/i,
                /\/x\/web-interface\/index\/top\/rcmd/i,
                /\/x\/web-interface\/wbi\/index\/top\/feed/i,
                /\/x\/ad\//i,
                /cm\.bilibili\.com/i,
                /api\.live\.bilibili\.com/i
            ];
            const PREWARM_ONLY_PATTERNS = [
                /\/x\/click-interface\/web\/heartbeat/i,
                /\/x\/click-interface\/click\/web\/h5/i,
                /\/x\/report\//i
            ];

            function shouldBlockUrl(rawUrl) {
                if (!rawUrl) return false;
                const urlStr = typeof rawUrl === 'string' ? rawUrl : (rawUrl.url || String(rawUrl));
                for (let i = 0; i < ALWAYS_BLOCK_PATTERNS.length; i++) {
                    if (ALWAYS_BLOCK_PATTERNS[i].test(urlStr)) return true;
                }
                if (isPrewarmMode) {
                    for (let i = 0; i < PREWARM_ONLY_PATTERNS.length; i++) {
                        if (PREWARM_ONLY_PATTERNS[i].test(urlStr)) return true;
                    }
                }
                return false;
            }

            const EMPTY_JSON = '{"code":0,"message":"0","data":{}}';

            try {
                const origFetch = pageWin.fetch;
                if (typeof origFetch === 'function') {
                    pageWin.fetch = function (input, init) {
                        if (shouldBlockUrl(input)) {
                            return Promise.resolve(
                                new Response(EMPTY_JSON, {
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
                const XHR = pageWin.XMLHttpRequest;
                if (XHR && XHR.prototype) {
                    const origOpen = XHR.prototype.open;
                    const origSend = XHR.prototype.send;
                    XHR.prototype.open = function (method, url) {
                        this.__biliModalBlocked = shouldBlockUrl(url);
                        return origOpen.apply(this, arguments);
                    };
                    XHR.prototype.send = function () {
                        if (this.__biliModalBlocked) {
                            const self = this;
                            setTimeout(() => {
                                try {
                                    Object.defineProperty(self, 'readyState', { configurable: true, value: 4 });
                                    Object.defineProperty(self, 'status', { configurable: true, value: 200 });
                                    Object.defineProperty(self, 'responseText', { configurable: true, value: EMPTY_JSON });
                                    Object.defineProperty(self, 'response', {
                                        configurable: true,
                                        value: self.responseType === 'json' ? { code: 0, message: '0', data: {} } : EMPTY_JSON
                                    });
                                    self.dispatchEvent(new Event('readystatechange'));
                                    self.dispatchEvent(new Event('load'));
                                    self.dispatchEvent(new Event('loadend'));
                                    if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
                                    if (typeof self.onload === 'function') self.onload();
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
                html, body {
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100vw !important;
                    height: 100vh !important;
                    overflow: hidden !important;
                    background: #000 !important;
                    min-width: 0 !important;
                }

                /* 隐藏顶栏、右侧推荐、评论区、简介、工具栏及浮窗 */
                #biliMainHeader,
                .bili-header,
                .fixed-header,
                .right-container,
                .left-container-under-player,
                #commentapp,
                #comment,
                .video-info-container,
                .video-toolbar-container,
                .video-desc-container,
                .video-tag-container,
                .arc_toolbar_report,
                .fixed-sidenav-storage,
                .palette-button-wrap,
                .pop-live-small-mode,
                .bili-mini-mask,
                .ad-report,
                .video-pod,
                footer {
                    display: none !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }

                /* 白名单隔离：隐藏其他浏览器扩展 / 油猴脚本挂载到 html 或 body 下的所有悬浮控件 */
                html > :not(head):not(body):not(style):not(script):not(link),
                body > :not(#app):not(style):not(script):not(link):not(:has(#bilibili-player)),
                html.bili-modal-player-mounted #app > :not(#bilibili-player):not(:has(#bilibili-player)) {
                    display: none !important;
                    visibility: hidden !important;
                    opacity: 0 !important;
                    pointer-events: none !important;
                    clip-path: inset(100%) !important;
                }

                /* 防止祖先容器限制 fixed 定位或产生留白 */
                #app,
                #mirror-vdcon,
                .video-container-v1,
                .left-container,
                #playerWrap,
                .player-wrap {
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

                /* 将 B 站原版播放器铺满整个 iframe 视口，并用 Flex 约束视频区高度，防止底部控件栏被裁切 */
                #bilibili-player {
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

                #bilibili-player .bpx-player-container {
                    width: 100% !important;
                    height: 100% !important;
                    display: flex !important;
                    flex-direction: column !important;
                    box-shadow: none !important;
                }

                #bilibili-player .bpx-player-primary-area {
                    flex: 1 1 auto !important;
                    min-height: 0 !important;
                    height: 100% !important;
                    display: flex !important;
                    flex-direction: column !important;
                }

                #bilibili-player .bpx-player-video-area {
                    flex: 1 1 auto !important;
                    min-height: 0 !important;
                    height: auto !important;
                    position: relative !important;
                }

                #bilibili-player .bpx-player-sending-area {
                    flex: 0 0 auto !important;
                }

                /* 弹窗模式下隐藏冗余的宽屏/网页全屏切换按钮（保留画中画与真正全屏） */
                #bilibili-player .bpx-player-ctrl-wide,
                #bilibili-player .bpx-player-ctrl-web {
                    display: none !important;
                }
            `;

            const style = document.createElement('style');
            style.id = 'bili-modal-pure-player-style';
            style.textContent = css;
            (document.head || document.documentElement).appendChild(style);
        }
    }

    // -------------------------------------------------------------------------
    // 搜索页：菜单开关 + 后台预热保活 + 点击拦截 + 封面占位零跳变弹窗
    // -------------------------------------------------------------------------
    function initSearchModalMode() {
        const STORE_KEY_ENABLED = 'bili_demo_modal_player_enabled';
        let isEnabled = GM_getValue(STORE_KEY_ENABLED, true);
        let menuId = null;

        let modalBackdrop = null;
        let modalDialog = null;
        let modalTitleEl = null;
        let modalAuthorEl = null;
        let modalOpenOriginBtn = null;
        let modalExpandBtn = null;
        let modalLoadingEl = null;
        let modalCoverBgEl = null;
        let modalIframeWrap = null;
        let activeIframe = null;

        let isPrewarmReady = false;
        let prewarmStarted = false;
        let currentCleanUrl = '';
        let prevHtmlOverflow = '';
        let isExpanded = false;
        let currentReqId = 0;
        let loadingFallbackTimer = null;

        function registerMenu() {
            if (menuId !== null) {
                try {
                    GM_unregisterMenuCommand(menuId);
                } catch (e) {}
            }
            const label = isEnabled
                ? '🎬 弹窗原版播放：已开启（点击关闭）'
                : '🎬 弹窗原版播放：已关闭（点击开启）';
            menuId = GM_registerMenuCommand(label, () => {
                isEnabled = !isEnabled;
                GM_setValue(STORE_KEY_ENABLED, isEnabled);
                if (!isEnabled) {
                    closeModal();
                    destroyIframe();
                } else {
                    schedulePrewarm();
                }
                registerMenu();
                showToast(isEnabled ? '🎬 已开启搜索页弹窗播放' : '🔗 已关闭弹窗播放，恢复默认新标签打开');
            });
        }

        function injectSearchStyles() {
            if (document.getElementById('bili-modal-search-style')) return;
            const style = document.createElement('style');
            style.id = 'bili-modal-search-style';
            style.textContent = `
                dialog#bili-modal-backdrop {
                    position: fixed;
                    inset: 0;
                    margin: 0;
                    padding: 16px;
                    border: none;
                    max-width: none;
                    max-height: none;
                    width: 100vw;
                    height: 100vh;
                    background: transparent;
                    box-sizing: border-box;
                    overflow: hidden;
                    z-index: 2147483647;
                }
                /* 后台保活/预热态：保持真实弹窗尺寸但不展示、不拦截鼠标，确保 iframe 零移动且正常完成网页全屏渲染 */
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
                /* 去掉全屏 backdrop-filter 模糊，避免与 60fps 视频合成产生 GPU 掉帧 */
                dialog#bili-modal-backdrop::backdrop {
                    background: rgba(0, 0, 0, 0.82);
                }
                #bili-modal-dialog {
                    width: min(1200px, 92vw);
                    height: min(740px, 88vh);
                    background: #141518;
                    border-radius: 12px;
                    overflow: hidden;
                    display: flex;
                    flex-direction: column;
                    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
                    border: 1px solid rgba(255, 255, 255, 0.12);
                    transition: width 0.2s ease, height 0.2s ease, border-radius 0.2s ease;
                }
                #bili-modal-dialog.is-expanded {
                    width: 97vw;
                    height: 95vh;
                    border-radius: 8px;
                }
                #bili-modal-header {
                    height: 44px;
                    flex: 0 0 44px;
                    background: #18191c;
                    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 0 12px 0 16px;
                    gap: 12px;
                    user-select: none;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
                }
                .bili-modal-meta {
                    display: flex;
                    align-items: center;
                    gap: 10px;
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
                    flex-shrink: 0;
                    background: rgba(255, 255, 255, 0.07);
                    padding: 2px 8px;
                    border-radius: 999px;
                }
                #bili-modal-author:empty {
                    display: none;
                }
                .bili-modal-actions {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    flex-shrink: 0;
                }
                .bili-modal-btn {
                    appearance: none;
                    border: 1px solid rgba(255, 255, 255, 0.14);
                    background: rgba(255, 255, 255, 0.06);
                    color: #e3e5e7;
                    font-size: 12px;
                    height: 28px;
                    padding: 0 10px;
                    border-radius: 6px;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
                }
                .bili-modal-btn:hover {
                    background: rgba(255, 255, 255, 0.14);
                    border-color: rgba(255, 255, 255, 0.26);
                    color: #fff;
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
                #bili-modal-body {
                    position: relative;
                    flex: 1;
                    background: #000;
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
                /* 封面图模糊占位遮罩：遮蔽网页全屏与首帧加载过程，杜绝宽度跳变 */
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
                    transition: opacity 0.18s ease;
                }
                #bili-modal-loading.is-hidden {
                    opacity: 0;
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
                @keyframes biliModalSpin {
                    to { transform: rotate(360deg); }
                }
                #bili-modal-toast {
                    position: fixed;
                    left: 50%;
                    bottom: 32px;
                    transform: translateX(-50%) translateY(10px);
                    z-index: 2147483645;
                    background: rgba(24, 25, 28, 0.92);
                    color: #fff;
                    padding: 9px 16px;
                    border-radius: 8px;
                    font-size: 13px;
                    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
                    border: 1px solid rgba(255, 255, 255, 0.12);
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
                            <span id="bili-modal-author"></span>
                        </div>
                        <div class="bili-modal-actions">
                            <button type="button" class="bili-modal-btn" id="bili-modal-expand" title="切换大窗 / 默认尺寸">⛶ 放大</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-primary" id="bili-modal-open-origin" title="在新标签页打开完整详情页（含评论与简介）">↗ 原页打开</button>
                            <button type="button" class="bili-modal-btn bili-modal-btn-close" id="bili-modal-close" title="关闭弹窗 (Esc)">✕ 关闭</button>
                        </div>
                    </div>
                    <div id="bili-modal-body">
                        <div id="bili-modal-loading">
                            <div id="bili-modal-cover-bg"></div>
                            <div class="bili-modal-loading-fg">
                                <div class="bili-modal-spinner"></div>
                                <span>正在加载 B 站原版播放器...</span>
                            </div>
                        </div>
                        <div id="bili-modal-iframe-wrap"></div>
                    </div>
                </div>
            `;
            document.body.appendChild(modalBackdrop);

            modalDialog = modalBackdrop.querySelector('#bili-modal-dialog');
            modalTitleEl = modalBackdrop.querySelector('#bili-modal-title');
            modalAuthorEl = modalBackdrop.querySelector('#bili-modal-author');
            modalOpenOriginBtn = modalBackdrop.querySelector('#bili-modal-open-origin');
            modalExpandBtn = modalBackdrop.querySelector('#bili-modal-expand');
            modalLoadingEl = modalBackdrop.querySelector('#bili-modal-loading');
            modalCoverBgEl = modalBackdrop.querySelector('#bili-modal-cover-bg');
            modalIframeWrap = modalBackdrop.querySelector('#bili-modal-iframe-wrap');

            modalBackdrop.addEventListener('click', (e) => {
                if (e.target === modalBackdrop) closeModal();
            });
            modalBackdrop.addEventListener('cancel', (e) => {
                e.preventDefault();
                closeModal();
            });

            modalBackdrop.querySelector('#bili-modal-close').addEventListener('click', closeModal);

            modalExpandBtn.addEventListener('click', () => {
                isExpanded = !isExpanded;
                modalDialog.classList.toggle('is-expanded', isExpanded);
                modalExpandBtn.textContent = isExpanded ? '🗗 还原' : '⛶ 放大';
            });

            modalOpenOriginBtn.addEventListener('click', () => {
                if (!currentCleanUrl) return;
                const urlToOpen = currentCleanUrl;
                closeModal();
                window.open(urlToOpen, '_blank', 'noopener');
            });
        }

        function createPersistentIframe(initialUrl) {
            ensureModalDom();
            if (activeIframe) return activeIframe;

            const iframe = document.createElement('iframe');
            // 显式省略 allow-top-navigation，拦截 B 站视频页内置 frame-busting
            iframe.setAttribute(
                'sandbox',
                'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation'
            );
            iframe.src = initialUrl;
            iframe.setAttribute('allowfullscreen', 'true');
            iframe.setAttribute('allow', 'autoplay; fullscreen; picture-in-picture; encrypted-media');
            iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
            modalIframeWrap.appendChild(iframe);
            activeIframe = iframe;
            return iframe;
        }

        function destroyIframe() {
            clearTimeout(loadingFallbackTimer);
            isPrewarmReady = false;
            prewarmStarted = false;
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

        // 进搜索页后静默预热首个视频卡片，提速首次点击
        function findFirstVideoForPrewarm() {
            const anchors = document.querySelectorAll('.bili-video-card a[href*="/video/"], .video-list-item a[href*="/video/"]');
            for (let i = 0; i < anchors.length; i++) {
                const parsed = parseVideoHref(anchors[i].getAttribute('href'));
                if (parsed) return parsed;
            }
            return null;
        }

        function startPrewarmIfPossible() {
            if (!isEnabled || prewarmStarted || activeIframe || !document.body) return false;
            const first = findFirstVideoForPrewarm();
            if (!first) return false;

            prewarmStarted = true;
            const prewarmUrl = new URL(first.embedUrl);
            prewarmUrl.searchParams.set(PREWARM_QUERY_KEY, PREWARM_QUERY_VAL);
            createPersistentIframe(prewarmUrl.toString());
            return true;
        }

        function schedulePrewarm() {
            if (!isEnabled || prewarmStarted || activeIframe) return;
            const run = () => {
                if (startPrewarmIfPossible()) return;
                // 搜索页若仍在 SPA 渲染卡片，短暂监听直到第一张视频卡片出现
                const obs = new MutationObserver(() => {
                    if (startPrewarmIfPossible()) obs.disconnect();
                });
                if (document.body) {
                    obs.observe(document.body, { childList: true, subtree: true });
                    setTimeout(() => obs.disconnect(), 8000);
                }
            };
            const trigger = () => {
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(run, { timeout: 1200 });
                } else {
                    setTimeout(run, 800);
                }
            };
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', trigger, { once: true });
            } else {
                trigger();
            }
        }

        function pauseSearchPagePreviews() {
            try {
                document.querySelectorAll('video').forEach((v) => {
                    if (!v.paused) v.pause();
                });
            } catch (e) {}
        }

        function openModal({ vid, p, cleanUrl, embedUrl, title, author, cover }) {
            ensureModalDom();
            pauseSearchPagePreviews();

            const reqId = ++currentReqId;
            currentCleanUrl = cleanUrl;
            modalTitleEl.textContent = title || cleanUrl;
            modalTitleEl.title = title || cleanUrl;
            modalAuthorEl.textContent = author ? `UP: ${author}` : '';

            // 铺上当前卡片封面图作为平滑占位
            if (modalCoverBgEl) {
                modalCoverBgEl.style.backgroundImage = cover ? `url("${cover.replace(/"/g, '\\"')}")` : 'none';
            }
            modalLoadingEl.classList.remove('is-hidden');
            clearTimeout(loadingFallbackTimer);
            loadingFallbackTimer = setTimeout(() => {
                if (modalLoadingEl && currentReqId === reqId) {
                    modalLoadingEl.classList.add('is-hidden');
                }
            }, 3400);

            // 打开原生 <dialog> 进入 Top Layer（全程不移动 iframe DOM 节点）
            if (!modalBackdrop.open) {
                prevHtmlOverflow = document.documentElement.style.overflow;
                document.documentElement.style.overflow = 'hidden';
                modalBackdrop.classList.remove('is-prewarming');
                modalBackdrop.showModal();
            }

            // 复用已预热/常驻 iframe 走 SPA 无刷新切换；尚未预热完成则直接加载目标 embedUrl
            if (activeIframe && isPrewarmReady && activeIframe.contentWindow) {
                try {
                    activeIframe.contentWindow.postMessage(
                        {
                            type: 'BILI_MODAL_LOAD_VIDEO',
                            vid,
                            p: p || '',
                            embedUrl,
                            reqId
                        },
                        VIDEO_ORIGIN
                    );
                    return;
                } catch (e) {}
            }

            if (activeIframe) {
                // 预热 iframe 尚未就绪时直接切向目标视频（取消 prewarm 参数）
                activeIframe.src = embedUrl;
            } else {
                createPersistentIframe(embedUrl);
            }
        }

        function closeModal() {
            if (!modalBackdrop || !modalBackdrop.open) return;
            clearTimeout(loadingFallbackTimer);
            currentReqId++;

            // 通知常驻 iframe 立即暂停静音（保留实例不销毁，供下次秒切）
            if (activeIframe && activeIframe.contentWindow) {
                try {
                    activeIframe.contentWindow.postMessage({ type: 'BILI_MODAL_PAUSE' }, VIDEO_ORIGIN);
                } catch (e) {}
            }

            modalBackdrop.close();
            modalBackdrop.classList.add('is-prewarming');
            document.documentElement.style.overflow = prevHtmlOverflow;
            currentCleanUrl = '';
        }

        let toastTimer = null;
        function showToast(msg) {
            injectSearchStyles();
            let toast = document.getElementById('bili-modal-toast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'bili-modal-toast';
                document.body.appendChild(toast);
            }
            toast.textContent = msg;
            toast.classList.add('is-show');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => toast.classList.remove('is-show'), 2200);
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
            const cleanUrl = `${VIDEO_ORIGIN}/video/${vid}/`;
            const embedObj = new URL(cleanUrl);
            const p = urlObj.searchParams.get('p') || '';
            if (p) embedObj.searchParams.set('p', p);
            embedObj.searchParams.set(MODAL_QUERY_KEY, MODAL_QUERY_VAL);

            return {
                vid,
                p,
                cleanUrl: p ? `${cleanUrl}?p=${encodeURIComponent(p)}` : cleanUrl,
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
            const card = anchorEl.closest('.bili-video-card, .video-list-item, .bili-video-card__wrap');
            let title = '';
            let author = '';
            let cover = '';
            if (card) {
                const titleNode = card.querySelector('.bili-video-card__info--tit, h3[title]');
                title = (titleNode?.getAttribute('title') || titleNode?.textContent || '').trim();
                const authorNode = card.querySelector('.bili-video-card__info--author');
                author = (authorNode?.textContent || '').trim();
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
            return { title, author, cover };
        }

        // 捕获阶段拦截搜索页视频卡片左键点击
        document.addEventListener(
            'click',
            (e) => {
                if (!isEnabled) return;
                if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                if (modalBackdrop && modalBackdrop.contains(e.target)) return;

                const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
                if (!anchor) return;

                const parsed = parseVideoHref(anchor.getAttribute('href'));
                if (!parsed) return;

                const inCard = anchor.closest('.bili-video-card, .video-list-item, .bili-video-card__wrap, .video-list');
                if (!inCard) return;

                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();

                const { title, author, cover } = extractCardMeta(anchor);
                openModal({
                    vid: parsed.vid,
                    p: parsed.p,
                    cleanUrl: parsed.cleanUrl,
                    embedUrl: parsed.embedUrl,
                    title,
                    author,
                    cover
                });
            },
            true
        );

        // 父窗口按 Esc 关闭弹窗
        window.addEventListener(
            'keydown',
            (e) => {
                if (e.key === 'Escape' && modalBackdrop && modalBackdrop.open) {
                    e.preventDefault();
                    closeModal();
                }
            },
            true
        );

        // 监听来自视频页 iframe 的消息（预热就绪 / 首帧稳定就绪 / Esc 关闭）
        window.addEventListener('message', (e) => {
            if (e.origin !== VIDEO_ORIGIN || !e.data || typeof e.data !== 'object') return;
            if (e.data.type === 'BILI_MODAL_PREWARM_READY') {
                isPrewarmReady = true;
            } else if (e.data.type === 'BILI_MODAL_FRAME_READY') {
                isPrewarmReady = true;
                if (!e.data.reqId || e.data.reqId === currentReqId) {
                    clearTimeout(loadingFallbackTimer);
                    if (modalLoadingEl) modalLoadingEl.classList.add('is-hidden');
                }
                if (e.data.title && modalTitleEl && (!modalTitleEl.textContent || modalTitleEl.textContent.startsWith('http'))) {
                    modalTitleEl.textContent = e.data.title;
                    modalTitleEl.title = e.data.title;
                }
            } else if (e.data.type === 'BILI_MODAL_CLOSE') {
                closeModal();
            }
        });

        registerMenu();
        schedulePrewarm();
    }
})();
