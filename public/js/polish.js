/* =============================================================================
 * 移动端体验优化层（polish.js）
 * -----------------------------------------------------------------------------
 * 只负责几件 CSS 自己做不好的事（样式规则都在 css/app-polish.css）：
 *   1. 一次性入场动效：曲库侧栏 / 单词本「打开」时给列表加一个短暂的 class，
 *      让列表项逐条滑入，随后移除。
 *   2. 分段按钮的滑动指示块（Rubber Segment）：一块「胶囊」在选项之间弹性滑动，
 *      移动时略作拉伸。位置需要读取布局，所以用 JS 同步。
 *   3. 滑块的已填充比例（--p）、字体缩放滑块的百分比读数、进度条拖动时的时间气泡。
 *
 * 为什么入场动效不用纯 CSS（body.sidebar-open .lib-item { animation }）：
 *   曲库在筛选时会整体重渲染，若选择器一直匹配，每敲一个字都会重播入场动画。
 *   这里只在「关闭 → 打开」的状态变化瞬间触发一次，筛选重渲染不会重播。
 *
 * 无依赖、非模块脚本，defer 加载；放在 css/app-polish.css 一起交付。
 * 过渡 / 动画全部写在 CSS 里，并由 CSS 按「减弱动态效果」决定是否生效。
 * ========================================================================== */
