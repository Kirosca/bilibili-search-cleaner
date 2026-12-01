import cleanerCss from './styles/cleaner.css?raw';
import { state, clearPurifiedMarks } from './core/state.js';
import {
  registerMenu,
  setMenuHandlers,
  applyDimmedState,
  applyFilterStickyState,
  applyEvaluationBadgeState,
  applyEvalScoreState,
  toggleSyntaxFilter,
} from './core/menu.js';
import { initNetworkHooks, scanInitialState } from './modules/network.js';
import {
  filterDOMElements,
  bindStickyObserver,
  resetConditions,
  initDomObserver,
  initSearchShortcut,
  setDomFilterHandlers,
} from './modules/domFilter.js';
import {
  setWaterfallHandlers,
  getMainListContainer,
  updateViewportPage,
  syncWaterfallLifecycle,
  initWaterfallListeners,
} from './modules/waterfall.js';
import {
  setQualityHandlers,
  injectQualityFilterRow,
  updateQualityFilterCounts,
  extractStatFromCard,
  computeQualityMetrics,
  getQualityQuadrant,
  renderBadgeColumn,
} from './modules/quality.js';

function bootstrap() {
  // 0. 窗口隔离：仅限顶层窗口（Top Window）执行
  if (window.self !== window.top) {
    return;
  }

  // 1. 注入全局样式
  const styleElement = document.createElement('style');
  styleElement.textContent = cleanerCss;
  (document.head || document.documentElement).appendChild(styleElement);

  // 2. 组装模块间依赖回调
  setMenuHandlers({
    filterDOMElements,
    bindStickyObserver,
    resetConditions,
    syncWaterfallLifecycle,
    updateQualityFilterCounts,
    updateViewportPage,
  });

  setDomFilterHandlers({
    extractStatFromCard,
    computeQualityMetrics,
    getQualityQuadrant,
    renderBadgeColumn,
    injectQualityFilterRow,
    updateQualityFilterCounts,
    syncWaterfallLifecycle,
    toggleSyntaxFilter,
  });

  setWaterfallHandlers({
    filterDOMElements,
    renderBadgeColumn,
    updateQualityFilterCounts,
    bindStickyObserver,
  });

  setQualityHandlers({
    filterDOMElements,
    syncWaterfallLifecycle,
    getMainListContainer,
  });

  // 3. 初始化菜单、全局状态、网络劫持与监听器
  registerMenu();
  applyDimmedState();
  applyFilterStickyState();
  applyEvaluationBadgeState();
  applyEvalScoreState();

  initNetworkHooks({
    filterDOMElements,
    onOfficialSearchMounted: syncWaterfallLifecycle,
  });

  initDomObserver();
  initSearchShortcut();
  initWaterfallListeners();

  const onReady = (reason) => {
    applyEvaluationBadgeState();
    applyEvalScoreState();
    if (scanInitialState()) {
      clearPurifiedMarks();
    }
    filterDOMElements();
    bindStickyObserver();
    syncWaterfallLifecycle(reason);
  };

  window.addEventListener('DOMContentLoaded', () => onReady('mount'));
  window.addEventListener('load', () => onReady('load'));

  console.log('[Bilibili 搜索净化] 3.1.1 (模块化架构) 已启动。');
}

bootstrap();
