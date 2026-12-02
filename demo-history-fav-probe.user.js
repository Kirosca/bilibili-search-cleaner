// ==UserScript==
// @name         [Demo] B站观看历史与收藏获取验证
// @namespace    http://tampermonkey.net/
// @version      0.1.0
// @description  在 search.bilibili.com 下生效，验证获取 B 站观看记录与收藏夹数据的可行性、数据结构及当前页匹配效果
// @author       Kirosca
// @match        https://search.bilibili.com/*
// @icon         https://www.bilibili.com/favicon.ico
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    if (window.self !== window.top) {
        return;
    }

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    async function fetchJson(apiUrl) {
        const res = await fetch(apiUrl, {
            method: 'GET',
            credentials: 'include',
            headers: { Accept: 'application/json' }
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} (${apiUrl})`);
        }
        return res.json();
    }

    // 2. 注入样式：mask 圆角裁剪 + 历史记录底部进度条
    function injectDemoStyles() {
        if (document.getElementById('bili-demo-probe-style')) return;
        const style = document.createElement('style');
        style.id = 'bili-demo-probe-style';
        style.textContent = `
            .bili-video-card .bili-video-card__mask {
                overflow: hidden;
                border-radius: 6px;
            }
            .bili-cover-card__progress {
                position: absolute;
                bottom: 0;
                left: 0;
                right: 0;
                z-index: 50;
                height: 3px;
                pointer-events: none;
                background-color: rgba(0, 0, 0, .5);
                transition: opacity .2s linear .2s;
            }
            .bili-cover-card__progress::after {
                content: "";
                position: absolute;
                top: 0;
                left: 0;
                width: var(--bili-cover-card-progress-value, 0%);
                height: 100%;
                background-color: var(--brand_pink, #ff6699);
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    // 3. 创建右下角悬浮调试面板
    function createPanel() {
        const panel = document.createElement('div');
        panel.id = 'bili-demo-probe-panel';
        panel.style.cssText = [
            'position: fixed',
            'right: 16px',
            'bottom: 16px',
            'width: 440px',
            'max-height: 78vh',
            'overflow: auto',
            'z-index: 99999',
            'background: rgba(20, 22, 28, 0.94)',
            'color: #e6edf3',
            'border: 1px solid #30363d',
            'border-radius: 10px',
            'padding: 12px 14px',
            'font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            'font-size: 12px',
            'line-height: 1.5',
            'box-shadow: 0 10px 30px rgba(0,0,0,0.45)'
        ].join(';');

        panel.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;border-bottom:1px solid #30363d;padding-bottom:6px;gap:8px;flex-wrap:wrap;">
                <strong style="color:#58a6ff;font-size:13px;">[Demo] 历史记录 & 收藏探测面板</strong>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button id="demo-btn-fav" style="cursor:pointer;background:#b08800;color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">获取收藏</button>
                    <button id="demo-btn-hist" style="cursor:pointer;background:#1f6feb;color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">获取历史记录</button>
                    <button id="demo-btn-match" style="cursor:pointer;background:#238636;color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">刷新匹配</button>
                    <button id="demo-btn-close" style="cursor:pointer;background:#30363d;color:#e6edf3;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">关闭</button>
                </div>
            </div>
            <div id="demo-probe-body" style="white-space:pre-wrap;word-break:break-all;">就绪：请点击上方【获取收藏】或【获取历史记录】手动触发。</div>
        `;
        document.body.appendChild(panel);
        panel.querySelector('#demo-btn-close').onclick = () => panel.remove();
        return panel;
    }

    // 4. 在匹配的卡片封面右上角贴临时标签，并在有历史记录的 mask 挂载进度条
    function markMatchedCards(favMap, historyMap) {
        document.querySelectorAll('.demo-probe-badge').forEach((el) => el.remove());
        document.querySelectorAll('.bili-cover-card__progress[data-demo-probe="1"]').forEach((el) => el.remove());

        const cards = document.querySelectorAll('.bili-video-card');
        const matchedList = [];

        cards.forEach((card) => {
            const link = card.querySelector('a[href*="/video/BV"]');
            if (!link) return;
            const match = link.href.match(/\/video\/(BV[0-9A-Za-z]+)/i);
            if (!match) return;
            const bvid = match[1];
            const key = bvid.toLowerCase();

            const favFolders = favMap.get(key);
            const histItem = historyMap.get(key);

            if (!favFolders && !histItem) return;

            const cover = card.querySelector('.bili-video-card__cover, .v-img');
            const mask = card.querySelector('.bili-video-card__mask');
            if (cover) {
                if (histItem) {
                    const pctValue = histItem.progress === -1
                        ? '100%'
                        : (histItem.duration > 0
                            ? `${Math.min(100, Math.max(0, (histItem.progress / histItem.duration) * 100)).toFixed(1)}%`
                            : (histItem.progress > 0 ? '100%' : '0%'));

                    const progressHost = mask || cover;
                    if (getComputedStyle(progressHost).position === 'static') {
                        progressHost.style.position = 'relative';
                    }
                    const progressBar = document.createElement('div');
                    progressBar.className = 'bili-cover-card__progress';
                    progressBar.dataset.demoProbe = '1';
                    progressBar.style.setProperty('--bili-cover-card-progress-value', pctValue);
                    progressHost.appendChild(progressBar);
                }
                if (favFolders) {
                    if (getComputedStyle(cover).position === 'static') {
                        cover.style.position = 'relative';
                    }
                    const badge = document.createElement('div');
                    badge.className = 'demo-probe-badge';
                    badge.style.cssText = [
                        'position: absolute',
                        'top: 6px',
                        'right: 6px',
                        'z-index: 20',
                        'display: flex',
                        'gap: 4px',
                        'pointer-events: none'
                    ].join(';');
                    const tag = document.createElement('span');
                    tag.textContent = `已藏(${favFolders.length})`;
                    tag.style.cssText = 'background:rgba(210,153,34,0.92);color:#fff;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;';
                    badge.appendChild(tag);
                    cover.appendChild(badge);
                }
            }

            matchedList.push({
                bvid,
                watched: histItem ? (histItem.progress === -1 ? '已看完' : `进度 ${histItem.progress}s/${histItem.duration}s`) : '否',
                favFolders: favFolders ? favFolders.join(', ') : '否'
            });
        });

        return { totalCards: cards.length, matchedList };
    }

    // 5. 独立模块状态与按需触发逻辑
    const probeState = {
        mid: null,
        uname: '',
        favMap: new Map(),
        historyMap: new Map(),
        favSummary: '尚未获取收藏',
        histSummary: '尚未获取历史记录',
        favSample: null,
        histSample: null
    };

    function renderPanelReport(bodyEl, extraMsg = '') {
        const { totalCards, matchedList } = markMatchedCards(probeState.favMap, probeState.historyMap);
        const lines = [];
        if (probeState.mid) {
            lines.push(`👤 当前账号: ${probeState.uname} (mid=${probeState.mid})`);
        }
        if (extraMsg) {
            lines.push(extraMsg);
        }
        lines.push(`\n[收藏模块] ${probeState.favSummary}`);
        lines.push(`[历史模块] ${probeState.histSummary}`);
        lines.push(`\n[当前页面匹配] 扫描卡片 ${totalCards} 张，命中 ${matchedList.length} 张`);
        if (matchedList.length > 0) {
            lines.push(JSON.stringify(matchedList, null, 2));
        }
        if (probeState.favSample) {
            lines.push('\n--- 收藏 ID 样本 (fav/resource/ids) ---');
            lines.push(JSON.stringify(probeState.favSample, null, 2));
        }
        if (probeState.histSample) {
            lines.push('\n--- 历史记录样本 (history/cursor) ---');
            lines.push(JSON.stringify(probeState.histSample, null, 2));
        }
        bodyEl.textContent = lines.join('\n');
    }

    async function ensureLogin(bodyEl) {
        if (probeState.mid) return true;
        bodyEl.textContent = '正在检查登录态 (/x/web-interface/nav)...';
        const navRes = await fetchJson('https://api.bilibili.com/x/web-interface/nav');
        console.log('[Demo] nav 原始返回:', navRes);
        if (navRes.code !== 0 || !navRes.data?.isLogin) {
            bodyEl.textContent = `❌ 未登录或接口异常: code=${navRes.code}, message=${navRes.message}`;
            return false;
        }
        probeState.mid = navRes.data.mid;
        probeState.uname = navRes.data.uname;
        return true;
    }

    async function fetchFavorites(bodyEl, btn) {
        btn.disabled = true;
        try {
            const ok = await ensureLogin(bodyEl);
            if (!ok) return;

            const t0 = performance.now();
            bodyEl.textContent = '⏳ 正在获取自建收藏夹列表与收藏 ID...';
            const folderRes = await fetchJson(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${probeState.mid}`);
            console.log('[Demo] 收藏夹列表原始返回:', folderRes);

            const folders = folderRes.data?.list || [];
            const nextFavMap = new Map();
            let favRawSample = null;
            let totalFavItems = 0;

            for (let i = 0; i < folders.length; i++) {
                const f = folders[i];
                if (f.media_count === 0) continue;
                const idsRes = await fetchJson(`https://api.bilibili.com/x/v3/fav/resource/ids?media_id=${f.id}`);
                if (i === 0) {
                    console.log(`[Demo] 收藏夹 "${f.title}" ids 原始返回:`, idsRes);
                }
                const list = idsRes.data || [];
                totalFavItems += list.length;
                if (!favRawSample && list.length > 0) {
                    favRawSample = list.slice(0, 2);
                }
                for (const item of list) {
                    if (!item.bvid) continue;
                    const k = item.bvid.toLowerCase();
                    if (!nextFavMap.has(k)) nextFavMap.set(k, []);
                    nextFavMap.get(k).push(f.title);
                }
                await sleep(120);
            }

            probeState.favMap = nextFavMap;
            probeState.favSample = favRawSample;
            probeState.favSummary = `✅ 收藏夹 ${folders.length} 个，拉取 ${totalFavItems} 条（去重 ${nextFavMap.size} 个，耗时 ${Math.round(performance.now() - t0)}ms）`;
            renderPanelReport(bodyEl);
        } catch (err) {
            probeState.favSummary = `❌ 获取失败: ${err.message}`;
            renderPanelReport(bodyEl);
            console.error('[Demo] Favorites Error:', err);
        } finally {
            btn.disabled = false;
        }
    }

    async function fetchHistory(bodyEl, btn) {
        if (probeState.isFetchingHistory) {
            probeState.stopHistory = true;
            btn.disabled = true;
            btn.textContent = '正在停止...';
            return;
        }

        probeState.isFetchingHistory = true;
        probeState.stopHistory = false;
        const originalText = btn.textContent;
        btn.textContent = '停止拉取';
        btn.style.background = '#da3633';

        const nextHistMap = new Map();
        let historyRawSample = null;
        let max = 0;
        let viewAt = 0;
        let historyPages = 0;
        let totalRawItems = 0;
        let hasMoreHistory = true;
        let stopReason = '';
        const t0 = performance.now();

        try {
            const ok = await ensureLogin(bodyEl);
            if (!ok) return;

            while (hasMoreHistory && !probeState.stopHistory) {
                const histUrl = `https://api.bilibili.com/x/web-interface/history/cursor?ps=30&type=archive&max=${max}&view_at=${viewAt}`;
                const histRes = await fetchJson(histUrl);
                if (historyPages === 0) {
                    console.log('[Demo] 历史记录第1页原始返回:', histRes);
                }
                if (histRes.code !== 0) {
                    stopReason = `第 ${historyPages + 1} 页接口返回异常 (code=${histRes.code}, msg=${histRes.message})`;
                    break;
                }
                const list = histRes.data?.list || [];
                const cursor = histRes.data?.cursor;
                if (!historyRawSample && list.length > 0) {
                    historyRawSample = list.slice(0, 2);
                }
                totalRawItems += list.length;
                for (const item of list) {
                    const bvid = item.history?.bvid;
                    if (!bvid) continue;
                    const k = bvid.toLowerCase();
                    if (!nextHistMap.has(k)) {
                        nextHistMap.set(k, {
                            title: item.title,
                            progress: item.progress,
                            duration: item.duration,
                            view_at: item.view_at
                        });
                    }
                }
                historyPages++;

                const earliestText = viewAt > 0
                    ? new Date(viewAt * 1000).toLocaleString()
                    : (list.length > 0 ? new Date(list[list.length - 1].view_at * 1000).toLocaleString() : '-');
                bodyEl.textContent = `⏳ 正在拉取全部历史记录：第 ${historyPages} 页，累计 ${totalRawItems} 条（去重 ${nextHistMap.size} 个）\n当前游标时间: ${earliestText}\n（可点击【停止拉取】随时中止并保留已获取数据）`;

                if (!cursor || cursor.max === 0 || list.length === 0) {
                    hasMoreHistory = false;
                } else if (cursor.max === max && cursor.view_at === viewAt) {
                    stopReason = '游标未推进，提前结束';
                    hasMoreHistory = false;
                } else {
                    max = cursor.max;
                    viewAt = cursor.view_at;
                    await sleep(180);
                }
            }

            if (probeState.stopHistory) {
                stopReason = '用户手动停止';
            }

            probeState.historyMap = nextHistMap;
            probeState.histSample = historyRawSample;
            const cost = Math.round(performance.now() - t0);
            const reasonNote = stopReason ? `，停止原因: ${stopReason}` : '，已到达云端历史终点';
            probeState.histSummary = `✅ 共拉取 ${historyPages} 页 / ${totalRawItems} 条（去重 ${nextHistMap.size} 个视频，耗时 ${cost}ms${reasonNote}）`;
            renderPanelReport(bodyEl);
        } catch (err) {
            if (nextHistMap.size > 0) {
                probeState.historyMap = nextHistMap;
                probeState.histSample = historyRawSample;
            }
            probeState.histSummary = `⚠️ 中途异常 (${err.message})，已保留前 ${historyPages} 页共 ${nextHistMap.size} 个视频`;
            renderPanelReport(bodyEl);
            console.error('[Demo] History Error:', err);
        } finally {
            probeState.isFetchingHistory = false;
            probeState.stopHistory = false;
            btn.disabled = false;
            btn.textContent = originalText;
            btn.style.background = '#1f6feb';
        }
    }

    // 6. 监听新视频卡片渲染（如瀑布流翻页/切换筛选），自动匹配已拉取的历史记录与收藏
    function observeNewVideoCards(bodyEl) {
        let rafId = null;

        const hasNewVideoCard = (mutations) => {
            for (const m of mutations) {
                if (!m.addedNodes || m.addedNodes.length === 0) continue;
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (
                        node.id === 'bili-demo-probe-panel' ||
                        node.classList?.contains('demo-probe-badge') ||
                        node.dataset?.demoProbe === '1'
                    ) {
                        continue;
                    }
                    if (
                        node.matches?.('.bili-video-card') ||
                        node.querySelector?.('.bili-video-card')
                    ) {
                        return true;
                    }
                }
            }
            return false;
        };

        const observer = new MutationObserver((mutations) => {
            if (probeState.historyMap.size === 0 && probeState.favMap.size === 0) return;
            if (!hasNewVideoCard(mutations)) return;
            if (rafId) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                renderPanelReport(bodyEl, '🔄 检测到新视频卡片，已自动更新匹配');
            });
        });

        observer.observe(document.body, { childList: true, subtree: true });
    }

    function init() {
        injectDemoStyles();
        const panel = createPanel();
        const bodyEl = panel.querySelector('#demo-probe-body');
        const btnFav = panel.querySelector('#demo-btn-fav');
        const btnHist = panel.querySelector('#demo-btn-hist');
        const btnMatch = panel.querySelector('#demo-btn-match');

        btnFav.onclick = () => fetchFavorites(bodyEl, btnFav);
        btnHist.onclick = () => fetchHistory(bodyEl, btnHist);
        btnMatch.onclick = () => renderPanelReport(bodyEl, '🔄 已重新匹配当前页面 DOM');
        observeNewVideoCards(bodyEl);
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