(function () {
  'use strict';
  if (document.body === null) return;

  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    // 动效是否关闭：系统「减弱动态效果」，或设置里关掉「界面动效」（<html class="motion-off">）
    function motionOff() {
      return reduced || document.documentElement.classList.contains('motion-off');
    }
  var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };

  /* ---------------------------------------------------------------- 1. 入场 */
  function flash(listSelector, cls) {
    var list = document.querySelector(listSelector);
    if (!list) return;
    list.classList.remove(cls);
    void list.offsetWidth; // 强制重排：若上一次的 class 还没被定时器移除，也能重新触发动画
    list.classList.add(cls);
    clearTimeout(list._jplsEnterTimer);
    list._jplsEnterTimer = setTimeout(function () { list.classList.remove(cls); }, 900);
  }

  var sidebarOpen = document.body.classList.contains('sidebar-open');
  var app = document.body.getAttribute('data-app');
  new MutationObserver(function () {
    var nowOpen = document.body.classList.contains('sidebar-open');
    if (nowOpen && !sidebarOpen) flash('.lib-list', 'lib-enter');
    sidebarOpen = nowOpen;
    var nowApp = document.body.getAttribute('data-app');
    if (nowApp === 'vocab' && app !== 'vocab') flash('.vb-list', 'vb-enter');
    app = nowApp;
  }).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-app'] });

  /* ------------------------------------------------- 2. 分段按钮滑动指示块 */
  function activeItem(seg) {
    var btn = seg.querySelector(':scope > button.active');
    if (btn) return btn;
    var input = seg.querySelector(':scope > label > input:checked');
    return input ? input.parentElement.querySelector('span') : null;
  }

  function syncSeg(seg) {
    var thumb = seg._jplsThumb;
    var item = activeItem(seg);
    if (!thumb || !item || seg.offsetParent === null || !item.offsetWidth) {
      if (thumb) thumb.style.opacity = '0';
      seg._jplsHidden = true;
      return;
    }
    // 沿 offsetParent 累加，避免弹层缩放动画影响坐标；span 的 offsetParent 是 label。
    var x = 0, y = 0, node = item;
    while (node && node !== seg) {
      x += node.offsetLeft;
      y += node.offsetTop;
      node = node.offsetParent;
    }
    var first = seg._jplsX === undefined || seg._jplsHidden;
    var changed = !first && seg._jplsItem !== item;
    var dir = x < seg._jplsX ? -1 : 1;
    if (first) {
      thumb.classList.remove('is-moving', 'from-right', 'from-left');
      thumb.classList.add('no-anim');
    }
    thumb.style.opacity = '1';
        // 只让 translate 参与过渡；宽高即时写入，不做 width/height 动画
    thumb.style.width = item.offsetWidth + 'px';
    thumb.style.height = item.offsetHeight + 'px';
        thumb.style.translate = x + 'px ' + y + 'px';
    if (first) { void thumb.offsetWidth; thumb.classList.remove('no-anim'); }
        if (changed && !motionOff() && !seg.classList.contains('app-tabs')) {
      thumb.classList.remove('is-moving', 'from-right', 'from-left');
      void thumb.offsetWidth;
      thumb.classList.add('is-moving', dir < 0 ? 'from-left' : 'from-right');
    }
    seg._jplsX = x;
    seg._jplsItem = item;
    seg._jplsHidden = false;
  }

  function syncAllSegs() {
    raf(function () { [].slice.call(document.querySelectorAll('.seg.jpls')).forEach(syncSeg); });
  }

  function initSeg(seg) {
    if (seg._jplsThumb || seg.classList.contains('no-thumb')) return;
    seg.classList.add('jpls');
    var thumb = document.createElement('span');
    thumb.className = 'jpls-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    seg.appendChild(thumb);
    seg._jplsThumb = thumb;
    syncSeg(seg);
  }

  function initAllSegs() {
    [].slice.call(document.querySelectorAll('.seg')).forEach(initSeg);
  }

  /* ------------------------------------------------------ 3. 滑块填充 / 读数 */
  function pct(input) {
    var min = parseFloat(input.min) || 0;
    var max = parseFloat(input.max);
    if (!(max > min)) max = min + 100;
    var v = Math.min(max, Math.max(min, parseFloat(input.value) || 0));
    return (v - min) / (max - min) * 100;
  }

  function fmtTime(sec) {
    sec = Math.max(0, sec || 0);
    var m = Math.floor(sec / 60);
    var s = sec - m * 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  function updateRange(input) {
    var p = pct(input);
    input.style.setProperty('--p', p.toFixed(2) + '%');
    var rv = input.parentNode && input.parentNode.querySelector(':scope > .jpls-rv');
    if (rv && input.hasAttribute('data-set')) rv.textContent = Math.round((parseFloat(input.value) || 1) * 100) + '%';
    if (input.id === 'seek') {
      var wrap = input.closest('.player-seek');
      var tip = wrap && wrap.querySelector('.jpls-seek-tip');
      if (tip) {
        var a = document.getElementById('audio');
        var d = a && isFinite(a.duration) ? a.duration : NaN;
        if (isFinite(d) && d > 0) {
          tip.textContent = fmtTime(d * p / 100);
          tip.hidden = false;
        } else {
          tip.hidden = true;
        }
        // 气泡居中到滑块圆钮（20px）上：需要像素值，百分比无法在 calc 里相乘
        if (wrap) wrap.style.setProperty('--tip-x', (input.offsetLeft + 10 + p / 100 * Math.max(0, input.clientWidth - 20)).toFixed(1) + 'px');
      }
    }
  }
  function initRange(input) {
    if (input._jpls) return;
    input._jpls = true;
    input.classList.add('jpls');
    if (input.hasAttribute('data-set') && input.parentNode && input.parentNode.classList.contains('fs-row')) {
      var rv = document.createElement('span');
      rv.className = 'jpls-rv';
      input.parentNode.appendChild(rv);
    }
    if (input.id === 'seek') {
      var wrap = input.closest('.player-seek');
      if (wrap && !wrap.querySelector('.jpls-seek-tip')) {
        wrap.classList.add('jpls');
        var tip = document.createElement('span');
        tip.className = 'jpls-seek-tip';
        tip.hidden = true;
        wrap.appendChild(tip);
      }
    }
    updateRange(input);
  }

  function initAllRanges(root) {
    [].slice.call((root || document).querySelectorAll('input[type=range]')).forEach(initRange);
  }

  function scheduleSync() { initAllSegs(); initAllRanges(document); syncAllSegs(); }

  // 程序自己改滑块值时（设置面板把已保存的字号写回 input.value）不会触发 input / change 事件，
  // 读数和填充会停在旧值上。这里包一层 value 的 setter，改动后立即刷新。
  var valueDesc = Object.getOwnPropertyDescriptor(window.HTMLInputElement && HTMLInputElement.prototype, 'value');
  if (valueDesc && valueDesc.set && valueDesc.get) {
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      configurable: true, enumerable: valueDesc.enumerable,
      get: function () { return valueDesc.get.call(this); },
      set: function (v) { valueDesc.set.call(this, v); if (this.type === 'range' && this._jpls) updateRange(this); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleSync);
  } else {
    scheduleSync();
  }
  // 模块脚本在 defer 之后才初始化：等它们把默认值 / 选中态写进 DOM 后再同步一次
  window.addEventListener('load', function () { scheduleSync(); setTimeout(scheduleSync, 300); });

  // 滑块：填充比例跟随拖动实时更新（事件委托，动态生成的滑块也能覆盖）
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t && t.type === 'range' && t._jpls) updateRange(t);
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.type === 'range' && t._jpls) updateRange(t);
    if (t && t.closest && t.closest('.seg')) syncAllSegs();
  });
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('.seg')) { raf(syncAllSegs); setTimeout(syncAllSegs, 60); }
  });

  // 进度条：按住时显示时间气泡
  document.addEventListener('pointerdown', function (e) {
    var t = e.target;
    if (t && t.type === 'range' && t.id === 'seek') {
      var wrap = t.closest('.player-seek');
      if (wrap) wrap.classList.add('is-drag');
    }
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    window.addEventListener(ev, function () {
      var w = document.querySelector('.player-seek.is-drag');
      if (w) w.classList.remove('is-drag');
    });
  });

  // 选项状态被程序改动（.active / checked / 弹层开合 / 语言切换显隐）时重新同步
  new MutationObserver(function (list) {
    var need = false;
    for (var i = 0; i < list.length; i++) {
      var el = list[i].target;
      if (el.classList && el.classList.contains('jpls-thumb')) continue;
      if (el.closest && (el.closest('.seg') || el.classList && el.classList.contains('popover') || el.classList.contains('seg'))) { need = true; break; }
    }
    if (need) syncAllSegs();
  }).observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-lang'], subtree: true });

  // 之后才插入 DOM 的分段按钮 / 滑块
  new MutationObserver(function (list) {
    var segs = false, ranges = false;
    for (var i = 0; i < list.length; i++) {
      var n = list[i].addedNodes;
      for (var j = 0; j < n.length; j++) {
        var node = n[j];
        if (node.nodeType !== 1) continue;
        if (node.matches && node.matches('.seg, input[type=range]')) { segs = segs || node.matches('.seg'); ranges = ranges || node.matches('input[type=range]'); }
        if (node.querySelector) { segs = segs || !!node.querySelector('.seg'); ranges = ranges || !!node.querySelector('input[type=range]'); }
      }
    }
    if (segs || ranges) scheduleSync();
  }).observe(document.body, { childList: true, subtree: true });

  window.addEventListener('resize', syncAllSegs);
})();
