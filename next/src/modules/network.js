import {
  state,
  targetWindow,
  videoTagMap,
  videoStatMap,
  setBoundedMap,
  internalFetchSignals,
  clearPurifiedMarks,
} from '../core/state.js';
import { cleanText } from '../core/text.js';
import { getCleanApiKeyword } from './syntax.js';
import { getWbiKeys, signWbi } from './wbi.js';

/**
 * 物理剔除数据列表中的商业推广与广告卡片，并提取存储标签字典及量化数据
 */
export function cleanAdsOnly(list) {
  if (!Array.isArray(list)) return list;

  return list.filter((v) => {
    if (!v || typeof v !== 'object') return true;

    const tagText = [v.tag, v.keywords, v.tags, v.typename].filter(Boolean).join(',');
    const rawTags = cleanText(tagText);

    if (v.bvid) setBoundedMap(videoTagMap, String(v.bvid).toLowerCase(), rawTags);
    if (v.aid) {
      setBoundedMap(videoTagMap, String(v.aid), rawTags);
      setBoundedMap(videoTagMap, 'av' + v.aid, rawTags);
    }
    if (v.id) setBoundedMap(videoTagMap, String(v.id).toLowerCase(), rawTags);
    if (v.season_id) setBoundedMap(videoTagMap, String(v.season_id).toLowerCase(), rawTags);
    if (v.roomid) setBoundedMap(videoTagMap, String(v.roomid), rawTags);

    if ((v.bvid || v.aid || v.id) && v.type !== 'live_room' && !v.roomid) {
      const stat = {
        play: Number(v.play) || 0,
        like: Number(v.like) || 0,
        favorites: Number(v.favorites) || 0,
        danmaku: Number(v.danmaku !== undefined ? v.danmaku : v.video_review) || 0,
        duration: v.duration,
        review: Number(v.review) || 0,
        pubdate: Number(v.pubdate) || 0,
        typename: v.typename ? String(v.typename).trim() : '',
      };
      if (v.bvid) setBoundedMap(videoStatMap, String(v.bvid).toLowerCase(), stat);
      if (v.aid) setBoundedMap(videoStatMap, String(v.aid), stat);
      if (v.id) setBoundedMap(videoStatMap, String(v.id), stat);
    }

    if (v.is_ad_loc || v.is_promoted || v.goto === 'ad' || v.type === 'ad') return false;

    return true;
  });
}

/**
 * 首屏 SSR 初始状态补偿读取（适配现代 Vite + Pinia 架构与旧版 __INITIAL_STATE__）
 */
export function scanInitialState() {
  let hasData = false;
  try {
    const pinia = targetWindow.__pinia;
    if (pinia) {
      const allRes = pinia.searchResponse?.searchAllResponse?.result;
      if (Array.isArray(allRes)) {
        for (const cat of allRes) {
          if (cat.data && Array.isArray(cat.data)) {
            cleanAdsOnly(cat.data);
            hasData = true;
          }
        }
      }

      const typeRes = pinia.searchTypeResponse?.searchTypeResponse?.result;
      if (Array.isArray(typeRes)) {
        cleanAdsOnly(typeRes);
        hasData = true;
      }
    }

    const initState = targetWindow.__INITIAL_STATE__;
    if (initState?.flow?.data && Array.isArray(initState.flow.data)) {
      cleanAdsOnly(initState.flow.data);
      hasData = true;
    } else if (initState?.result && Array.isArray(initState.result)) {
      cleanAdsOnly(initState.result);
      hasData = true;
    }
  } catch {}
  return hasData;
}

/**
 * 初始化首屏轮询与全局 fetch 拦截钩子
 */
