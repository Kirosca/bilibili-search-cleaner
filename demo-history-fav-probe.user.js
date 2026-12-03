// ==UserScript==
// @name         [Demo] B站观看历史进度条验证
// @namespace    http://tampermonkey.net/
// @version      0.2.0
// @description  仅在 search.bilibili.com 的 /all 和 /video 页生效，验证获取 B 站观看记录的可行性、数据结构及封面进度条渲染效果
// @author       Kirosca
// @match        https://search.bilibili.com/all*
// @match        https://search.bilibili.com/video*
// @icon         https://www.bilibili.com/favicon.ico
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    if (window.self !== window.top) {
        return;
    }

    if (!/^\/(all|video)\/?$/.test(window.location.pathname)) {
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
                <strong style="color:#58a6ff;font-size:13px;">[Demo] 观看历史提速探测面板</strong>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <label style="font-size:11px;color:#8b949e;">ps:
                        <select id="demo-opt-ps" style="background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:4px;padding:2px 4px;font-size:11px;">
                            <option value="30">30</option>
                            <option value="50">50</option>
                            <option value="100" selected>100</option>
                        </select>
                    </label>
                    <label style="font-size:11px;color:#8b949e;">延时:
                        <select id="demo-opt-delay" style="background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:4px;padding:2px 4px;font-size:11px;">
                            <option value="0" selected>0ms</option>
                            <option value="30">30ms</option>
                            <option value="180">180ms</option>
                        </select>
                    </label>
                    <label style="font-size:11px;color:#8b949e;display:flex;align-items:center;gap:3px;cursor:pointer;">
                        <input id="demo-opt-idb" type="checkbox" checked>流水线写IDB
                    </label>
                    <button id="demo-btn-hist" style="cursor:pointer;background:#1f6feb;color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">开始测速抓取</button>
                    <button id="demo-btn-match" style="cursor:pointer;background:#238636;color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">刷新匹配</button>
                    <button id="demo-btn-close" style="cursor:pointer;background:#30363d;color:#e6edf3;border:none;border-radius:4px;padding:3px 8px;font-size:11px;">关闭</button>
                </div>
            </div>
            <div id="demo-probe-body" style="white-space:pre-wrap;word-break:break-all;">就绪：选择 ps / 延时 / 是否流水线写 IndexedDB 后，点击【开始测速抓取】。</div>
        `;
        document.body.appendChild(panel);
        panel.querySelector('#demo-btn-close').onclick = () => panel.remove();
        return panel;
    }

    // 4. 在有历史记录的卡片 mask 挂载进度条
    function markMatchedCards(historyMap) {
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

            const histItem = historyMap.get(key);
            if (!histItem) return;

            const cover = card.querySelector('.bili-video-card__cover, .v-img');
            const mask = card.querySelector('.bili-video-card__mask');
            const progressHost = mask || cover;
            if (progressHost) {
                const pctValue = histItem.progress === -1
                    ? '100%'
                    : (histItem.duration > 0
                        ? `${Math.min(100, Math.max(0, (histItem.progress / histItem.duration) * 100)).toFixed(1)}%`
                        : (histItem.progress > 0 ? '100%' : '0%'));

                if (getComputedStyle(progressHost).position === 'static') {
                    progressHost.style.position = 'relative';
                }
                const progressBar = document.createElement('div');
                progressBar.className = 'bili-cover-card__progress';
                progressBar.dataset.demoProbe = '1';
                progressBar.style.setProperty('--bili-cover-card-progress-value', pctValue);
                progressHost.appendChild(progressBar);
            }

            matchedList.push({
                bvid,
                watched: histItem.progress === -1 ? '已看完' : `进度 ${histItem.progress}s/${histItem.duration}s`
            });
        });

        return { totalCards: cards.length, matchedList };
    }

    // 5. 历史模块状态与按需触发逻辑
    const probeState = {
        mid: null,
        uname: '',
        historyMap: new Map(),
        histSummary: '尚未获取历史记录',
        histSample: null,
        isFetchingHistory: false,
        stopHistory: false
    };

    function renderPanelReport(bodyEl, extraMsg = '') {
        const { totalCards, matchedList } = markMatchedCards(probeState.historyMap);
        const lines = [];
        if (probeState.mid) {
            lines.push(`👤 当前账号: ${probeState.uname} (mid=${probeState.mid})`);
        }
        if (extraMsg) {
            lines.push(extraMsg);
        }
        lines.push(`\n[历史模块] ${probeState.histSummary}`);
        lines.push(`\n[当前页面匹配] 扫描卡片 ${totalCards} 张，命中 ${matchedList.length} 张`);
        if (matchedList.length > 0) {
            lines.push(JSON.stringify(matchedList, null, 2));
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

    let demoDbPromise = null;
    function openDemoDb() {
        if (demoDbPromise) return demoDbPromise;
        demoDbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open('bili_demo_probe_db', 1);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('items')) {
                    db.createObjectStore('items', { keyPath: 'bvid' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        return demoDbPromise;
    }

    async function writeDemoBatchAsync(records) {
        if (!records.length) return;
        const db = await openDemoDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['items'], 'readwrite');
            const store = tx.objectStore('items');
            for (const r of records) store.put(r);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    async function fetchHistory(bodyEl, btn, panel) {
        if (probeState.isFetchingHistory) {
            probeState.stopHistory = true;
            btn.disabled = true;
            btn.textContent = '正在停止...';
            return;
        }

        const ps = Number(panel.querySelector('#demo-opt-ps')?.value || 30);
        const delayMs = Number(panel.querySelector('#demo-opt-delay')?.value || 0);
        const usePipelineIdb = Boolean(panel.querySelector('#demo-opt-idb')?.checked);

        probeState.isFetchingHistory = true;
        probeState.stopHistory = false;
        const originalText = btn.textContent;
        btn.textContent = '停止拉取';
        btn.style.background = '#da3633';

        const nextHistMap = new Map();
        const pendingDbWrites = [];
        let historyRawSample = null;
        let firstPageCount = null;
        let max = 0;
        let viewAt = 0;
        let historyPages = 0;
        let totalRawItems = 0;
        let retryCount = 0;
        let hasMoreHistory = true;
        let stopReason = '';
        const t0 = performance.now();

        try {
            const ok = await ensureLogin(bodyEl);
            if (!ok) return;

            while (hasMoreHistory && !probeState.stopHistory) {
                const histUrl = `https://api.bilibili.com/x/web-interface/history/cursor?ps=${ps}&type=archive&max=${max}&view_at=${viewAt}`;
                let histRes = null;
                let attempt = 0;
                while (attempt < 3) {
                    try {
                        histRes = await fetchJson(histUrl);
                        if (histRes && histRes.code === 0) break;
                        throw new Error(`API code=${histRes?.code}, msg=${histRes?.message}`);
                    } catch (reqErr) {
                        attempt++;
                        if (attempt >= 3 || probeState.stopHistory) {
                            throw reqErr;
                        }
                        retryCount++;
                        await sleep(600 * attempt);
                    }
                }

                if (historyPages === 0) {
                    console.log(`[Demo] 历史记录第1页原始返回 (ps=${ps}):`, histRes);
                }
                const list = histRes.data?.list || [];
                const cursor = histRes.data?.cursor;
                if (firstPageCount === null) {
                    firstPageCount = list.length;
                }
                if (!historyRawSample && list.length > 0) {
                    historyRawSample = list.slice(0, 2);
                }
                totalRawItems += list.length;
                const batchRecords = [];
                for (const item of list) {
                    const bvid = item.history?.bvid;
                    if (!bvid) continue;
                    const k = bvid.toLowerCase();
                    if (!nextHistMap.has(k)) {
                        const entry = {
                            title: item.title,
                            progress: item.progress,
                            duration: item.duration,
                            view_at: item.view_at
                        };
                        nextHistMap.set(k, entry);
                        batchRecords.push({ bvid: k, ...entry });
                    }
                }
                if (usePipelineIdb && batchRecords.length > 0) {
                    // 流水线并行：不 await 写盘完成，直接继续发下一页网络请求
                    pendingDbWrites.push(writeDemoBatchAsync(batchRecords));
                }
                historyPages++;

                const earliestText = viewAt > 0
                    ? new Date(viewAt * 1000).toLocaleString()
                    : (list.length > 0 ? new Date(list[list.length - 1].view_at * 1000).toLocaleString() : '-');
                bodyEl.textContent = `⏳ 测速抓取中 [ps=${ps}, delay=${delayMs}ms, IDB流水线=${usePipelineIdb ? '开' : '关'}]\n第 ${historyPages} 页，第1页实际返回 ${firstPageCount} 条，累计 ${totalRawItems} 条（去重 ${nextHistMap.size} 个，重试 ${retryCount} 次）\n当前游标时间: ${earliestText}`;

                if (!cursor || cursor.max === 0 || list.length === 0) {
                    hasMoreHistory = false;
                } else if (cursor.max === max && cursor.view_at === viewAt) {
                    stopReason = '游标未推进，提前结束';
                    hasMoreHistory = false;
                } else {
                    max = cursor.max;
                    viewAt = cursor.view_at;
                    if (delayMs > 0) {
                        await sleep(delayMs);
                    }
                }
            }

            if (probeState.stopHistory) {
                stopReason = '用户手动停止';
            }

            const tFlushStart = performance.now();
            if (pendingDbWrites.length > 0) {
                await Promise.all(pendingDbWrites);
            }
            const flushCost = Math.round(performance.now() - tFlushStart);

            probeState.historyMap = nextHistMap;
            probeState.histSample = historyRawSample;
            const cost = Math.round(performance.now() - t0);
            const avgPageMs = historyPages > 0 ? Math.round(cost / historyPages) : 0;
            const reasonNote = stopReason ? `，停止原因: ${stopReason}` : '，已到达云端历史终点';
            probeState.histSummary = `✅ [ps=${ps}→实际首屏${firstPageCount}条, delay=${delayMs}ms, IDB流水线=${usePipelineIdb ? '开' : '关'}] 共 ${historyPages} 页 / ${totalRawItems} 条（去重 ${nextHistMap.size}，总耗时 ${cost}ms，均页 ${avgPageMs}ms，收尾落盘 ${flushCost}ms，重试 ${retryCount} 次${reasonNote}）`;
            renderPanelReport(bodyEl);
        } catch (err) {
            if (pendingDbWrites.length > 0) {
                try { await Promise.allSettled(pendingDbWrites); } catch (e) {}
            }
            if (nextHistMap.size > 0) {
                probeState.historyMap = nextHistMap;
                probeState.histSample = historyRawSample;
            }
            probeState.histSummary = `⚠️ 中途异常 (${err.message})，已保留前 ${historyPages} 页共 ${nextHistMap.size} 个视频（重试 ${retryCount} 次）`;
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

    // 6. 监听新视频卡片渲染（如瀑布流翻页/切换筛选），自动匹配已拉取的历史记录
    function observeNewVideoCards(bodyEl) {
        let rafId = null;

        const hasNewVideoCard = (mutations) => {
            for (const m of mutations) {
                if (!m.addedNodes || m.addedNodes.length === 0) continue;
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (
                        node.id === 'bili-demo-probe-panel' ||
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
            if (probeState.historyMap.size === 0) return;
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
        const btnHist = panel.querySelector('#demo-btn-hist');
        const btnMatch = panel.querySelector('#demo-btn-match');

        btnHist.onclick = () => fetchHistory(bodyEl, btnHist, panel);
        btnMatch.onclick = () => renderPanelReport(bodyEl, '🔄 已重新匹配当前页面 DOM');
        observeNewVideoCards(bodyEl);
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
