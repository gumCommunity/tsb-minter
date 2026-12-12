/*!
 * tin.js v1 — мост мини-приложения с tin.bar. https://tin.bar/tin/v1.js
 * Подключение: <script src="https://tin.bar/tin/v1.js"></script> → window.Tin
 * Протокол: @tin/contracts/miniapps (версия 1); типы и пример:
 * https://github.com/tinCommunity/miniapp-template (src/tin/tin.d.ts)
 * Вне tin.bar (сайт открыт сам по себе) методы отвечают ошибкой `not_in_tinbar`.
 * Во фрейме tin.bar добавляет странице базовый стиль: без «пружины» прокрутки и одинаковые тонкие
 * полосы прокрутки (свой CSS приложения его перекрывает; совсем без него —
 * <script src="…/v1.js" data-tin-style="none">).
 */
(function () {
  'use strict';
  if (window.Tin) return;

  var VERSION = 1;
  var TAG = 'tinbar';
  var HELLO_WAIT_MS = 15000;
  var HELLO_EVERY_MS = 500;
  var CALL_TIMEOUT_MS = 30000;
  // ответа на эти методы ждём сколько угодно: пользователь думает в окне tin.bar и кошелька
  var NO_TIMEOUT = { 'wallet.connect': 1, 'wallet.sendTransaction': 1 };

  // Хост — домен, с которого загружен этот файл (tin.bar, стенд); иначе — tin.bar.
  var script = document.currentScript;
  var host = 'https://tin.bar';
  try {
    if (script && script.src) host = new URL(script.src).origin;
  } catch (_e) {
    /* по умолчанию */
  }

  var framed = window.parent !== window;

  // --- базовый стиль страницы во фрейме tin.bar ------------------------------------------------
  // Прокрутка у края не «пружинит» и не тянет страницу (overscroll-behavior; iOS 16+). Полосы
  // прокрутки — тонкие, полупрозрачные, одинаковые во всех браузерах на компьютере (на телефонах
  // они системные и появляются только при прокрутке). Стиль — первым в <head> и с нулевым весом
  // (`*`, :where): CSS приложения его перекрывает; отключить — data-tin-style="none" у <script>.
  var STYLE =
    ':where(html,body){overscroll-behavior:none}' +
    '*{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.45) transparent}' +
    '::-webkit-scrollbar{width:10px;height:10px}' +
    '::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}' +
    '::-webkit-scrollbar-thumb{background:rgba(128,128,128,.45) content-box;' +
    'border:2px solid transparent;border-radius:10px}' +
    '::-webkit-scrollbar-thumb:hover{background-color:rgba(128,128,128,.7)}';

  function injectStyle() {
    try {
      var off = script && script.getAttribute && script.getAttribute('data-tin-style');
      if (off === 'none' || !document.createElement) return;
      var head = document.head || document.getElementsByTagName('head')[0];
      if (!head) return;
      var el = document.createElement('style');
      el.setAttribute('data-tin', 'v1');
      el.textContent = STYLE;
      head.insertBefore(el, head.firstChild);
    } catch (_e) {
      /* без стиля — не страшно */
    }
  }
  if (framed) injectStyle();
  var port = null;
  var context = null;
  var nextId = 1;
  var pending = {};
  var listeners = {};
  var settle;
  var connected = new Promise(function (resolve) {
    settle = resolve;
  });

  function TinError(code, message) {
    var e = new Error(message || code);
    e.name = 'TinError';
    e.code = code;
    return e;
  }

  function onPort(e) {
    var m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.event) {
      if (m.event === 'walletChanged' && context) {
        context.user =
          m.data && m.data.wallet
            ? { wallet: m.data.wallet, maxMessages: m.data.maxMessages || 4 }
            : null;
        context.initData = (m.data && m.data.initData) || null;
      }
      if (m.event === 'themeChanged' && context && m.data)
        context.theme = { scheme: m.data.scheme };
      if (m.event === 'swipeToMinimize' && m.data) {
        swipe.allowed = !!m.data.enabled;
        updateSwipeRoot();
      }
      if (m.event === 'visibilityChanged' && m.data) keepScroll(!!m.data.visible);
      if (m.event === 'navigate' && m.data) {
        applyNav(Number(m.data.delta) || 0, typeof m.data.href === 'string' ? m.data.href : null);
      }
      (listeners[m.event] || []).slice().forEach(function (fn) {
        try {
          fn(m.data);
        } catch (err) {
          setTimeout(function () {
            throw err;
          });
        }
      });
      return;
    }
    var p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    clearTimeout(p.timer);
    if (m.error) p.reject(TinError(m.error.code, m.error.message));
    else p.resolve(m.result);
  }

  function onWindow(e) {
    if (e.source !== window.parent || e.origin !== host) return;
    var d = e.data;
    if (!d || d[TAG] !== 'init' || !e.ports || !e.ports[0]) return;
    if (port) port.close();
    port = e.ports[0];
    port.onmessage = onPort;
    context = d.context || null;
    settle(true);
    installNav();
    installSwipe();
  }

  // --- прокрутка свёрнутого приложения ----------------------------------------------------------
  // Свернули (visibilityChanged false) — запомнить, где страница; развернули — вернуть, если пока
  // её не было видно, что-то её сдвинуло (Safari, шаги истории tin.bar). Дважды: сразу и после
  // выезда окна (~0,3 с) — браузер мог поправить прокрутку позже.
  var kept = null;
  function keepScroll(visible) {
    if (!visible) {
      kept = { x: window.scrollX || 0, y: window.scrollY || 0 };
      return;
    }
    var k = kept;
    kept = null;
    if (!k || !window.scrollTo) return;
    var put = function () {
      if (Math.abs((window.scrollY || 0) - k.y) > 1 || Math.abs((window.scrollX || 0) - k.x) > 1) {
        window.scrollTo(k.x, k.y);
      }
    };
    put();
    setTimeout(put, 350);
  }

  // --- свайп вниз — свернуть (телефон, во весь экран; tin.bar разрешает событием) ----------------
  // Страница пролистана до верха (и всё, что листается под пальцем), палец тянут вниз — жест наш:
  // прокрутки нет, tin.bar двигает окно за пальцем (уведомления `drag`) и сворачивает или
  // возвращает. Поля ввода, ползунки и [data-no-drag] — свои жесты. Сдвиг — и во фрейме (dy,
  // clientY), и по экрану (sdy, screenY): окно с фреймом едет за пальцем — tin.bar двигает его по
  // экранному (во фрейме палец почти стоит). Приложению нужны свои вертикальные
  // жесты (карта, игра, «потянуть — обновить») — Tin.setSwipeToMinimize(false).
  var swipe = {
    allowed: false,
    enabled: true,
    start: null,
    dragging: null,
    base: 0,
    sbase: 0,
    dy: 0,
    sdy: 0,
    last: null,
  };

  /** Время касания от общего начала (timeOrigin): tin.bar сверяет его со своими сдвигами окна. */
  function when(e) {
    var P = window.performance;
    return P && P.timeOrigin ? P.timeOrigin + e.timeStamp : Date.now();
  }

  function notify(name, params) {
    if (!port) return;
    try {
      port.postMessage({ notify: name, params: params });
    } catch (_e) {
      /* порт закрыт */
    }
  }

  function atTop(target) {
    var root = document.scrollingElement || document.documentElement;
    // до 1px — верх: эту прокрутку добавил tin.js (updateSwipeRoot)
    if ((window.scrollY || (root && root.scrollTop) || 0) > 1) return false;
    for (var el = target; el && el.nodeType === 1; el = el.parentElement) {
      if (el.scrollTop > 0) return false;
    }
    return true;
  }

  function onSwipeStart(e) {
    swipe.start = null;
    // приложение могло закрыть или открыть прокрутку (своё окно): правило — к следующим касаниям
    if (rootSaved) updateSwipeRoot();
    if (!swipe.allowed || !swipe.enabled || !e.touches || e.touches.length !== 1) return;
    var t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable], [data-no-drag]'))
      return;
    if (!atTop(t)) return;
    var p = e.touches[0];
    swipe.start = { x: p.clientX, y: p.clientY, sy: p.screenY, target: t };
    swipe.dragging = null;
    swipe.dy = 0;
    swipe.sdy = 0;
    swipe.last = { y: p.screenY, t: e.timeStamp, v: 0 };
  }

  function onSwipeMove(e) {
    var s = swipe.start;
    var p = e.touches && e.touches[0];
    if (!s || !p) return;
    if (swipe.dragging === null) {
      var dx = p.clientX - s.x;
      var dy0 = p.clientY - s.y;
      // палец пошёл вниз у верха — забрать жест у браузера сразу, до порога: иначе его первым
      // берёт браузер (встроенный в Telegram и др. закрывается, Safari сворачивает панель) —
      // особенно когда у приложения нечего прокручивать. Нажатия от этого не ломаются
      if (dy0 > 0 && dy0 >= Math.abs(dx) && e.cancelable && atTop(s.target)) e.preventDefault();
      if (Math.abs(dx) < 6 && Math.abs(dy0) < 6) return;
      swipe.dragging = dy0 > 0 && Math.abs(dy0) > Math.abs(dx) && atTop(s.target);
      if (!swipe.dragging) return void (swipe.start = null);
      swipe.base = s.y;
      swipe.sbase = s.sy;
    }
    var dt = e.timeStamp - swipe.last.t;
    if (dt > 0) {
      // скорость — в разумных пределах (события в одну миллисекунду дали бы бесконечность)
      var v = Math.max(-20, Math.min(20, (p.screenY - swipe.last.y) / dt));
      swipe.last = { y: p.screenY, t: e.timeStamp, v: v };
    }
    if (e.cancelable) e.preventDefault();
    swipe.dy = p.clientY - swipe.base;
    swipe.sdy = p.screenY - swipe.sbase;
    notify('drag', { phase: 'move', dy: swipe.dy, sdy: swipe.sdy, v: swipe.last.v, t: when(e) });
  }

  function onSwipeEnd(e) {
    if (!swipe.start) return;
    var was = swipe.dragging;
    swipe.start = null;
    swipe.dragging = null;
    if (!was) return;
    var v = swipe.last ? swipe.last.v : 0;
    notify('drag', {
      phase: e.type === 'touchcancel' ? 'cancel' : 'end',
      dy: swipe.dy,
      sdy: swipe.sdy,
      v: v,
      t: when(e),
    });
  }

  function installSwipe() {
    // на корневом элементе, а не на document: там touchmove на iOS бывал неотменяемым (WebKit 184251)
    var root = document.documentElement;
    if (swipe.installed || !root || !root.addEventListener) return;
    swipe.installed = true;
    root.addEventListener('touchstart', onSwipeStart, { passive: true });
    root.addEventListener('touchmove', onSwipeMove, { passive: false });
    root.addEventListener('touchend', onSwipeEnd);
    root.addEventListener('touchcancel', onSwipeEnd);
    if (window.addEventListener) window.addEventListener('resize', updateSwipeRoot);
    updateSwipeRoot();
  }

  /**
   * Пока свайп разрешён, у страницы приложения всегда есть прокрутка — хоть на 1px (min-height у
   * <html>), без «пружины» (overscroll-behavior-y: none). Приложение — во фрейме с чужого сайта:
   * preventDefault из него браузер узнаёт с опозданием (быстрый свайп он успевал забрать —
   * встроенный браузер закрывался, Safari сворачивал панель), touch-action внутри такого фрейма iOS
   * не учитывает. А прокрутку фрейма браузер знает сам: жест берёт она и у верха дальше не отдаёт —
   * как у приложений с прокруткой, у которых свайп и был стабилен. Прокрутку закрыло само приложение
   * (overflow: hidden у html или body, например под своим окном) — её не трогаем, там touch-action:
   * none. Свайп выключили — всё как было у приложения.
   */
  var rootSaved = null;

  function overflowY(el) {
    try {
      return window.getComputedStyle(el).overflowY;
    } catch (_e) {
      return '';
    }
  }

  /** Прокрутку закрыло приложение: overflow hidden у <html> (у body — когда у html visible). */
  function pageLocked() {
    var root = document.documentElement;
    if (!root || typeof window.getComputedStyle !== 'function') return false;
    var o = overflowY(root);
    if (o === 'visible' && document.body) o = overflowY(document.body);
    return o === 'hidden' || o === 'clip';
  }

  function setStyle(el, prop, value) {
    if (el && el.style && el.style[prop] !== value) el.style[prop] = value;
  }

  function updateSwipeRoot() {
    var root = document.documentElement;
    var body = document.body;
    if (!root || !root.style) return;
    var on = swipe.allowed && swipe.enabled;
    if (on && !rootSaved) {
      rootSaved = {
        minHeight: root.style.minHeight,
        overscroll: root.style.overscrollBehaviorY,
        touch: root.style.touchAction,
        bodyTouch: body && body.style ? body.style.touchAction : '',
      };
      setStyle(root, 'minHeight', 'calc(100% + 1px)');
      setStyle(root, 'overscrollBehaviorY', 'none');
    } else if (!on && rootSaved) {
      setStyle(root, 'minHeight', rootSaved.minHeight);
      setStyle(root, 'overscrollBehaviorY', rootSaved.overscroll);
      setStyle(root, 'touchAction', rootSaved.touch);
      setStyle(body, 'touchAction', rootSaved.bodyTouch);
      rootSaved = null;
    }
    if (!rootSaved) return;
    var locked = pageLocked();
    setStyle(root, 'touchAction', locked ? 'none' : rootSaved.touch);
    setStyle(body, 'touchAction', locked ? 'none' : rootSaved.bodyTouch);
  }

  // --- навигация внутри приложения (только внутри tin.bar, после рукопожатия) -------------------
  // pushState / replaceState приложения не попадают в общую историю вкладки (иначе «назад» tin.bar
  // листало бы приложение и в маленьком окне): здесь — замена адреса и своя история (`nav`), tin.bar
  // узнаёт адрес (`nav.state`). Во весь экран tin.bar кладёт переходы в свою историю — «назад»
  // браузера приходит событием `navigate { delta }`: адрес из своей истории и `popstate` в окне,
  // как при обычном «назад» (роутеры приложений слушают его). history.back() / go(n) приложения —
  // `nav.go`: решает tin.bar. Смена # и переход на другую страницу — как раньше, мимо tin.js.
  var nav = null;

  function report(action) {
    call('nav.state', { href: window.location.href, action: action }).catch(function () {});
  }

  function installNav() {
    var H = window.history;
    if (!H || typeof H.pushState !== 'function' || !window.location) return;
    if (nav) return report('replace');
    var replace = H.replaceState.bind(H);
    var go = H.go.bind(H);
    nav = { stack: [{ url: window.location.href, state: H.state }], idx: 0, replace: replace };
    // прокрутку при шагах по истории браузер не восстанавливает: историей ведает tin.js, а Safari
    // иначе ставил бы прокрутку из старой записи tin.bar (свернули — tin.bar шагнул назад)
    try {
      if ('scrollRestoration' in H) H.scrollRestoration = 'manual';
    } catch (_e) {
      /* не даётся — не страшно */
    }
    try {
      H.pushState = function (state, title, url) {
        replace(state, title, url);
        nav.stack.length = nav.idx + 1;
        nav.stack.push({ url: window.location.href, state: H.state });
        nav.idx += 1;
        report('push');
      };
      H.replaceState = function (state, title, url) {
        var before = window.location.href;
        replace(state, title, url);
        nav.stack[nav.idx] = { url: window.location.href, state: H.state };
        // роутеры часто меняют только state (прокрутка) — tin.bar об этом не нужно
        if (window.location.href !== before) report('replace');
      };
      H.go = function (delta) {
        delta = Math.trunc(Number(delta) || 0);
        if (!delta) return go(0);
        call('nav.go', { delta: delta }).catch(function () {});
      };
      H.back = function () {
        H.go(-1);
      };
      H.forward = function () {
        H.go(1);
      };
    } catch (_e) {
      nav = null; // история не даётся — живём без перехвата
      return;
    }
    // ссылка-якорь на этой же странице (<a href="#…">) — свой шаг, а не переход браузера
    // (тот попал бы в историю вкладки мимо tin.js); приложение обработало нажатие само — не трогаем
    if (typeof window.addEventListener === 'function') window.addEventListener('click', onAnchor);
    report('replace');
  }

  var noHash = function (u) {
    return String(u).split('#')[0];
  };

  function onAnchor(e) {
    if (!nav || e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    var url;
    try {
      url = new URL(a.getAttribute('href'), window.location.href);
    } catch (_e) {
      return;
    }
    if (!url.hash || noHash(url.href) !== noHash(window.location.href)) return;
    e.preventDefault();
    var old = window.location.href;
    window.history.pushState(window.history.state, '', url.href);
    afterHash(old, url.href);
  }

  /** # сменился (якорь, шаг по истории): прокрутка к нему и `hashchange`, как у браузера. */
  function afterHash(oldURL, newURL) {
    var hash = newURL.split('#')[1] || '';
    if (hash === (oldURL.split('#')[1] || '')) return;
    var id = '';
    try {
      id = decodeURIComponent(hash);
    } catch (_e) {
      id = hash;
    }
    var el =
      (id && document.getElementById && document.getElementById(id)) ||
      (id && document.getElementsByName && document.getElementsByName(id)[0]);
    if (el && el.scrollIntoView) el.scrollIntoView();
    else if ((!id || id === 'top') && window.scrollTo) window.scrollTo(0, 0);
    var ev;
    try {
      ev = new HashChangeEvent('hashchange', { oldURL: oldURL, newURL: newURL });
    } catch (_e) {
      ev = new Event('hashchange');
    }
    window.dispatchEvent(ev);
  }

  /**
   * Шаг по своей истории (событие tin.bar): адрес и `popstate`, как у браузера. `href` — где
   * приложение должно оказаться (из записи tin.bar): такого шага у себя нет (перезагрузили,
   * историю начали заново) — встаём на этот адрес.
   */
  function applyNav(delta, href) {
    if (!nav) return;
    var target = Math.max(0, Math.min(nav.stack.length - 1, nav.idx + delta));
    var entry = nav.stack[target];
    if (href && noHash(entry.url) !== noHash(href)) {
      try {
        if (new URL(href).origin !== window.location.origin) return;
      } catch (_e) {
        return;
      }
      entry = { url: href, state: null };
      nav.stack[target] = entry;
    }
    if (target === nav.idx && entry.url === window.location.href) return;
    var old = window.location.href;
    nav.idx = target;
    nav.replace(entry.state, '', entry.url);
    var ev;
    try {
      ev = new PopStateEvent('popstate', { state: entry.state });
    } catch (_e) {
      ev = new Event('popstate');
      try {
        Object.defineProperty(ev, 'state', { value: entry.state });
      } catch (_e2) {
        /* без state — роутер прочтёт history.state */
      }
    }
    window.dispatchEvent(ev);
    if (noHash(old) === noHash(entry.url)) afterHash(old, entry.url);
  }

  if (framed) {
    window.addEventListener('message', onWindow);
    var started = Date.now();
    var hello = function () {
      if (port) return;
      try {
        window.parent.postMessage({ tinbar: 'hello', v: VERSION }, host);
      } catch (_e) {
        /* родитель — не tin.bar: postMessage с чужим targetOrigin молча не доходит */
      }
      if (Date.now() - started < HELLO_WAIT_MS) setTimeout(hello, HELLO_EVERY_MS);
      else settle(false);
    };
    hello();
  } else {
    settle(false);
  }

  function call(method, params) {
    return connected.then(function (ok) {
      if (!ok) throw TinError('not_in_tinbar', 'Not opened inside tin.bar');
      return new Promise(function (resolve, reject) {
        var id = nextId++;
        var timer = NO_TIMEOUT[method]
          ? null
          : setTimeout(function () {
              delete pending[id];
              reject(TinError('timeout'));
            }, CALL_TIMEOUT_MS);
        pending[id] = { resolve: resolve, reject: reject, timer: timer };
        port.postMessage({ id: id, method: method, params: params });
      });
    });
  }

  // --- данные сети: открытое API tin.bar (/api/v1), прямой fetch — работает и вне tin.bar ---
  var API = host + '/api/v1';
  var HTTP_CODES = {
    400: 'bad_params',
    404: 'not_found',
    429: 'rate_limited',
    503: 'unavailable',
  };

  function api(path, query, method) {
    var q = [];
    Object.keys(query || {}).forEach(function (k) {
      var v = query[k];
      if (v === undefined || v === null || v === '') return;
      (Array.isArray(v) ? v : [v]).forEach(function (x) {
        q.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(x)));
      });
    });
    var url = API + path + (q.length ? '?' + q.join('&') : '');
    // POST без тела — «простой» запрос: без предварительного OPTIONS
    return fetch(url, { method: method || 'GET', credentials: 'omit' }).then(
      function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (body) {
            if (res.ok && body) return body;
            var e = (body && body.error) || {};
            throw TinError(HTTP_CODES[res.status] || 'internal', e.message || 'HTTP ' + res.status);
          });
      },
      function () {
        throw TinError('network', 'tin.bar is unreachable');
      },
    );
  }
  var seg = function (a) {
    return '/' + encodeURIComponent(String(a));
  };
  var page = function (o) {
    o = o || {};
    return { limit: o.limit, cursor: o.cursor };
  };
  function walletNfts(address, o) {
    var q = page(o);
    q.collection = o && o.collection;
    return api('/wallets' + seg(address) + '/nfts', q);
  }

  // --- TON: счёт и get-методы — склад tin.bar (/api/v1/ton: свои состояния и свой TVM, общий кэш).
  // tin.bar перегружен (429, 503) или недоступен — пауза 1, 2, 4, 8 с и снова, всего до 30 с.
  // Одинаковые запросы в полёте склеиваются, ответ живёт 3 с. Пришло событие `tonAccount` (счёт
  // изменился) — всё запомненное и запросы в полёте забываются: следующий вызов (например,
  // get-метод сразу после события) идёт за новым состоянием, а не берёт ответ старой версии.
  var TON_DEADLINE_MS = 30000;
  var TON_CACHE_MS = 3000;
  var RETRY = { rate_limited: 1, network: 1, unavailable: 1, internal: 1 };
  var tonInflight = {};
  var tonCache = {};
  var tonEpoch = 0;

  function forgetTon() {
    tonEpoch++;
    tonCache = {};
    tonInflight = {};
  }

  function delay(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  }

  function tonCall(key, load) {
    var hit = tonCache[key];
    if (hit && Date.now() - hit.at < TON_CACHE_MS) return Promise.resolve(hit.v);
    if (tonInflight[key]) return tonInflight[key];
    var started = Date.now();
    var epoch = tonEpoch;
    function attempt(wait) {
      return load().catch(function (e) {
        if (!e || !RETRY[e.code] || Date.now() - started + wait > TON_DEADLINE_MS) throw e;
        return delay(wait).then(function () {
          return attempt(Math.min(wait * 2, 8000));
        });
      });
    }
    var p = attempt(1000).then(
      function (v) {
        // запрошено до события «счёт изменился» — ответ отдаём, но не запоминаем (он мог быть старым)
        if (epoch === tonEpoch) {
          delete tonInflight[key];
          tonCache[key] = { at: Date.now(), v: v };
        }
        return v;
      },
      function (e) {
        if (epoch === tonEpoch) delete tonInflight[key];
        throw e;
      },
    );
    tonInflight[key] = p;
    return p;
  }

  /** Аргумент get-метода: `{ type: 'num', value: 31 | '31' | '0x1f' | 31n }`, `cell`, `slice`. */
  function stackArg(a) {
    if (!a || (a.type !== 'num' && a.type !== 'cell' && a.type !== 'slice')) {
      throw TinError('bad_params', 'args: { type: num | cell | slice, value }');
    }
    var v = String(a.value);
    if (a.type === 'num' && !/^-?0x/i.test(v)) {
      var n = BigInt(v);
      v = (n < 0 ? '-0x' : '0x') + (n < 0 ? -n : n).toString(16);
    }
    return { type: a.type, value: v };
  }

  function account(address) {
    var a = String(address);
    return tonCall('a|' + a, function () {
      return api('/ton/accounts' + seg(a)).then(function (r) {
        return r.account;
      });
    });
  }

  function runGetMethod(address, method, args) {
    var a = String(address);
    var m = String(method);
    var stack;
    try {
      stack = (args || []).map(stackArg);
    } catch (e) {
      return Promise.reject(e);
    }
    var q = stack.map(function (x) {
      return x.type + ':' + x.value;
    });
    return tonCall('g|' + a + '|' + m + '|' + q.join(','), function () {
      return api('/ton/accounts' + seg(a) + '/methods' + seg(m), { arg: q });
    });
  }

  // --- слежение за счётом: tin.bar шлёт событие `tonAccount`, когда счёт изменился (новая
  // транзакция или счёта больше нет — например, NFT сожжён). Без опросов из приложения.
  var watchers = {};

  function onTonAccount(d) {
    forgetTon();
    var list = d && watchers[d.address];
    if (!list) return;
    list.slice().forEach(function (fn) {
      try {
        fn(d.account);
      } catch (err) {
        setTimeout(function () {
          throw err;
        });
      }
    });
  }

  /** Ответ — функция «перестать следить»; `fn` сразу получает состояние сейчас, дальше — изменения. */
  function watch(address, fn) {
    var a = String(address);
    if (typeof fn !== 'function') return Promise.reject(TinError('bad_params', 'fn expected'));
    return call('ton.watch', { address: a }).then(function (r) {
      var list = watchers[a] || (watchers[a] = []);
      list.push(fn);
      if (r && r.account) fn(r.account);
      var stopped = false;
      return function () {
        if (stopped) return;
        stopped = true;
        var l = watchers[a] || [];
        var i = l.indexOf(fn);
        if (i >= 0) l.splice(i, 1);
        if (!l.length) {
          delete watchers[a];
          call('ton.unwatch', { address: a }).catch(function () {});
        }
      };
    });
  }

  window.Tin = {
    version: VERSION,
    /** Открыт ли сайт во фрейме (возможно, tin.bar; точно — после `ready()`). */
    inTinBar: framed,
    /** Контекст из рукопожатия (кошелёк, язык, тема); null — до соединения или вне tin.bar. */
    get context() {
      return context;
    },
    /**
     * Убрать заставку tin.bar — звать, когда первый экран нарисован (в теме из контекста): до этого
     * tin.bar держит заставку (не дольше 2 с после load). Ответ: true — внутри tin.bar, false — сам
     * по себе.
     */
    ready: function () {
      return connected.then(function (ok) {
        if (!ok) return false;
        return call('ready').then(function () {
          return true;
        });
      });
    },
    getContext: function () {
      return call('getContext').then(function (c) {
        context = c;
        return c;
      });
    },
    close: function () {
      return call('close');
    },
    openLink: function (url) {
      return call('openLink', { url: String(url) });
    },
    wallet: {
      /** Вход кошельком на tin.bar (если не вошёл); ответ — { wallet: 'UQ…' }. */
      connect: function () {
        return call('wallet.connect');
      },
      /**
       * Перевод: { validUntil?, messages: [{ address, amount, payload?, stateInit? }] } (как у
       * TON Connect). Пользователь подтверждает в окне tin.bar и в кошельке. Ответ — { boc }.
       * Сообщений — не больше `context.user.maxMessages` (сколько подписывает кошелёк: v4 — 4,
       * W5 — до 32); больше — ошибка `unsupported`.
       */
      sendTransaction: function (tx) {
        return call('wallet.sendTransaction', tx);
      },
    },
    /**
     * Данные NFT (открытое API tin.bar, только чтение; без входа и вне tin.bar тоже). Списки —
     * `{ items, cursor }`: следующая страница — `{ cursor }`; `cursor: null` — последняя.
     */
    nft: {
      /** Перечитать NFT из сети сейчас (после своего перевода): `{ queued }`. */
      refresh: function (address) {
        return api('/nfts' + seg(address) + '/refresh', null, 'POST');
      },
      /** NFT по адресу (404 → `not_found`). */
      item: function (address) {
        return api('/nfts' + seg(address)).then(function (r) {
          return r.nft;
        });
      },
      /** Переводы NFT, новые сверху: `{ limit?, cursor? }` → `{ transfers, cursor }`. */
      history: function (address, o) {
        return api('/nfts' + seg(address) + '/history', page(o));
      },
      /** NFT кошелька: `{ collection?: адрес | адреса, limit?, cursor? }`. */
      ofWallet: walletNfts,
      /** NFT вошедшего на tin.bar (гость — `not_signed_in`, вне tin.bar — `not_in_tinbar`). */
      mine: function (o) {
        return connected.then(function (ok) {
          if (!ok) throw TinError('not_in_tinbar', 'Not opened inside tin.bar');
          var w = context && context.user && context.user.wallet;
          if (!w) throw TinError('not_signed_in', 'User is not signed in');
          return walletNfts(w, o);
        });
      },
      /** Коллекция и её рынок на tin.bar. */
      collection: function (address) {
        return api('/collections' + seg(address)).then(function (r) {
          return r.collection;
        });
      },
      /** NFT коллекции: `{ traits?: ['Тип:Значение'], limit?, cursor? }`. */
      items: function (collection, o) {
        var q = page(o);
        q.trait = o && o.traits;
        return api('/collections' + seg(collection) + '/nfts', q);
      },
    },
    /**
     * Сеть TON: счёт и get-методы со склада tin.bar (свои состояния и TVM); при перегрузке сам
     * повторяет — приложению не нужны ключи и свои повторы.
     */
    ton: {
      /** `{ raw, balance, status: active | uninit | frozen | nonexist, lastTxLt, lastTxHash, codeHash }`. */
      account: account,
      /** `{ exitCode, gasUsed, stack }` — стек как у toncenter v3 (`{ type: 'num', value: '0x…' }`). */
      runGetMethod: runGetMethod,
      /**
       * Следить за счётом (только внутри tin.bar): `fn(account)` — сразу и при каждом изменении.
       * Ответ — Promise функции «перестать следить». Не больше 10 счетов сразу.
       */
      watch: watch,
      /**
       * Жетоны кошелька: `{ items: [{ master, wallet, balance, symbol, name, decimals, image, scam,
       * nsfw }] }`. `{ master }` — только этот жетон; `{ scam: true }` — показать и помеченные скамом.
       */
      jettons: function (address, o) {
        o = o || {};
        return api('/wallets' + seg(address) + '/jettons', {
          master: o.master,
          scam: o.scam ? '1' : undefined,
        });
      },
    },
    /**
     * Свайп вниз по приложению сворачивает его (телефон, во весь экран; по умолчанию — да).
     * Нужны свои вертикальные жесты (карта, игра, «потянуть — обновить») — false.
     */
    setSwipeToMinimize: function (on) {
      swipe.enabled = !!on;
      updateSwipeRoot();
    },
    /** Событие tin.bar: walletChanged, themeChanged, visibilityChanged. Ответ — отписка. */
    on: function (event, fn) {
      (listeners[event] = listeners[event] || []).push(fn);
      return function () {
        listeners[event] = (listeners[event] || []).filter(function (f) {
          return f !== fn;
        });
      };
    },
  };
  window.Tin.on('tonAccount', onTonAccount);
})();