export function initNetworkHooks({ filterDOMElements, onOfficialSearchMounted }) {
  scanInitialState();

  let initPollCount = 0;
  const initPollTimer = setInterval(() => {
    initPollCount++;
    if (scanInitialState() || initPollCount >= 20) {
      clearInterval(initPollTimer);
      clearPurifiedMarks();
      filterDOMElements();
    }
  }, 80);

  const originFetch = targetWindow.fetch;
  targetWindow.fetch = async function (...args) {
    let urlStr = '';
    if (typeof args[0] === 'string') {
      urlStr = args[0];
    } else if (args[0] && typeof args[0] === 'object') {
      urlStr = args[0].url || '';
    }

    const isInternalReq = Boolean(
      (args[1] && args[1].signal && internalFetchSignals.has(args[1].signal)) ||
        (args[0] && typeof args[0] === 'object' && args[0].signal && internalFetchSignals.has(args[0].signal))
    );
    const isSearchReq =
      urlStr.includes('/wbi/search') || urlStr.includes('/search/type') || urlStr.includes('/search/all');

    if (isSearchReq && state.isSyntaxFilter && !isInternalReq) {
      const apiKeyword = getCleanApiKeyword();
      if (apiKeyword) {
        try {
          const urlObj = new URL(urlStr, window.location.origin);
          if (urlObj.searchParams.has('keyword') && urlObj.searchParams.get('keyword') !== apiKeyword) {
            const isWbiSigned = urlStr.includes('/wbi/') || urlObj.searchParams.has('w_rid');
            let nextUrlStr = '';
            if (isWbiSigned) {
              const keys = await getWbiKeys();
              if (keys) {
                const paramsObj = {};
                urlObj.searchParams.forEach((v, k) => {
                  if (k !== 'w_rid' && k !== 'wts') {
                    paramsObj[k] = v;
                  }
                });
                paramsObj.keyword = apiKeyword;
                const signedQs = signWbi(paramsObj, keys.img_key, keys.sub_key, keys.mixin_key);
                nextUrlStr = `${urlObj.origin}${urlObj.pathname}?${signedQs}`;
              }
            } else {
              urlObj.searchParams.set('keyword', apiKeyword);
              nextUrlStr = urlObj.toString();
            }
            if (nextUrlStr) {
              if (typeof args[0] === 'string') {
                args[0] = nextUrlStr;
              } else if (args[0] && typeof args[0] === 'object') {
                args[0] = new Request(nextUrlStr, args[0]);
              }
            }
          }
        } catch {}
      }
    }

    const response = await originFetch.apply(this, args);
    if (!isSearchReq) return response;

    try {
      const clone = response.clone();
      const data = await clone.json();
      if (data?.data?.result) {
        let hasAdRemoved = false;
        if (Array.isArray(data.data.result)) {
          const isCategorizedResult = data.data.result.some(
            (cat) => cat && typeof cat === 'object' && Array.isArray(cat.data)
          );
          if (isCategorizedResult) {
            for (const cat of data.data.result) {
              if (
                cat &&
                Array.isArray(cat.data) &&
                (cat.result_type === 'video' || cat.result_type === 'live_room' || !cat.result_type)
              ) {
                const beforeLen = cat.data.length;
                cat.data = cleanAdsOnly(cat.data);
                if (Array.isArray(cat.data) && cat.data.length !== beforeLen) {
                  hasAdRemoved = true;
                }
              }
            }
          } else {
            const beforeLen = data.data.result.length;
            data.data.result = cleanAdsOnly(data.data.result);
            if (Array.isArray(data.data.result) && data.data.result.length !== beforeLen) {
              hasAdRemoved = true;
            }
          }
        }

        if (!state.isPaging) {
          setTimeout(() => {
            clearPurifiedMarks();
            filterDOMElements();
          }, 50);
        }

        if (!state.isInternalPaging && !state.isPaging) {
          setTimeout(() => {
            if (typeof onOfficialSearchMounted === 'function') {
              onOfficialSearchMounted('official-search');
            }
          }, 120);
        }

        if (!hasAdRemoved) {
          return response;
        }

        return new Response(JSON.stringify(data), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
    } catch {}

    return response;
  };
}
