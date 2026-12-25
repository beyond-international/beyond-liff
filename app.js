/* ビヨンド 予約 LIFF 画面（docs/screen-line.md、spec 7〜9章）
 * 画面は GitHub Pages、データは Supabase の Edge Function（api）と往復する。秘密情報はこのファイルに置かない。 */
(function () {
  'use strict';
  var CFG = window.BEYOND_CONFIG;
  var app = document.getElementById('app');
  // 開発用（練習用）の印（2026-12-09）：本番と同じファイルを 2 か所に置くので、開発用では上に帯を出す（config.js の envLabel）
  if (CFG.envLabel) {
    var devbar = document.createElement('div');
    devbar.className = 'devbar';
    devbar.textContent = 'これは' + CFG.envLabel + '（練習用）の画面です。本番には入りません。';
    document.body.insertBefore(devbar, app);
    document.title = '【' + CFG.envLabel + '】' + document.title;
  }
  var qs = new URLSearchParams(location.search);
  var PAGE = qs.get('p') || 'home';   // 入口は1つ（ホーム。2026-09-24 にん決定）。p=book/list/count は古いリンク用に残す（p=contact は 2026-10-16 に画面ごとやめた。ホームに行く）
  var DEV = { key: qs.get('dev') || '', sub: qs.get('sub') || '' };
  var DEBUG = qs.get('debug') === '1';
  // 通信の向き先：Supabase の Edge Function（2026-09-23 に切り替え。旧環境の GAS は 2026-10-01 に引退し、?api=gas はなくした）
  var API_URL = CFG.edgeApiUrl;
  var API_LOG = [];
  var T0 = Date.now();
  function logApi(entry) {
    API_LOG.push(entry);
    var t = entry.timing && entry.timing.marks ? entry.timing.marks.map(function (m) { return m.label + ' ' + m.ms; }).join(' / ') : '';
    var fails = entry.fails && entry.fails.length ? ' 失敗:' + entry.fails.join(',') : '';
    console.log('[api] ' + entry.action + (entry.bg ? '(先読み)' : '') + ' 試行' + entry.attempt + fails + ' 往復' + entry.ms + 'ms' + (entry.timing ? ' GAS内' + entry.timing.totalMs + 'ms（' + t + '）' : '') + (entry.error ? ' ERROR ' + entry.error : ''));
    if (DEBUG) renderDebug();
  }
  function renderDebug() {
    var box = document.getElementById('dbg');
    if (!box) {
      box = document.createElement('div'); box.id = 'dbg';
      box.style.cssText = 'position:fixed;right:4px;top:4px;z-index:99;background:rgba(0,0,0,.8);color:#9f9;font:10px/1.4 monospace;padding:4px 6px;max-width:70vw;max-height:45vh;overflow:auto;white-space:pre-wrap;border-radius:6px';
      box.addEventListener('click', function () { box.dataset.open = box.dataset.open === '1' ? '' : '1'; renderDebug(); });
      document.body.appendChild(box);
    }
    var open = box.dataset.open === '1';
    box.textContent = (open ? '▼ 計測（タップで縮小）\n' : '▶ 計測（タップで展開）\n') + API_LOG.slice(open ? -8 : -1).map(function (e) {
      var gas = e.timing ? ' gas' + e.timing.totalMs : '';
      var marks = e.timing && e.timing.marks ? ' [' + e.timing.marks.filter(function (m) { return m.ms >= 100; }).map(function (m) { return m.label + m.ms; }).join(' ') + ']' : '';
      var retry = e.attempt > 1 ? ' 再試行' + (e.attempt - 1) + '回(' + (e.fails || []).join(',') + ')' : ' 再試行0';
      var has404 = (e.fails || []).some(function (f) { return f.indexOf('404') >= 0; }) ? ' 404あり' : '';
      return '+' + ((e.at - T0) / 1000).toFixed(1) + 's ' + e.action + (e.bg ? '(先読み)' : '') + retry + has404 + ' 往復' + e.ms + gas + marks + (e.error ? ' !' + e.error : '');
    }).join('\n');
  }
  var S = { idToken: '', linked: [], current: null, deadlineText: '', book: null, page: '' };   // page：いま出している画面（三本線の「ホームへ」の出し分け）
  var WD = ['日', '月', '火', '水', '木', '金', '土'];

  // ---------- 便利関数 ----------
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'html') el.innerHTML = attrs[k];
      else if (k.indexOf('on') === 0) el.addEventListener(k.substring(2), attrs[k]);
      else if (k === 'disabled' || k === 'checked') { if (attrs[k]) el.setAttribute(k, ''); }
      else el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c === null || c === undefined) return; el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function hm(m) { return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); }
  function ymdToDate(ymd) { var p = ymd.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function dispDate(ymd) { var d = ymdToDate(ymd); return (d.getMonth() + 1) + '/' + d.getDate() + '（' + WD[d.getDay()] + '）'; }
  function dispMonth(ym) { return Number(ym.split('-')[1]) + '月'; }
  function todayYmd() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function addMonths(ym, n) { var p = ym.split('-'); var d = new Date(+p[0], +p[1] - 1 + n, 1); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); }
  function given() { return S.current ? S.current.given : ''; }

  var WRITE_ACTIONS = ['register', 'confirm', 'cancel', 'setOnline', 'absent'];   // absent：欠席の連絡（2026-12-16）
  // 本番の呼び出し（画面が待っているもの）と先読みを分ける。
  // 先読みは同時に1本まで。本番の呼び出しが始まったら先読みは中断し、本番が終わるまで新しい先読みは待つ。
  var fgInflight = 0;
  var bgCtl = null;
  var fgWaiters = [];
  function fgDone() { fgInflight--; if (fgInflight <= 0) { fgInflight = 0; var ws = fgWaiters; fgWaiters = []; ws.forEach(function (f) { f(); }); } }
  function whenIdle() { return fgInflight > 0 ? new Promise(function (res) { fgWaiters.push(res); }) : Promise.resolve(); }

  function api(action, params, opts) {
    var bg = !!(opts && opts.background);
    var body = { action: action, params: params || {}, idToken: S.idToken };
    if (DEV.key) { body.devKey = DEV.key; body.devSub = DEV.sub; }
    // 書き込み系は同じ reqId で再試行する（サーバー側で二重実行を防ぐ）
    if (WRITE_ACTIONS.indexOf(action) >= 0) body.reqId = String(Date.now()) + '-' + Math.random().toString(36).substring(2, 10);
    var json = JSON.stringify(body);
    var attempt = 0, fails = [];
    var t0 = Date.now();
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (bg) {
      if (bgCtl) { try { bgCtl.abort(); } catch (e) { } }   // 先読みは同時に1本
      bgCtl = ctl;
    } else {
      if (bgCtl) { try { bgCtl.abort(); } catch (e) { } bgCtl = null; }   // 本番が始まったら先読みを中断
      fgInflight++;
    }
    function once() {
      attempt++;
      var status = 0;
      // 1回の通信は最長25秒（確定は40秒）で打ち切って再試行する。
      // 短く見切らないこと：通信制限中のスマホでは、最初の接続だけで 13〜19 秒かかる（2026-09-19 実測）。
      // 8秒で見切る版を試したら、あと数秒で届く通信を捨ててやり直すことになり、合計33秒に悪化した。
      var limit = action === 'confirm' ? 40000 : 25000;
      var timedOut = false;
      var timer = ctl ? setTimeout(function () { timedOut = true; ctl.abort(); }, limit) : null;
      return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: json, redirect: 'follow', signal: ctl ? ctl.signal : undefined })
        .finally(function () { if (timer) clearTimeout(timer); })
        .then(function (r) { status = r.status; return r.text(); })
        .then(function (t) {
          var res;
          try { res = JSON.parse(t); } catch (e) { throw new Error(status ? 'HTTP' + status : 'HTML'); }
          // GAS が POST の結果ではなく doGet の応答（{ ok:true, service:'beyond-booking' }）を返してくることがある
          // （2026-09-20 に2回確認。処理は実行されているのに、結果だけが届かない）。ok:true なので、そのまま使うと画面が壊れる。
          // 失敗として出し直す。書き込み系は同じ reqId なので、GAS 側が1回目の結果を返す（二重にはならない）
          if (res && res.service === 'beyond-booking') throw new Error('GET応答');
          logApi({ at: Date.now(), action: action, bg: bg, attempt: attempt, fails: fails, ms: Date.now() - t0, timing: res._timing || null, error: res.ok ? '' : res.error });
          return res;
        })
        .catch(function (e) {
          if (e && e.name === 'AbortError' && !timedOut) { logApi({ at: Date.now(), action: action, bg: bg, attempt: attempt, fails: fails, ms: Date.now() - t0, timing: null, error: '中断' }); throw e; }
          if (timedOut) { ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null; if (bg) bgCtl = ctl; }
          fails.push(timedOut ? 'timeout' : (e.message === 'Failed to fetch' ? 'net' : e.message));
          if (attempt < 4) return new Promise(function (res) { setTimeout(res, 1000 * Math.pow(2, attempt - 1)); }).then(once); // 1秒→2秒→4秒
          logApi({ at: Date.now(), action: action, bg: bg, attempt: attempt, fails: fails, ms: Date.now() - t0, timing: null, error: e.message });
          // 予約・キャンセルは、結果を受け取れなかっただけで手続きは済んでいることがある。押し直す前に一覧で確かめてもらう
          if (action === 'confirm' || action === 'cancel' || action === 'absent') return { ok: false, error: '通信に失敗し、結果を確認できませんでした。もう一度押す前に、「予約の確認・振替」で手続きが済んでいないかお確かめください（' + fails.join(',') + '）' };
          return { ok: false, error: '通信に失敗しました。電波の良いところでもう一度お試しください（' + fails.join(',') + '）' };
        });
    }
    var start = bg ? whenIdle() : Promise.resolve();
    var p = start.then(once);
    if (!bg) p.then(fgDone, fgDone);
    else p.then(function () { if (bgCtl === ctl) bgCtl = null; }, function () { if (bgCtl === ctl) bgCtl = null; });
    return p;
  }

  // ---------- 画面の骨組み ----------
  function render(title, bodyEls, footerEls, opts) {
    app.innerHTML = '';
    var who = null;
    if (S.current && !(opts && opts.noWho)) {
      // 名前と三本線（これまでのレッスン／マイページ／切り替え・もう1人登録／ホームへ。2026-09-24 にん決定。お問い合わせは 2026-10-16 にやめた）。
      // 1人だけのときは切り替えを出さず「もう1人登録する」だけ（決定 R）
      who = h('div', { class: 'who' }, [given() + 'さんとして操作中']);
    } else if (S.book && S.book.provisional && !(opts && opts.noWho)) {
      who = h('div', { class: 'who' }, [h('span', {}, ['最新の情報を確認しています…'])]);
    }
    // 白いヘッダ（2026-09-24 にん決定。全画面共通）：小さく「レッスン予約 ビヨンド」、大きく画面名、その下に操作中の生徒。右に三本線
    app.appendChild(h('div', { class: 'header' }, [
      // 小さい「レッスン予約 ビヨンド」は出さない（LINE のブラウザが同じ題名を上に出して二重になる。9/24 にん）
      h('div', { class: 'hl' }, [h('div', { class: 'title' }, [title]), who]),
      (S.current && !(opts && opts.noWho)) ? h('button', { class: 'menu-btn', onclick: showMenu, 'aria-label': 'メニュー' }, [h('span', { class: 'ic', html: ICON.menu }), 'メニュー']) : null,
    ]));
    var bodyEl = h('div', { class: 'body' }, bodyEls), footEl = null;
    app.appendChild(bodyEl);
    if (footerEls && footerEls.length) { footEl = h('div', { class: 'footer' }, footerEls); app.appendChild(footEl); }
    fitFooter.body = bodyEl; fitFooter.foot = footEl;
    fitFooter();
    window.scrollTo(0, 0);
  }
  /**
   * 下に固定したボタンの帯（.footer）の高さぶん、本文の下を空ける（2026-12-15）。
   * それまでは本文の下の余白が 90px の決め打ちで、帯のほうが高い画面（先生を選ぶ＝選択状況の一行＋ボタン、振替＝ボタン 2 つ、
   * 下に余白のある機種）では、いちばん下のカードが帯の下に隠れて、そこまでスクロールできなかった
   */
  function fitFooter() {
    var b = fitFooter.body, f = fitFooter.foot;
    if (!b) return;
    var hgt = f ? f.offsetHeight : 0;
    b.style.paddingBottom = hgt ? (hgt + 16) + 'px' : '';
  }
  window.addEventListener('resize', fitFooter);
  function msg(text, cls) { return h('div', { class: 'msg ' + (cls || 'info') }, [text]); }
  /** お問い合わせの一行（2026-10-16 社長確認：お問い合わせの画面はやめ、相談は LINE のトークで。ボタンの代わりにこの一行を置く） */
  function contactLine() { return h('p', { class: 'muted small' }, ['ご相談・お問い合わせは、この LINE のトークにメッセージをお送りください。']); }
  /** writing：予約の確定・キャンセルなど、書き込みの待ち画面のとき true */
  function busy(title, text, writing) { render(title, [h('div', { class: 'loading' }, [text || '処理しています…'])], [], { noWho: false }); slowHint(writing); }
  // 読み込みが長引いたら、止まっていないことを伝える（通信制限中のスマホでは最初の通信に 15 秒前後かかることがある）。
  // 書き込みのときは「閉じないで」をはっきり書く：Google 側の不調で依頼がまだ届いていないことがあり、
  // そこで閉じられると出し直しが止まって、手続きされないままになる（2026-09-19、キャンセルに 74 秒かかった回で確認）。
  // 受付済みのようには見せない。取り消したつもりで予約が残るのがいちばん困るため。
  var slowTimer = null;
  function slowHint(writing) {
    clearTimeout(slowTimer);
    slowTimer = setTimeout(function () {
      var el = document.querySelector('#app .loading');
      if (el && !el.querySelector('.slow')) el.appendChild(h('div', { class: 'slow muted small', style: 'margin-top:10px' },
        [writing ? '手続き中です。画面を閉じずにお待ちください（1分ほどかかることがあります）。終わるとこの画面に結果が出ます。' : '通信に時間がかかっています。そのままお待ちください。']));
    }, 6000);
  }
  function sheet(title, options) {
    var panel = h('div', { class: 'panel' }, [h('h4', {}, [title])].concat(options.map(function (o) {
      return h('button', { class: 'opt' + (o.danger ? ' danger' : ''), onclick: function () { close(); o.onclick(); } }, [o.label]);
    })).concat([h('button', { class: 'btn sub', onclick: function () { close(); } }, ['閉じる'])]));
    var overlay = h('div', { class: 'sheet', onclick: function (e) { if (e.target === overlay) close(); } }, [panel]);
    function close() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }
    document.body.appendChild(overlay);
  }

  function showSwitcher() {
    if (S.linked.length <= 1) {   // 1人だけ：切り替える相手がいないので、登録の入口だけ
      sheet('ご兄弟で同じ LINE をお使いの場合', [{ label: '＋ もう1人登録する', onclick: function () { screenRegister(true); } }]);
      return;
    }
    var opts = S.linked.map(function (s) {
      return { label: s.family + ' ' + s.given + ' さん（' + s.course + '・' + s.store + '）' + (s.id === S.current.id ? ' ✓' : ''), onclick: function () { switchTo(s); } };
    });
    opts.push({ label: '＋ もう1人登録する', onclick: function () { screenRegister(true); } });
    sheet('操作する生徒さんを選ぶ', opts);
  }
  /** 操作する生徒を切り替える（三本線の「お子さんの切り替え・追加」と、ホームの名前の札から） */
  function switchTo(s) {
    S.current = s; try { localStorage.setItem('beyond.student', s.id); } catch (e) { }
    S.book = null;
    if (S.page === 'mypage') return screenMypage();     // マイページ・履歴は、切り替えた生徒の分を開き直す
    if (S.page === 'history') return screenHistory();
    if (S.page === 'home') return screenHome();
    route();
  }
  /**
   * ホームの名前の札（2026-11-12 にん）：2人以上登録しているときだけ、ホームの上に「太郎さん｜健さん」と並べる。
   * いまの子に色、ほかの子を押すとその子のホームへ。1人だけのときは出さない。三本線の切り替えは残す（ホーム以外の画面から替えるため）
   */
  function kidTabs() {
    if (!S.linked || S.linked.length <= 1) return null;
    return h('div', { class: 'chips kids' }, S.linked.map(function (s) {
      var on = s.id === S.current.id;
      return h('button', { class: 'chip' + (on ? ' on' : ''), onclick: function () { if (!on) switchTo(s); } }, [s.given + 'さん']);
    }));
  }
  /** 三本線のメニュー（ヘッダ）。ホーム以外では「ホームへ」を先頭に */
  function showMenu() {
    var opts = [];
    if (S.page !== 'home') opts.push({ label: '⌂ ホームへ', onclick: goHome });
    opts.push({ label: 'これまでのレッスン', onclick: screenHistory });
    opts.push({ label: 'マイページ', onclick: screenMypage });
    if (S.linked.length > 1) opts.push({ label: 'お子さんの切り替え・追加（いま：' + given() + 'さん）', onclick: showSwitcher });   // 2026-11-13 社長確認：追加もできることを文言に
    else opts.push({ label: '＋ もう1人登録する（ご兄弟で同じ LINE をお使いの場合）', onclick: function () { screenRegister(true); } });
    sheet('メニュー', opts);
  }

  // ---------- 起動 ----------
  // 注意：GAS の Web アプリへ同時に複数の通信を出さないこと。
  // 同時に出すと Google 側が 404 や数十秒の遅延を返すことを実測で確認している（2026-09-18）。
  // 起動時の「空撃ち」や、本番の呼び出しと重なる先読みはしない。
  function start() {
    var saved = '';
    try { saved = localStorage.getItem('beyond.student') || ''; } catch (e) { }
    if (PAGE === 'book') showCachedTeachers(saved);
    var p = DEV.key ? Promise.resolve() : liff.init({ liffId: CFG.liffId }).then(function () {
      if (!liff.isLoggedIn()) { liff.login({ redirectUri: location.href }); return new Promise(function () { }); }
      S.idToken = liff.getIDToken() || '';
    });
    p.then(function () {
      console.log('[app] liff 準備 ' + (Date.now() - T0) + 'ms');
      logApi({ at: Date.now(), action: 'liff.init', bg: false, attempt: 1, fails: [], ms: Date.now() - T0, timing: null, error: '' });
      // 運営側の人の LINE の紐付け（2026-10-19 B-4）：URL に ?staff=<合言葉> があれば、生徒の初回登録ではなく運営の紐付けをして終わる
      var staffCode = staffCodeFromUrl();
      if (staffCode) return api('staffLink', { code: staffCode }).then(function (r) { screenStaffLinked(r); return null; });
      return api('init', { studentId: saved, page: PAGE });
    }).then(function (r) {
      if (r === null) return;   // 運営の紐付け（画面は出し済み）
      if (!r.ok) { S.book = null; screenError(r.error); return; }
      S.linked = r.linked; S.current = r.current; S.deadlineText = r.deadlineText;
      S.registration = r.registration || { pending: [], rejected: false };
      if (S.current) { try { localStorage.setItem('beyond.student', S.current.id); } catch (e) { } }
      if (S.book && S.book.provisional) return settleProvisional(r.book);
      route({ book: r.book, list: r.list, count: r.count });
    }).catch(function (e) { S.book = null; screenError('もう一度 LINE から開いてください（' + e.message + '）'); });
  }

  // ---------- 先生一覧の先出し ----------
  // 開いた瞬間に、前回の先生一覧で先生選択を出す。裏で init が返ったら最新の内容に差し替える。
  // 端末に覚えるのは先生の名前・出勤曜日と店舗・ひとことだけ（生徒の氏名・残り回数・希望の先生は覚えない）。
  // ひとことも覚えるのは、最新の内容が届いたときにカードの高さが変わって、選んでいる最中に画面がずれるのを防ぐため。
  // 古い一覧に休止した先生が数秒見えることがあるが、init が返れば消え、予約は GAS 側でも弾かれる。
  var TEACHERS_KEY = 'beyond.teachers.v2';
  function saveTeachersCache(studentId, teachers) {
    try {
      localStorage.setItem(TEACHERS_KEY, JSON.stringify({ studentId: studentId, at: Date.now(),
        teachers: teachers.map(function (t) { return { id: t.id, name: t.name, workdays: t.workdays, stores: t.stores || [], message: t.message || '', hasPhoto: !!t.hasPhoto }; }) }));
    } catch (e) { }
  }
  function showCachedTeachers(savedStudentId) {
    var c = null;
    try { c = JSON.parse(localStorage.getItem(TEACHERS_KEY) || 'null'); } catch (e) { }
    if (!c || !savedStudentId || c.studentId !== savedStudentId || !c.teachers || !c.teachers.length) return;
    if (Date.now() - c.at > 30 * 24 * 3600 * 1000) return;   // 1か月以上前の一覧は使わない
    startBookingState(null);
    S.book.provisional = true;
    S.book.teachers = c.teachers;
    drawTeachers();
  }
  /** init が返ったら、先出しの画面を最新の内容に差し替える。選びかけの先生は残す */
  function settleProvisional(pre) {
    var B = S.book, waiting = B.waiting;
    if (!S.current || S.current.status === '退会' || !pre || !pre.ok || !pre.teachers.length) { S.book = null; return route({ book: pre }); }
    B.provisional = false; B.waiting = false;
    applyTeachers(pre);
    if (waiting && B.teacherIds.length) return screenCalendar();
    drawTeachers();
    prefetchCalendar();
    if (!B.pre) loadPhotos();
  }

  /** pre: init に同梱されていた最初の画面のデータ（あれば往復を省く） */
  function route(pre) {
    pre = pre || {};
    if (!S.current) {
      if (S.registration && S.registration.pending.length) return screenPending(false);
      return screenRegister(false, S.registration && S.registration.rejected ? '前回のご登録はスクールで確認できませんでした。お手数ですが、お問い合わせください。' : '');
    }
    if (S.current.status === '退会') return screenError('ご利用できる生徒さんがいません。お問い合わせください。');
    if (PAGE === 'list') return screenList(pre.list);
    if (PAGE === 'book') return startBooking(null, pre.book);
    return screenHome(pre.count);   // home・count・それ以外
  }

  /**
   * keepWho：ヘッダの「○○さんとして操作中／切り替え」を残す。
   * 休会中で予約できない、のように「この生徒だから」出るエラーで使う。ヘッダを消すと、兄弟に切り替える手段がなくなって行き止まりになる
   */
  function screenError(text, keepWho, title) {
    render(title || 'ビヨンド', [msg(text, 'err'), contactLine()], [], { noWho: !keepWho });
  }

  /** URL の ?staff=<合言葉>（運営の LINE の紐付け）。LIFF は liff.line.me の URL のクエリを liff.state に包んで渡すことがあるので、両方を見る */
  function staffCodeFromUrl() {
    var q = new URLSearchParams(location.search), c = q.get('staff') || '';
    if (!c && q.get('liff.state')) { try { c = new URLSearchParams(String(q.get('liff.state')).replace(/^[^?]*\?/, '')).get('staff') || ''; } catch (e) { } }
    return /^\d{6}$/.test(c) ? c : '';
  }
  function screenStaffLinked(r) {
    render('運営の LINE の紐付け', [
      r.ok ? msg('✓ ' + r.name + ' さんの LINE として紐付けました。生徒さんの初回登録で確認待ちが出たとき、この LINE にお知らせが届きます。', 'ok') : msg(r.error || '紐付けできませんでした', 'err'),
      h('button', { class: 'btn', onclick: function () { if (window.liff && liff.closeWindow) liff.closeWindow(); else history.back(); } }, ['閉じる']),
    ], [], { noWho: true });
  }

  // ---------- 初回登録（画面⓪。2026-10-01：フリガナで照合し、決まらなければスクールの確認待ち。docs/touroku-kae.md） ----------
  // 入力は姓・名・フリガナだけ（同日の見直しで、教室・通い方・曜日はやめた。2026-10-09 に電話番号もやめた：システムで持たない）。
  // replaces：確認中の画面の「入力し直す」から来たときの、前の確認待ちの id（前の入力は取り下げになり、新しい入力につながる）
  function screenRegister(additional, note0, replaces) {
    var inp = function (ph, extra) { return h('input', Object.assign({ type: 'text', placeholder: ph, autocomplete: 'off' }, extra || {})); };
    var family = inp('Yamada / ヤマダ'), givenEl = inp('Taro / タロウ'), sei = inp('ヤマダ'), mei = inp('タロウ');
    // 入力し直すときは、前の入力を残しておく（直すところだけ直せるように）
    var last = replaces && S.lastRegister;
    if (last) { family.value = last.family; givenEl.value = last.given; sei.value = last.kanaSei; mei.value = last.kanaMei; }
    var note = h('div');
    var btn = h('button', { class: 'btn', onclick: submit }, ['登録する']);
    function submit() {
      btn.disabled = true; note.innerHTML = '';
      S.lastRegister = { family: family.value, given: givenEl.value, kanaSei: sei.value, kanaMei: mei.value };
      api('register', { family: family.value, given: givenEl.value, kanaSei: sei.value, kanaMei: mei.value, replaces: replaces || 0 }).then(function (r) {
        btn.disabled = false;
        if (!r.ok) { note.appendChild(msg(r.error, 'err')); return; }
        if (r.pending) {
          var kana = sei.value + '　' + mei.value;
          var rest = ((S.registration && S.registration.pending) || []).filter(function (x) { return x.id !== replaces && x.id !== r.id; });
          S.registration = { pending: [{ id: r.id, kana: kana }].concat(rest), rejected: false };
          screenPending(additional, r.id); return;
        }
        S.linked = r.linked; S.current = r.student; S.registration = { pending: ((S.registration && S.registration.pending) || []).filter(function (x) { return x.id !== replaces; }), rejected: false };
        try { localStorage.setItem('beyond.student', r.student.id); } catch (e) { }
        screenRegisterDone(r);
      });
    }
    var field = function (label, el, hint) { return h('div', { class: 'field' }, [h('label', {}, [label]), el, hint ? h('div', { class: 'muted small' }, [hint]) : null]); };
    render(replaces ? '入力し直す' : additional ? 'もう1人登録する' : 'はじめてのご利用', [
      h('p', {}, ['生徒さんの情報を入力してください' + (additional || replaces ? '' : '（初回のみ）') + '。']),
      // 2026-12-13 にん：登録の要らない方（グループのみ・退会）が登録して確認待ちになるのを減らす。はじめての登録のときだけ出す（書く方の範囲は docs/screen-line.md）
      additional || replaces ? null : h('div', { class: 'msg info' }, [h('b', {}, ['次の方は、登録は不要です。']), '\n・グループレッスンのみの方\n・退会された方\nご用の際は、これまでどおり LINE のメッセージでご連絡ください。']),
      note0 ? msg(note0, 'warn') : null,
      h('div', { class: 'row2' }, [field('お名前（姓）', family), field('お名前（名）', givenEl)]),
      h('div', { class: 'muted small', style: 'margin:-8px 0 12px' }, ['ローマ字でもカナでも大丈夫です']),
      h('div', { class: 'row2' }, [field('フリガナ（セイ）', sei), field('フリガナ（メイ）', mei)]),
      btn, note,
      h('p', { class: 'muted small' }, ['※スクールの名簿と照らし合わせます。確認が必要なときは、スクールで確認してからご利用いただけます。']),
      additional || replaces ? h('button', { class: 'btn sub', onclick: function () { S.book = null; route(); } }, ['← 登録せずに戻る']) : null,
      contactLine(),
    ], [], { noWho: !S.current });
  }

  /** スクールの確認待ち。承認されれば、次に開いたときから使える。id：いま確認待ちの申し込み（入力し直すと取り下げになる） */
  // 2026-10-13 にん（Q-H の A）：理由（名簿にない・同じフリガナが2人など）は出さない。名簿にだれがいるかを画面から分からせないため。
  // 代わりに入れたフリガナを大きく見せて、入れ間違いに本人が気づけるようにする
  function screenPending(additional, id) {
    var p = (S.registration && S.registration.pending) || [];
    if (!id) id = p.length ? p[0].id : 0;
    var mine = p.filter(function (x) { return x.id === id; })[0];
    render('ご入力内容をご確認ください', [
      mine ? h('div', { class: 'card' }, [h('div', { class: 'muted small' }, ['入力されたフリガナ']), h('div', { style: 'font-size:22px;font-weight:700;margin-top:4px' }, [mine.kana])]) : null,
      msg('まだご利用いただけません。フリガナが違っていれば「入力し直す」から直してください。合っていれば、スクールで確認します。確認ができしだい、このメニューからご利用いただけます。', 'info'),
      h('p', { class: 'muted small' }, ['入力し直すと、前の入力は取り消されます。お急ぎの場合は、この LINE のトークにメッセージをください。']),
      h('button', { class: 'btn', onclick: function () { screenRegister(additional, '', id); } }, ['入力し直す']),
      additional || S.current ? h('button', { class: 'btn sub', onclick: function () { S.book = null; route(); } }, ['戻る']) : null,
    ], [], { noWho: !S.current });
  }

  /** 固定枠の一行（「毎週 火 15:00 エマ先生」「第1・3 土 15:00 …」）。期間（2026-12-22）：これから始まる枠は「（3/1 から）」、終わりのある枠は「（2/28 まで）」 */
  function fixedText(f) {
    var md = function (ymd) { var p = String(ymd).split('-'); return (+p[1]) + '/' + (+p[2]); };
    var from = f.from && f.from > todayYmd() ? md(f.from) + ' から' : '', until = f.until ? md(f.until) + ' まで' : '';
    var period = from || until ? '（' + [from, until].filter(function (x) { return x; }).join(' ') + '）' : '';
    return (f.weeks && f.weeks.length ? '第' + f.weeks.join('・') + ' ' : '毎週 ') + f.weekday + '曜 ' + hm(f.start) + '　' + f.teacherName + '先生' + period;
  }
  /** 「○○さんとして登録しました」のカード（本人が間違いに気づけるように。2026-10-01 にん）：名前・コース・教室・固定枠 */
  function whoCard(s, profile, title) {
    var fx = (profile && profile.fixed) || [];
    return h('div', { class: 'card' }, [
      h('h3', {}, [title || ('✓ ' + s.family + ' ' + s.given + ' さんとして登録しました')]),
      h('div', { class: 'muted' }, [(s.course || 'コース確認中') + '・' + s.store]),
      fx.length ? h('div', { style: 'margin-top:6px' }, [h('div', { class: 'muted small' }, ['固定のレッスン'])].concat(fx.map(function (f) { return h('div', {}, [fixedText(f)]); }))) : null,
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, ['お名前や固定のレッスンが違う場合は、お手数ですが、この LINE のトークにメッセージをください。']),
    ]);
  }

  function screenRegisterDone(r) {
    var s = S.current, up = (r && r.upcoming) || [];
    render('登録が完了しました', [
      whoCard(s, r && r.profile),
      h('h3', { class: 'sec' }, ['これからの予約']),
      up.length ? h('div', {}, up.slice(0, 3).map(function (b) { return h('div', { class: 'card up' }, [h('div', { class: 'when' }, [dispDateLong(b.date) + ' ' + hm(b.start)]), h('div', { class: 'teacher' }, [b.teacherName + '先生'])]); }))
        : h('p', { class: 'muted' }, ['予約はまだありません']),
      h('button', { class: 'btn', onclick: function () { S.book = null; route(); } }, ['つづける']),
      h('p', { class: 'muted small' }, ['ご兄弟で同じ LINE をお使いの場合']),
      h('button', { class: 'btn sub', onclick: function () { screenRegister(true); } }, ['もう1人登録する']),
    ]);
  }

  /**
   * 休会中の生徒には、残り回数と予約一覧の上に1行出す（2026-09-20 にん決定）。
   * 回数は休会中も保持される（仕様10章）ので、数字だけ見ると「回数があるのに予約できない」と見えるため。
   * 復帰の申請が入っていれば、再開の月を出す（その月の分からは、休会中でも予約できる）
   */
  function kyukaiNote(s) {
    if (!s || s.status !== '休会') return null;
    var keep = s.hideCount ? '' : '回数は保持されています';   // 残り回数を出さない設定の方には、回数の話をしない（2026-12-15）
    if (s.requestKind === '復帰' && s.applyMonth) {
      var m = Number(String(s.applyMonth).split('-')[1]);
      return msg('休会中です。' + m + '月から再開予定です（' + m + '月分からご予約できます' + (keep ? '。' + keep : '') + '）。', 'info');
    }
    return msg('休会中です。ご予約は再開後にできます' + (keep ? '（' + keep + '）' : '') + '。', 'info');
  }
  /**
   * 残り回数を画面に出さない設定の方か（名簿の印。API の student.hideCount。2026-12-15 にん）。
   * この方には、ホームの残り回数・予約の流れの「あと n 回」・確認の「使う回数」・一覧の回数・履歴の回数調整などを出さない。
   * 予約の手順と上限の判定（計算）はほかの方と同じ。上限に達したときの文は API・計算の側で変わる
   */
  function hideCnt(s) { s = s || S.current; return !!(s && s.hideCount); }

  // ---------- ホーム（残り回数＋これからの予約＋ボタン2つ。2026-09-24 にん決定。見た目はにんのホーム案） ----------
  var ICON = {
    menu: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    calPlus: '<svg viewBox="0 0 28 28" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="20" height="18" rx="3"/><path d="M3 11h20M9 3v4M17 3v4"/><circle cx="21" cy="21" r="6" fill="#f28c28" stroke="none"/><path d="M21 18v6M18 21h6" stroke="#fff" stroke-width="2.2"/></svg>',
    cal: '<svg viewBox="0 0 28 28" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="22" height="19" rx="3"/><path d="M3 11h22M9 3v4M19 3v4"/><path d="M8 15h2M13 15h2M18 15h2M8 19h2M13 19h2" stroke-width="2.4"/></svg>',
    calSmall: '<svg viewBox="0 0 28 28" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="22" height="19" rx="3"/><path d="M3 11h22M9 3v4M19 3v4"/><path d="M8 15h2M13 15h2M18 15h2M8 19h2M13 19h2" stroke-width="2.4"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  };
  function inLine() { try { return !!(window.liff && liff.isInClient && liff.isInClient()); } catch (e) { return false; } }
  function dispDateLong(ymd) { var d = ymdToDate(ymd); return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WD[d.getDay()] + '）'; }
  function lastDayOf(ym) { var p = ym.split('-'); return new Date(+p[0], +p[1], 0).getDate(); }
  /**
   * 残り回数の2か月分（2026-09-24 にん）。
   * 当月：残り回数（月末まで。使わなかった分は翌月へ）。翌月（解禁後だけ）：翌月分の正規分 − 翌月分から使った分（繰越は足さず注記だけ。当月の残りがまだ動くため）
   */
  function countRows(r) {
    var s = r.student, thisM = r.thisMonth, nextM = r.nextMonth, mc = Number(s.monthlyCount || 0), adv = Number(s.advance || 0);
    var thisLabel = dispMonth(thisM), nextLabel = dispMonth(nextM), eom = Number(thisM.split('-')[1]) + '/' + lastDayOf(thisM);
    var rows = [h('div', { class: 'cnt' }, [h('span', { class: 'm' }, [thisLabel]), h('span', { class: 'n' }, ['あと ', h('b', {}, [String(s.remaining)]), ' 回'])]),
      startNote(r) || h('div', { class: 'muted small' }, ['（' + eom + 'まで' + (s.remaining > 0 ? '。使わなかった分は' + nextLabel + 'へ' : '') + '）'])];
    if (r.nextOpen) {
      var n = Math.max(0, mc - adv);
      var note = adv > mc ? '（' + nextLabel + '分' + mc + '回と、' + thisLabel + 'の残りから ' + (adv - mc) + ' 回を予約済み）'
        : '（' + nextLabel + '分' + mc + '回' + (adv > 0 ? 'のうち' + adv + '回は予約済み' : '') + (s.remaining > 0 ? '。' + thisLabel + 'の残りが繰り越されます' : '') + '）';
      rows.push(h('div', { class: 'sep' }));
      rows.push(h('div', { class: 'cnt' }, [h('span', { class: 'm' }, [nextLabel]), h('span', { class: 'n' }, ['あと ', h('b', {}, [String(n)]), ' 回'])]));
      rows.push(h('div', { class: 'muted small' }, [note]));
    }
    return rows;
  }
  /**
   * 始まりの月（2026年12月）だけの説明（2026-12-13 にん）：12月の残りは、12月のレッスンには LINE のメッセージで、1月のレッスンにはこの画面で使う。
   * 12月の日はこの画面から予約できないので、「12月 あと n 回」だけだと使い方が分からないため。残りが 0 回の方と、1月からは出さない（いつもの一行に戻る）
   */
  function startNote(r) {
    if (r.thisMonth !== '2026-12' || !(r.student.remaining > 0)) return null;
    var next = dispMonth(r.nextMonth), from = '';
    if (!r.nextOpen && r.releaseDay) {
      var p = r.thisMonth.split('-');
      from = dispDateLong(p[0] + '-' + p[1] + '-' + ('0' + r.releaseDay).slice(-2)) + ' ' + String(r.releaseTime || '').replace(/^0/, '') + ' から、';
    }
    return h('div', { class: 'muted small' }, [
      h('div', {}, ['・' + dispMonth(r.thisMonth) + 'のレッスンに使うとき：これまでどおり、LINE のメッセージでご連絡ください。']),
      h('div', {}, ['・' + next + 'のレッスンに使うとき：' + from + 'この画面の予約で使用できます。']),
      h('div', {}, ['使わなかった分は、' + next + 'に繰り越されます。']),
    ]);
  }
  /** 解禁前の一行：「12月分の予約は 11月15日（日）9:00 から受け付けます」（設定の解禁日・時刻から） */
  function releaseNote(r) {
    if (r.nextOpen || !r.releaseDay) return null;
    var p = r.thisMonth.split('-'), rel = p[0] + '-' + p[1] + '-' + ('0' + r.releaseDay).slice(-2);
    return msg(dispMonth(r.nextMonth) + '分の予約は ' + dispDateLong(rel) + ' ' + r.releaseTime.replace(/^0/, '') + ' から受け付けます', 'info');
  }
  /** 始まりの時期だけの案内（2026-12-13 にん）：これまでの振替の残りは 0 回から始まるので、残りのある方に知らせてもらう。2027-01-31 まで出す（日付が来たら出なくなる） */
  function carryNote() {
    if (todayYmd() > '2027-01-31') return null;
    return h('p', { class: 'muted small', style: 'margin:-2px 2px 12px' }, ['これまでの振替の残りがある方は、LINE のメッセージでお知らせください（確認のうえ、回数を追加します）。']);
  }
  function screenHome(pre) {
    S.page = 'home';
    if (!pre) busy('ホーム', '読み込み中…');
    (pre ? Promise.resolve(pre) : api('count', { studentId: S.current.id })).then(function (r) {
      if (!r.ok) return screenError(r.error, true);
      var s = r.student;
      S.page = 'home';
      render('ホーム', [
        kidTabs(),
        kyukaiNote(s),
        pendingNote(),
        recentWho(r),
        hideCnt(s) ? null : h('div', { class: 'card counts' }, countRows(r)),
        hideCnt(s) ? null : carryNote(),
        h('button', { class: 'btn big', onclick: goBook }, [h('span', { class: 'ic', html: ICON.calPlus }), h('span', { class: 'lbl' }, ['レッスンを予約する']), h('span', { class: 'ic', html: ICON.chev })]),
        h('button', { class: 'btn sub big', onclick: goList }, [h('span', { class: 'ic', html: ICON.cal }), h('span', { class: 'lbl' }, ['予約の確認・振替']), h('span', { class: 'ic', html: ICON.chev })]),
        h('h3', { class: 'sec' }, ['これからの予約']),
        r.upcoming.length ? h('div', {}, r.upcoming.map(function (b, i) {
          return h('div', { class: 'card up' }, [
            i === 0 ? h('span', { class: 'badge' }, ['次回']) : null,
            h('div', { class: 'when' }, [dispDateLong(b.date) + ' ' + hm(b.start)]),
            h('div', { class: 'teacher' }, [b.teacherName + '先生']),
            h('div', { class: 'muted' }, [(b.online ? 'オンライン' : b.store) + '・' + b.course]),
            h('div', { class: 'dl' }, [h('span', { class: 'ic', html: ICON.calSmall }), h('div', {}, [h('div', { class: 'muted small' }, ['振替・キャンセル期限']), h('div', { class: 'dlv' }, [deadlineLong(b.deadline) + 'まで'])])]),
          ]);
        })) : (releaseNote(r) || h('p', { class: 'muted' }, ['予約はありません'])),   // 空で解禁前のときだけ、解禁の一行（にん）
        h('p', { class: 'muted small' }, ['期限を過ぎると、レッスン1回分を消化します。']),
      ]);
    });
  }
  /** 兄弟の2人目がスクールの確認待ちのとき、ホームの上に1行（2026-10-01） */
  function pendingNote() {
    var p = S.registration && S.registration.pending || [];
    return p.length ? msg(p.map(function (x) { return x.kana; }).join('・') + ' さんのご登録は、スクールで確認中です。', 'info') : null;
  }
  /** 登録から30日は、ホームの上に「○○さんとして登録しました」と固定のレッスンを出す（本人が間違いに気づけるように。2026-10-01 にん） */
  function recentWho(r) {
    var d = r.profile && r.profile.linkedOn;
    if (!d || (Date.now() - ymdToDate(d).getTime()) > 30 * 24 * 3600 * 1000) return null;
    var dd = ymdToDate(d);
    return whoCard(r.student, r.profile, r.student.family + ' ' + r.student.given + ' さんとして登録しました（' + (dd.getMonth() + 1) + '/' + dd.getDate() + '）');
  }
  function deadlineLong(dt) { var d = new Date(dt.replace(' ', 'T')); return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WD[d.getDay()] + '）' + hm(d.getHours() * 60 + d.getMinutes()); }
  function goHome() { S.book = null; screenHome(); }
  /**
   * 予約できる先生が 1 人も出せないとき。翌月分の受付がまだなら（受付中の月が今月だけ）、いつから受け付けるかを出して、ホームへ戻れるようにする。
   * 受付を始める前の初回登録の期間（2026-12-12〜14）は今月の枠がなく、全員がここに来る（2026-12-11 にん）
   */
  function screenNoTeachers(r) {
    S.book = null;
    var ms = r.months || [];
    if (ms.length !== 1 || !r.releaseDay) return screenError('ご予約いただける先生の出勤がありません。お問い合わせください。', true, 'レッスン予約');
    var rel = ms[0] + '-' + ('0' + r.releaseDay).slice(-2);
    render('レッスン予約', [
      msg('今月は、画面から予約できる日がありません。' + dispMonth(addMonths(ms[0], 1)) + '分の予約は ' + dispDateLong(rel) + ' ' + String(r.releaseTime || '').replace(/^0/, '') + ' から受け付けます。', 'info'),
      h('button', { class: 'btn sub', onclick: goHome }, ['ホームへ戻る']),
      contactLine(),
    ]);
  }
  /** ホームの「レッスンを予約する」。前回の先生一覧が端末にあれば先に出し、最新の一覧が届いたら差し替える（p=book で開いたときと同じ速さ） */
  function goBook() {
    var id = S.current.id, c = null;
    try { c = JSON.parse(localStorage.getItem(TEACHERS_KEY) || 'null'); } catch (e) { }
    if (!(c && c.studentId === id && c.teachers && c.teachers.length && Date.now() - c.at <= 30 * 24 * 3600 * 1000)) return startBooking(null);
    startBookingState(null);
    S.book.provisional = true; S.book.teachers = c.teachers;
    drawTeachers();
    api('teachers', { studentId: id, originalId: '' }).then(function (r) {
      if (!r.ok) { S.book = null; return screenError(r.error, r.code === 'status', 'レッスン予約'); }
      if (!r.teachers.length) return screenNoTeachers(r);
      settleProvisional(r);
    });
  }

  // （お問い合わせの画面は 2026-10-16 にやめた。相談は LINE のトークで。contactLine() の一行だけ残す）

  // ---------- マイページ（2026-10-01 にん。フェーズ1：表示だけ。電話番号の変更は 2026-10-09 にやめた） ----------
  function screenMypage() {
    S.page = 'mypage';
    busy('マイページ', '読み込み中…');
    api('mypage', { studentId: S.current.id }).then(function (r) {
      if (!r.ok) return screenError(r.error, true);
      var row = function (label, value) { return h('div', { class: 'kv' }, [h('div', { class: 'muted small' }, [label]), h('div', {}, [value || '—'])]); };
      render('マイページ', [
        h('div', { class: 'card' }, [
          row('お名前', r.family + ' ' + r.given),
          row('フリガナ', r.kana),
          row('教室', r.store),
          row('コース', r.course || '確認中'),
          r.fixed.length ? h('div', { class: 'kv' }, [h('div', { class: 'muted small' }, ['固定のレッスン'])].concat(r.fixed.map(function (f) { return h('div', {}, [fixedText(f)]); }))) : null,
        ]),
        h('p', { class: 'muted small' }, ['お名前の変更は、この LINE のトークにメッセージでご連絡ください。']),
        h('button', { class: 'btn sub', onclick: goHome }, ['ホームへ']),
      ]);
    });
  }

  // ---------- これまでのレッスン（2026-10-01 にん。直近3か月。読むだけ） ----------
  function screenHistory() {
    S.page = 'history';
    busy('これまでのレッスン', '読み込み中…');
    api('history', { studentId: S.current.id }).then(function (r) {
      if (!r.ok) return screenError(r.error, true);
      var list = r.items.filter(function (x) { return !(r.hideCount && x.type === 'count'); }).map(function (x) {
        if (x.type === 'count') {
          return h('div', { class: 'card hist count' }, [
            h('div', { class: 'when' }, [dispDateLong(x.date) + '　' + x.kind + ' ' + (x.delta > 0 ? '+' : '') + x.delta + (x.col === '先使い' ? '（先使い）' : '')]),
            x.note ? h('div', { class: 'muted small' }, ['理由：' + x.note]) : null,
          ]);
        }
        var kind = x.kind === '振替' && x.toDate ? '振替（→' + (ymdToDate(x.toDate).getMonth() + 1) + '/' + ymdToDate(x.toDate).getDate() + ' ' + hm(x.toStart) + '）' : x.kind;
        return h('div', { class: 'card hist' }, [
          h('div', { class: 'row-between' }, [h('div', { class: 'when' }, [dispDateLong(x.date) + ' ' + hm(x.start)]), h('span', { class: 'kind k-' + x.kind }, [kind])]),
          h('div', { class: 'muted small' }, [x.teacherName + '先生・' + x.store]),
        ]);
      });
      render('これまでのレッスン', [
        h('p', { class: 'muted small' }, [dispMonth(r.from.substring(0, 7)) + 'からの記録です（新しい順）。これからの予約は「予約の確認・振替」から。']),
        list.length ? h('div', {}, list) : h('p', { class: 'muted' }, ['まだ記録はありません']),
        h('button', { class: 'btn sub', onclick: goHome }, ['ホームへ']),
      ]);
    });
  }

  // ---------- 予約一覧（画面⑥） ----------
  /** ボタンから一覧を開くときはこちら（onclick に screenList を直接渡すと、クリックの情報が pre に入ってしまう） */
  function goList() { screenList(); }
  function screenList(pre) {
    S.page = 'list';
    if (!pre) busy('予約の確認・振替', '読み込み中…');
    (pre ? Promise.resolve(pre) : api('list', { studentId: S.current.id })).then(function (r) {
      if (!r.ok) return screenError(r.error);
      S.current = r.student;
      var items = r.bookings.map(function (b) {
        var dl = b.deadline.substring(5, 16).replace('-', '/').replace(' ', ' ');
        return h('div', { class: 'card list-item' }, [
          // 時間を調整した予約（lengthChanged。2026-12-22）は、終わりの時刻も出す（コースの長さと違うため）
          h('div', { style: 'font-weight:700' }, [dispDate(b.date) + ' ' + hm(b.start) + (b.lengthChanged ? '〜' + hm(b.end) : '') + '　' + b.course.replace(/マンツーマン/, 'マンツーマン')]),
          h('div', { class: 'muted' }, [b.teacherName + '先生・' + (b.online ? 'オンライン' : b.store)]),
          // 時間を調整した予約は「振替する」を出さない（振替すると長さがコースの分に戻るため。サーバーも断る）。キャンセルは出す
          b.editable ? h('div', { class: 'btns' }, [
            b.lengthChanged ? null : h('button', { class: 'btn sub', onclick: function () { startBooking(b); } }, ['振替する']),
            h('button', { class: 'btn sub', onclick: function () { confirmCancel(b); } }, ['キャンセル']),
          ]) : null,
          b.editable && b.lengthChanged ? h('div', { class: 'muted small' }, ['この予約は時間を調整しているため、変更は LINE のメッセージでご連絡ください。']) : null,
          // オンラインに変える／対面に戻す（2026-10-21 B-2 社長確定。期限は振替と同じ）
          b.editable ? h('div', { class: 'btns' }, [h('button', { class: 'btn ghost', onclick: function () { confirmOnline(b); } }, [b.online ? '対面に戻す' : 'オンラインに変える'])]) : null,
          // 欠席を連絡する（2026-12-16）：期限を過ぎて、まだ始まっていない予約だけ。「キャンセル」と同じ枠つきのボタン（文字だけだと気づきにくい）
          b.absentable ? h('div', { class: 'btns' }, [h('button', { class: 'btn sub', onclick: function () { confirmAbsent(b); } }, ['欠席を連絡する'])]) : null,
          h('div', { class: 'muted small' }, [b.editable ? '変更は ' + deadlineText(b.deadline) + ' まで'
            : b.absentable ? '振替・キャンセルの期限を過ぎています。お休みするときは「欠席を連絡する」を押してください'
            : '変更期限を過ぎています。ご相談はLINEのメッセージでお願いします']),
        ]);
      });
      render('予約の確認・振替', [
        kyukaiNote(r.student),
        hideCnt(r.student) ? null : h('div', { class: 'muted small', style: 'margin-bottom:8px' }, ['今月あと ' + r.student.remaining + ' 回']),
        items.length ? h('div', {}, items) : h('p', { class: 'muted' }, ['これからの予約はありません。']),
        msg('振替・キャンセルの期限を過ぎてお休みするときは、その予約の「欠席を連絡する」を押してください' + (hideCnt(r.student) ? '。' : '（回数は戻りません）。') + 'レッスンの開始時刻を過ぎたあとや、そのほかのご相談は、LINEのメッセージでお願いします。', 'warn'),
      ]);
    });
  }
  function deadlineText(dt) { var d = new Date(dt.replace(' ', 'T')); return (d.getMonth() + 1) + '/' + d.getDate() + '（' + WD[d.getDay()] + '）' + hm(d.getHours() * 60 + d.getMinutes()); }

  function confirmOnline(b) {
    var on = !b.online;
    sheet(dispDate(b.date) + ' ' + hm(b.start) + ' ' + b.teacherName + '先生 の予約を' + (on ? 'オンラインに変えます' : '対面（' + b.store + '）に戻します') + '。' + (hideCnt() ? '' : '回数は動きません。') + 'よろしいですか？', [
      { label: on ? 'オンラインに変える' : '対面に戻す', onclick: function () {
        busy('予約の確認・振替', '変えています…', true);
        api('setOnline', { studentId: S.current.id, bookingId: b.id, online: on }).then(function (r) {
          if (!r.ok) { render('予約の確認・振替', [msg(r.error, 'err'), h('button', { class: 'btn sub', onclick: goList }, ['一覧に戻る'])]); return; }
          goList();
        });
      } },
    ]);
  }
  function confirmCancel(b) {
    sheet(dispDate(b.date) + ' ' + hm(b.start) + ' ' + b.teacherName + '先生 の予約をキャンセルします。' + (hideCnt() ? '' : '回数は1回戻ります。') + 'よろしいですか？', [
      { label: 'キャンセルする', danger: true, onclick: function () {
        busy('予約の確認・振替', 'キャンセルしています…', true);
        api('cancel', { studentId: S.current.id, bookingId: b.id }).then(function (r) {
          if (!r.ok) { render('予約の確認・振替', [msg(r.error, 'err'), h('button', { class: 'btn sub', onclick: goList }, ['一覧に戻る'])]); return; }
          S.current = r.student;
          render('予約の確認・振替', [msg(hideCnt(r.student) ? 'キャンセルしました。' : 'キャンセルしました。回数は1回戻ります（今月あと ' + r.student.remaining + ' 回）', 'ok'), h('button', { class: 'btn', onclick: goList }, ['一覧に戻る'])]);
        });
      } },
    ]);
  }

  /** 欠席の連絡（2026-12-16）。運営の「期限後欠席」と同じになる。残り回数を出さない方（hideCnt）には回数の話をしない */
  function confirmAbsent(b) {
    sheet(dispDate(b.date) + ' ' + hm(b.start) + ' ' + b.teacherName + '先生 のレッスンの欠席を連絡します。' + (hideCnt() ? '変更期限を過ぎています。' : '変更期限を過ぎているため、回数は戻りません。') + '連絡したあとは、この画面から取り消せません。よろしいですか？', [
      { label: '欠席を連絡する', danger: true, onclick: function () {
        busy('予約の確認・振替', '連絡しています…', true);
        api('absent', { studentId: S.current.id, bookingId: b.id }).then(function (r) {
          if (!r.ok) { render('予約の確認・振替', [msg(r.error, 'err'), h('button', { class: 'btn sub', onclick: goList }, ['一覧に戻る'])]); return; }
          S.current = r.student;
          render('予約の確認・振替', [msg('欠席の連絡を受け付けました。', 'ok'), h('button', { class: 'btn', onclick: goList }, ['一覧に戻る'])]);
        });
      } },
    ]);
  }

  // ---------- 予約の流れ（画面②〜⑤） ----------
  /**
   * 予約の流れの状態（2026-10-21 社長確定：1 回ずつ。docs/screen-line.md 8章）。
   * wishDate：選んだ日（1 つ）、wishBands：時間帯（1 つだけ。2026-12-10 社長。配列のまま持つ。午前／午後／夕方／夜）、cands：候補（おすすめ順 6 件まで）、pick：選んだ候補の番号、online：「オンラインで受ける」
   * keep：「続けてもう1回」で引き継ぐもの（先生・月・時間帯）。日は選び直す（1日1回）
   */
  function startBookingState(original, keep) {
    S.page = 'book';
    S.book = { mode: original ? '振替' : '通常', original: original, teacherIds: keep ? keep.teacherIds.slice() : [], month: keep ? keep.month : '', months: [],
      wishDate: '', wishBands: keep ? keep.bands.slice(0, 1) : [], bandNote: '', cands: [], pick: -1, online: original ? !!original.online : false,
      days: {}, cal: {}, pre: null, provisional: false, waiting: false, touched: !!keep };
  }
  function startBooking(original, pre, keep) {
    startBookingState(original, keep);
    screenTeachers(pre);
  }

  function screenTeachers(pre) {
    var B = S.book;
    if (!pre) busy(B.mode === '振替' ? '振替：先生を選ぶ' : 'レッスン予約', '読み込み中…');
    (pre ? Promise.resolve(pre) : api('teachers', { studentId: S.current.id, originalId: B.original ? B.original.id : '' })).then(function (r) {
      if (!r.ok) return screenError(r.error, r.code === 'status', 'レッスン予約');
      if (!r.teachers.length) return screenNoTeachers(r);
      applyTeachers(r);
      drawTeachers();
      prefetchCalendar();
      if (!B.pre) loadPhotos();
    });
  }
  function applyTeachers(r) {
    var B = S.book;
    B.teachers = r.teachers; B.months = r.months; B.releaseDay = r.releaseDay; B.releaseTime = r.releaseTime;
    B.originalNoSelf = r.originalNoSelf || null;   // 振替の元の先生が「生徒さんの画面に出さない」先生（2026-12-15）。その先生は選ばずに始め、案内を 1 行出す
    if (!B.month) {
      B.month = B.original ? B.original.date.substring(0, 7) : r.months[0];
      // 今月の回数を使い切っていて、来月の受付が始まっているなら、最初から来月を開く（2026-09-20 にん決定）。
      // 今月のままだと「すべて予約済みです」と日付のないカレンダーが出て、› で来月へ進めることに気づきにくい
      if (!B.original && r.months.length > 1 && monthUsedUp(r, r.months[0])) { B.month = r.months[1]; B.autoNext = true; }
    }
    if (r.months.indexOf(B.month) < 0) B.month = r.months[0];
    // 先出しの画面で選びかけていたら、その選択を残す（一覧から消えた先生だけ外す）
    if (B.touched) B.teacherIds = B.teacherIds.filter(function (id) { return r.teachers.some(function (t) { return t.id === id; }); });
    else if (!B.teacherIds.length) B.teacherIds = r.preselected.slice();
    if (!B.original) saveTeachersCache(S.current.id, r.teachers);
    planSet(r.plan);
  }

  /** その月に使える回数が残っていないか。計算用データがあれば GAS と同じ式（bookingLimit）で、なければ残り回数で見る */
  function monthUsedUp(r, month) {
    var st = r.plan && r.plan.student;
    if (st && typeof bookingLimit === 'function') return bookingLimit(month, st) <= 0;
    return !!S.current && Number(S.current.remaining) <= 0;
  }

  // ---------- 空き状況・提案・変更を、端末の中で計算する ----------
  // GAS の入口が不安定なので、GAS を通るのは立ち上げ（先生一覧）と確定だけにする（2026-09-20）。
  // 計算は GAS と同じファイル（web/logic/Teian.js は gas/logic/Teian.js の写し）。材料は先生一覧の応答に同梱されてくる（plan）。
  // 材料は届いた時点の写しなので、10分を過ぎたら使わずに GAS に聞く。確定のときは GAS が最新のデータで再チェックする。
  // URL に ?local=0 を付けると、端末内の計算を使わない（比べるとき用）
  var PLAN_MAX_AGE = 10 * 60 * 1000;
  function addDaysYmd(ymd, n) { var p = ymd.split('-'); var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n)); return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2); }
  /**
   * 使える回数の表示（正規分・繰越の内訳つき。にん 9/23）。今月は「今月あと n 回」、翌月は「○月に使える回数 n 回」
   * 内訳は端末内の材料（plan）があるときだけ。なければ回数だけ
   */
  function countLabel(month, limit) {
    if (hideCnt()) return null;   // 残り回数を出さない設定の方（2026-12-15）
    var B = S.book, pst = B.plan && B.plan.student, isCur = month === B.months[0];
    var head = isCur ? '今月あと ' : dispMonth(month) + 'に使える回数 ';
    if (pst && typeof countBreakdown === 'function') {
      var booked = B.plan.bookings.filter(function (b) { return b.studentId === pst.id && b.state === '予約中' && b.date.substring(0, 7) === month; }).length;
      var bd = countBreakdown(month, pst, booked);
      return h('div', { style: 'white-space:nowrap' }, [head, h('b', {}, [String(bd.limit)]), ' 回', h('span', { class: 'muted small' }, ['（正規分 ' + bd.regular + '・繰越 ' + bd.carry + '）'])]);
    }
    var n = limit !== undefined ? limit : S.current.remaining;
    return h('div', { style: 'white-space:nowrap' }, [head, h('b', {}, [String(n)]), ' 回']);
  }
  function planSet(plan) {
    var B = S.book;
    B.plan = null;
    if (!plan || !plan.student) return;
    var sid = plan.student.id;
    B.plan = {
      builtAt: plan.builtAt, student: plan.student, teachers: plan.teachers, settings: plan.settings,
      slots: plan.slots.map(function (x) { return { date: x[0], teacherId: x[1], store: x[2], start: x[3], end: x[4] }; }),
      bookings: plan.bookings.map(function (x) { return { id: x[0], studentId: x[1] ? sid : '', teacherId: x[2], date: x[3], start: x[4], end: x[5], state: x[6], store: x[7] || '', online: !!x[8] }; }),
      // 教室の数（2026-12-25。logic-teian.md 14章）：上限・例外の時間帯と、教室を使う予約の時刻だけ。上限のない店舗・古い API では null（見ない）
      room: plan.room ? { store: plan.room.store, rooms: plan.room.rooms, rules: plan.room.rules, uses: plan.room.uses.map(function (x) { return { date: x[0], start: x[1], end: x[2], id: x[3] }; }) } : null,
    };
    B.planAt = Date.now();
  }
  function planOk() {
    var B = S.book;
    return !!(B && B.plan && typeof tnTopCandidates === 'function' && typeof bookingLimit === 'function' && qs.get('local') !== '0' && Date.now() - B.planAt < PLAN_MAX_AGE);
  }
  /** いまの日本時間。端末の時計や時差に頼らず、GAS の時刻＋経過で出す */
  function planNow() {
    var B = S.book;
    var d = new Date(B.plan.builtAt + (Date.now() - B.planAt) + 9 * 3600 * 1000);
    var ymd = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
    return { ymd: ymd, minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  function planInput(p) {
    var P = S.book.plan;
    var original = p.originalId ? P.bookings.filter(function (b) { return b.id === p.originalId; })[0] || { id: p.originalId } : null;
    return { mode: original ? '振替' : '通常', student: P.student, teacherIds: p.teacherIds || [], teachers: P.teachers,
      wishDates: p.wishDates || [], wishBands: p.wishBands || [], targetMonth: String(p.month), slots: P.slots, bookings: P.bookings,
      original: original, now: planNow(), settings: P.settings, room: P.room };
  }
  function planRow(r) {
    var t = S.book.plan.teachers.filter(function (x) { return x.id === r.teacherId; })[0];
    return { date: r.date, teacherId: r.teacherId, teacherName: t ? t.name : r.teacherId, store: r.store, start: r.start, end: r.end,
      slotStart: r.slotStart, slotEnd: r.slotEnd, reason: r.reason || '', fromWish: r.fromWish !== false, changed: !!r.changed };
  }
  /** 選ばれていて対象になる、午前も画面から予約できる先生の名前（2026-12-21。core.mjs の earlyTeacherNames と同じ条件） */
  function planEarlyTeachers(input) {
    var s = input.student;
    return input.teachers.filter(function (t) {
      return t.selfEarly && !t.noSelf && t.active && input.teacherIds.indexOf(t.id) >= 0 && t.courses.indexOf(s.course) >= 0 && t.stores.indexOf(s.store) >= 0;
    }).map(function (t) { return t.name; });
  }
  /** API（core.mjs）の calendar・candidates と同じ結果を、端末の中で作る（2026-10-21：propose・alternatives は candidates に置き換えた） */
  var PLAN_ACTIONS = {
    calendar: function (p) {
      var input = planInput(p), s = input.student, month = String(p.month);
      var pre = tnPrecheck(input);
      if (pre) return { ok: true, month: month, blocked: pre.message, code: pre.code, days: {}, count: 0 };
      var dates = [], ym = month.split('-'), last = new Date(Number(ym[0]), Number(ym[1]), 0).getDate();
      for (var d = 1; d <= last; d++) dates.push(month + '-' + ('0' + d).slice(-2));
      var hasSlot = {};
      input.slots.forEach(function (sl) { if (input.teacherIds.indexOf(sl.teacherId) >= 0 && (!sl.store || sl.store === s.store)) hasSlot[sl.date] = true; });   // 店舗が空の枠＝指定なし（どこでも）
      var perDay = {};
      tnCandidates(input, dates).forEach(function (c) { perDay[c.date] = (perDay[c.date] || 0) + 1; });
      // LINE で受け付ける日（2026-12-10）：画面から予約できる時間の外にだけ空きがある日（日曜、午前だけ出勤の平日など）
      var lineDay = {};
      if (input.settings.selfHours) tnCandidates(Object.assign({}, input, { settings: Object.assign({}, input.settings, { selfHours: undefined }) }), dates).forEach(function (c) { if (!perDay[c.date]) lineDay[c.date] = true; });
      // ● 予約済み（2026-10-21）：自分の「予約中」がある日は押せない（1日1回）。振替では元の予約を除く
      var mine = {};
      input.bookings.forEach(function (b) { if (b.studentId === s.id && b.state === '予約中' && !(input.original && b.id === input.original.id)) mine[b.date] = true; });
      var days = {}, today = input.now.ymd, st = input.settings;
      var closed = function (dt) { var dl = addDaysYmd(dt, -st.minLeadDays); return today > dl || (today === dl && input.now.minutes >= st.minLeadMinutes); };   // 最短受付（設定。前日 22:00）を過ぎた日
      dates.forEach(function (dt) { var n = perDay[dt] || 0; days[dt] = dt < today ? 'past' : mine[dt] ? 'mine' : closed(dt) ? (hasSlot[dt] ? 'closed' : 'none') : n >= 3 ? 'ok' : n > 0 ? 'few' : lineDay[dt] ? 'line' : hasSlot[dt] ? 'full' : 'none'; });
      // 午前も画面から予約できる先生（2026-12-21 社長。logic-teian.md 13章。API の calendar と同じ）
      var earlyDays = {};
      if (typeof tnEarlyDay === 'function') dates.forEach(function (dt) { if (tnEarlyDay(input, dt)) earlyDays[dt] = true; });
      return { ok: true, month: month, days: days, count: tnCount(input), limit: bookingLimit(month, s), selfHours: input.settings.selfHours || null, earlyDays: earlyDays, earlyTeachers: planEarlyTeachers(input) };
    },
    candidates: function (p) {
      var input = planInput(Object.assign({}, p, { wishDates: [p.date], wishBands: (p.bands || []).slice(0, 1) }));
      var pre = tnPrecheck(input);
      if (pre) return { ok: false, code: pre.code, error: pre.message };
      return { ok: true, rows: tnTopCandidates(input, String(p.date), (p.bands || []).slice(0, 1), input.settings.maxCandidates).map(planRow), lineBands: tnLineBands(input, String(p.date), (p.bands || []).slice(0, 1)), student: S.current };
    },
  };
  /** 端末の中で計算できればそうする。できなければ（材料がない・古い・計算で例外）GAS に聞く */
  function planApi(action, params, opts) {
    if (!planOk() || !PLAN_ACTIONS[action]) return api(action, params, opts);
    var t0 = Date.now();
    try {
      var res = PLAN_ACTIONS[action](params);
      logApi({ at: Date.now(), action: action + '(端末内)', bg: false, attempt: 1, fails: [], ms: Date.now() - t0, timing: null, error: res.ok ? '' : res.error });
      return Promise.resolve(res);
    } catch (e) {
      console.error('[plan] ' + action + ' を端末内で計算できませんでした。GAS に聞きます', e);
      return api(action, params, opts);
    }
  }

  /** 先生選択の裏で、その月の空き状況を先に取り始める（選び終わるころには届いている） */
  var prefetchTimer = null;
  function calKey() { var B = S.book; return B.teacherIds.slice().sort().join(',') + '|' + B.month + '|' + (B.original ? B.original.id : ''); }
  function prefetchCalendar() {
    var B = S.book;
    if (B.provisional || !B.teacherIds.length) return;
    var key = calKey();
    if (B.pre && B.pre.key === key) return;
    var pre = { key: key, promise: null };
    pre.promise = planApi('calendar', { studentId: S.current.id, teacherIds: B.teacherIds.slice(), month: B.month, originalId: B.original ? B.original.id : '' }, { background: true })
      .catch(function () { if (B.pre === pre) B.pre = null; return null; });
    B.pre = pre;
    pre.promise.then(loadPhotos);   // 写真は空き状況の先読みが終わってから（GAS へ同時に通信を出さない）
  }

  /**
   * 先生の写真。先生選択を出したあと、裏で1回だけ取りに行き、届いたら頭文字のアイコンを写真に差し替える（大きさは同じなので画面は動かない）。
   * 覚えるのは開いている間だけ（sessionStorage）。写真が1枚も登録されていなければ通信しない。
   */
  var photoState = 'none';   // none → loading → done
  function loadPhotos() {
    var B = S.book;
    if (photoState !== 'none' || !B || B.provisional || !S.current) return;
    if (!(B.teachers || []).some(function (t) { return t.hasPhoto; })) return;
    try { var saved = JSON.parse(sessionStorage.getItem('beyond.photos') || 'null'); if (saved) { S.photos = saved; photoState = 'done'; paintPhotos(); return; } } catch (e) { }
    if (fgInflight > 0 || bgCtl) return;   // 他の通信が動いている間は出さない。次の先読みのあとでもう一度試す
    photoState = 'loading';
    api('photos', { studentId: S.current.id }, { background: true }).then(function (r) {
      if (!r || !r.ok) { photoState = 'none'; return; }
      S.photos = r.photos || {}; photoState = 'done';
      try { sessionStorage.setItem('beyond.photos', JSON.stringify(S.photos)); } catch (e) { }
      paintPhotos();
    }).catch(function () { photoState = 'none'; });
  }
  function photoStyle(id) { var u = S.photos && S.photos[id]; return u ? 'background-image:url(' + u + ');background-size:cover;background-position:center;color:transparent' : ''; }
  function paintPhotos() {
    Array.prototype.forEach.call(document.querySelectorAll('.avatar[data-tid]'), function (el) {
      var st = photoStyle(el.getAttribute('data-tid'));
      if (st) el.setAttribute('style', st);
    });
  }
  function schedulePrefetch() {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(prefetchCalendar, 400);
  }
  function drawTeachers() {
    var B = S.book;
    var all = B.teachers.every(function (t) { return B.teacherIds.indexOf(t.id) >= 0; });
    // 2026-09-26 にん：カード全体を押せる・四角のチェック・店舗ごとの出勤・ひとことは区切って1〜2行・下の固定ボタンは「空き日程を見る」＋選択状況
    var cards = [h('div', { class: 'card tcard' + (all ? ' sel' : ''), onclick: function () {
      B.touched = true; B.teacherIds = all ? [] : B.teachers.map(function (t) { return t.id; }); drawTeachers(); schedulePrefetch();
    } }, [h('div', { class: 'row' }, [h('div', { class: 'avatar', style: 'background:#5b8bb8' }, ['✦']), h('div', { class: 'grow' }, [h('h3', {}, ['どの先生でもOK']), h('div', { class: 'muted small' }, ['すべての先生の空き日程を表示'])]), h('div', { class: 'check' }, [all ? '✓' : ''])])])];
    B.teachers.forEach(function (t) {
      var on = B.teacherIds.indexOf(t.id) >= 0;
      cards.push(h('div', { class: 'card tcard' + (on ? ' sel' : ''), onclick: function () {
        B.touched = true;
        if (on) B.teacherIds = B.teacherIds.filter(function (x) { return x !== t.id; }); else B.teacherIds.push(t.id);
        drawTeachers(); schedulePrefetch();
      } }, [h('div', { class: 'row' }, [
        h('div', { class: 'avatar', 'data-tid': t.id, style: photoStyle(t.id) }, [t.name.charAt(0)]),
        h('div', { class: 'grow' }, [h('h3', {}, [t.name + '先生']), h('div', { class: 'muted small stores' }, storeLines(t)),
          t.selfEarly ? h('span', { class: 'pill', style: 'margin-top:4px' }, ['午前も予約できます']) : null]),   // 午前も画面から予約できる先生（2026-12-21）
        h('div', { class: 'check' }, [on ? '✓' : '']),
      ]), t.message ? h('div', { class: 'quote' }, ['「' + t.message + '」']) : null]));
    });
    var body = [h('div', { class: 'row', style: 'gap:8px;margin:2px 0 4px' }, [h('h2', { class: 'h2' }, ['先生を選ぶ']), h('span', { class: 'pill' }, ['複数選択可'])]), h('p', { class: 'muted', style: 'margin:0 0 12px' }, ['選んだ先生の空き日程を表示します。'])].concat(cards);
    if (B.mode === '振替' && B.originalNoSelf) body.unshift(msg(B.originalNoSelf.name + '先生の別の時間をご希望のときは、LINE のメッセージでご連絡ください。', 'info'));
    if (B.mode === '振替') body.unshift(msg('振替：' + dispDate(B.original.date) + ' ' + hm(B.original.start) + ' ' + B.original.teacherName + '先生 の予約を別の日時に動かします', 'info'));
    var n = B.teacherIds.length;
    render(B.mode === '振替' ? '振替：先生を選ぶ' : 'レッスン予約', body, [
      h('div', { class: 'foot-status' + (n ? '' : ' muted') }, [n ? '先生を' + n + '人選択中' : '先生を選んでください']),
      h('button', { class: 'btn', disabled: !n, onclick: function () {
        // 先出し中（init がまだ返っていない）なら、返るのを待ってからカレンダーへ進む
        if (B.provisional) { B.waiting = true; busy('空き状況', '読み込み中…'); return; }
        screenCalendar();
      } }, ['空き日程を見る', h('span', { class: 'chev' }, ['›'])]),
      B.mode === '振替' ? h('button', { class: 'btn ghost', onclick: goList }, ['← 一覧に戻る']) : null,
    ]);
  }

  /** 先生カードの出勤：店舗ごとに「昭島校：月・金」。古い控え（stores なし）は workdays の文字列で */
  function storeLines(t) {
    if (t.stores && t.stores.length) return t.stores.map(function (x) { return h('div', {}, [x.store + '：' + x.weekdays.join('・')]); });
    return [h('div', {}, [(t.workdays || '') + 'に出勤'])];
  }

  function screenCalendar() {
    var B = S.book;
    var key = calKey();
    var promise = (B.pre && B.pre.key === key) ? B.pre.promise
      : planApi('calendar', { studentId: S.current.id, teacherIds: B.teacherIds.slice(), month: B.month, originalId: B.original ? B.original.id : '' });
    if (!(B.pre && B.pre.key === key)) B.pre = { key: key, promise: promise };
    busy('空き状況', '読み込み中…');
    promise.then(function (r) {
      if (!r) {   // 先読みが中断されていたら本番で取り直す
        B.pre = null;
        return planApi('calendar', { studentId: S.current.id, teacherIds: B.teacherIds.slice(), month: B.month, originalId: B.original ? B.original.id : '' }).then(function (r2) {
          if (!r2.ok) return screenError(r2.error);
          B.cal[B.month] = r2; drawCalendar();
        });
      }
      if (!r.ok) { B.pre = null; return screenError(r.error); }
      B.cal[B.month] = r;
      drawCalendar();
    });
  }
  // 時間帯（4 区分。logic-teian.md 10章の tnBand_ と同じ境界。2026-12-10 社長：午前と午後の境を 13:00 に）
  var BANDS = [['午前', '〜13:00', 0, 780], ['午後', '13:00〜16:00', 780, 960], ['夕方', '16:00〜18:00', 960, 1080], ['夜', '18:00〜', 1080, 1440]];
  var LINE_ONLY = 'この時間帯は LINE からご予約ください。';
  /** その日・その時間帯は、画面から予約できない（LINE のメッセージで受け付ける）か。selfHours＝曜日ごとの [開始分, 終了分]（2026-12-10。logic-teian.md 11章。tnLineBands と同じ判定） */
  // early＝午前も画面から予約できる先生に枠がある日（2026-12-21。開始を 0 にして見る。logic-teian.md 13章）
  function lineOnlyBand(selfHours, ymd, band, early) {
    if (!selfHours) return false;
    var w = selfHours[WD[ymdToDate(ymd).getDay()]], m = (S.current && S.current.courseMinutes) || 45;
    if (w && early) w = [0, w[1]];
    return !w || Math.max(w[0], band[2]) > Math.min(w[1] - m, band[3] - 1);
  }
  /** カレンダーの下の案内：画面から予約できる時間（設定から作る） */
  function selfHoursNote(sh, earlyTeachers) {
    if (!sh) return null;
    var span = function (w) { return hm(w[0]) + '〜' + hm(w[1]); };
    var wk = ['月', '火', '水', '木', '金'], same = wk.every(function (d) { return sh[d] && sh['月'] && sh[d][0] === sh['月'][0] && sh[d][1] === sh['月'][1]; });
    var ok = [], line = [];
    if (same) ok.push('平日 ' + span(sh['月'])); else wk.forEach(function (d) { if (sh[d]) ok.push(d + '曜 ' + span(sh[d])); else line.push(d + '曜日'); });
    if (sh['土']) ok.push('土曜 ' + span(sh['土'])); else line.push('土曜日');
    if (!sh['日']) line.push('日曜日'); else ok.push('日曜 ' + span(sh['日']));
    // 見出し＋1 行に 1 つ、の 2 つの囲みに（2026-12-16 にん：2 行の文だと、折り返しで切れ目が分かりにくい）
    return h('div', { class: 'selfnote' }, [
      h('div', { class: 'sn' }, [h('div', { class: 'sn-t' }, ['この画面から予約できる時間'])].concat(ok.map(function (x) {
        var i = x.indexOf(' ');
        return h('div', { class: 'sn-r' }, [h('span', { class: 'sn-d' }, [x.substring(0, i)]), h('b', {}, [x.substring(i + 1)])]);
      }), earlyNote(sh, earlyTeachers))),
      h('div', { class: 'sn' }, [h('div', { class: 'sn-t' }, ['LINE のメッセージで予約する時間']),
        h('div', {}, [(line.length ? line.join('・') + 'と、' : '') + '上の時間以外'])]),
    ]);
  }
  /** 午前も画面から予約できる先生の一行（2026-12-21 社長）。平日（月）の開始が 0 や設定なしのときは出さない */
  function earlyNote(sh, names) {
    if (!names || !names.length || !sh['月'] || !sh['月'][0]) return [];
    return [h('div', { class: 'small', style: 'margin-top:4px' }, [names.map(function (n) { return n + '先生'; }).join('・') + 'は、平日 ' + hm(sh['月'][0]) + ' より前の時間も、この画面から予約できます。'])];
  }
  /** 画面③：日を 1 つ選び、その日の時間帯を 1 つ選ぶ（docs/screen-line.md 8.2。時間帯は 1 つだけ＝2026-12-10 社長） */
  function drawCalendar() {
    var B = S.book, r = B.cal[B.month];
    var names = B.teachers.filter(function (t) { return B.teacherIds.indexOf(t.id) >= 0; }).map(function (t) { return t.name; });
    var title = (names.length > 2 ? names.slice(0, 2).join('・') + ' 他' : names.join('・')) + '先生の空き状況';
    var mi = B.months.indexOf(B.month);
    var today = todayYmd();
    var selectedDay = B.wishDate && B.wishDate.substring(0, 7) === B.month ? B.wishDate : '';

    var grid = [];
    WD.forEach(function (w) { grid.push(h('div', { class: 'wd' }, [w])); });
    var first = ymdToDate(B.month + '-01');
    for (var i = 0; i < first.getDay(); i++) grid.push(h('div'));
    Object.keys(r.days).sort().forEach(function (ymd) {
      var st = r.days[ymd], on = B.wishDate === ymd, past = ymd < today || st === 'past';
      var mk = st === 'ok' ? '○' : st === 'few' ? '△' : st === 'full' ? '×' : st === 'closed' ? '−' : st === 'mine' ? '●' : st === 'line' ? 'L' : '';
      var d = h('div', { class: 'd ' + st + (on ? ' on' : '') + (past ? ' past' : ''), onclick: function () {
        if (st === 'line' && !past) { B.wishDate = ''; B.dayNote = dispDate(ymd) + ' は、LINE のメッセージでご予約ください。'; drawCalendar(); return; }   // 画面から予約できない日（2026-12-10）
        B.dayNote = '';
        if (!(st === 'ok' || st === 'few') || past) return;
        B.wishDate = on ? '' : ymd;   // 日は 1 つだけ（2 つ目を押すと前の日は外れる）
        B.bandNote = ''; drawCalendar();
      } }, [h('span', {}, [String(Number(ymd.substring(8)))]), h('span', { class: 'mk' }, [mk])]);
      grid.push(d);
    });

    var bandBtns = BANDS.map(function (b) {
      var on = B.wishBands.indexOf(b[0]) >= 0;
      return h('button', { class: 'chip band' + (on ? ' on' : ''), onclick: function () {
        B.wishBands = on ? [] : [b[0]];   // 時間帯は 1 つだけ（別のものを押すと、前のものは外れる。日と同じ）
        B.bandNote = ''; drawCalendar();
      } }, [b[0], h('span', { class: 'sub' }, [b[1]])]);
    });

    // 選んだ時間帯のうち、この日は LINE のメッセージで受け付けるもの（2026-12-10）。全部がそうなら、先へ進むボタンは押せない
    var lineSel = selectedDay ? BANDS.filter(function (b) { return B.wishBands.indexOf(b[0]) >= 0 && lineOnlyBand(r.selfHours, selectedDay, b, !!(r.earlyDays && r.earlyDays[selectedDay])); }).map(function (b) { return b[0]; }) : [];
    var body = [
      h('button', { class: 'btn ghost', style: 'text-align:left;padding:4px 0', onclick: drawTeachers }, ['← 先生を選び直す']),
      // 振替のときは、動かす元の予約をここにも出す（2026-11-12 にん。先生を選ぶ画面と同じ文）
      B.mode === '振替' ? msg('振替：' + dispDate(B.original.date) + ' ' + hm(B.original.start) + ' ' + B.original.teacherName + '先生 の予約を別の日時に動かします', 'info') : null,
      h('div', { class: 'row between', style: 'flex-wrap:wrap' }, [h('div', { style: 'white-space:nowrap' }, ['行ける日を', h('b', {}, ['1つ']), '選んでください']), countLabel(B.month, r.limit)]),
      r.blocked ? msg(r.blocked, 'warn') : null,
      (B.autoNext && B.month === B.months[1] && !r.blocked) ? msg(hideCnt() ? dispMonth(B.months[0]) + 'のこれ以上のご予約は、LINE のメッセージでご連絡ください。' + dispMonth(B.month) + 'を表示しています。'
        : dispMonth(B.months[0]) + '分の回数はすべてご予約済みのため、' + dispMonth(B.month) + 'を表示しています。', 'info') : null,
      h('div', { class: 'cal-nav' }, [
        h('button', { disabled: mi <= 0, onclick: function () { B.dayNote = ''; B.month = B.months[mi - 1]; B.cal[B.month] ? drawCalendar() : screenCalendar(); } }, ['‹']),
        h('span', {}, [B.month.split('-')[0] + '年' + dispMonth(B.month)]),
        h('button', { disabled: mi >= B.months.length - 1, onclick: function () { B.dayNote = ''; B.month = B.months[mi + 1]; B.cal[B.month] ? drawCalendar() : screenCalendar(); } }, ['›']),
      ]),
      h('div', { class: 'cal' }, grid),
      h('div', { class: 'legend' }, [['○', '空きあり'], ['△', '残りわずか'], ['×', '満席'], ['−', '受付終了'], ['●', '予約済み（1日1回）']].concat(r.selfHours ? [['L', 'LINE のメッセージで受付']] : [], [['印なし', '出勤なし']]).map(function (x) { return h('span', {}, [h('b', {}, [x[0]]), ' ' + x[1]]); })),
      B.dayNote ? msg(B.dayNote, 'info') : null,
      selectedDay ? h('div', { class: 'bands' }, [
        h('div', { class: 'sec-title' }, [dispDate(selectedDay) + ' の時間帯を選んでください', h('span', { class: 'muted small' }, ['（1つ）'])]),
        h('div', { class: 'chips' }, bandBtns),
        B.bandNote ? msg(B.bandNote, 'warn') : null,
        lineSel.length ? msg('「' + lineSel.join('・') + '」：' + LINE_ONLY, 'info') : null,
      ]) : h('p', { class: 'cal-hint' }, ['日を押すと、時間帯を選べます。']),
      selfHoursNote(r.selfHours, r.earlyTeachers),
      B.months.length === 1 ? h('p', { class: 'muted small' }, ['翌月分の予約は ' + B.releaseDay + '日 ' + B.releaseTime + ' から受け付けます']) : null,
    ];
    render(title, body, [
      h('button', { class: 'btn', disabled: !selectedDay || !B.wishBands.length || !!r.blocked || lineSel.length === B.wishBands.length, onclick: screenCandidates }, ['この日の空きを見る']),
    ]);
  }

  /** 画面④：空いている時刻（2026-12-16 から全部。件数は設定「提案_候補の最大件数」。docs/screen-line.md 8.3）。端末内で計算（planApi）。候補が 0 件でも画面は出す */
  function screenCandidates() {
    var B = S.book;
    busy(B.mode === '振替' ? '振替先の空き' : '空き', '空きを探しています…');
    planApi('candidates', { studentId: S.current.id, teacherIds: B.teacherIds, date: B.wishDate, bands: B.wishBands, month: B.month, originalId: B.original ? B.original.id : '' }).then(function (r) {
      if (!r.ok) { render('空き', [msg(r.error, 'err'), h('button', { class: 'btn sub', onclick: drawCalendar }, ['← 日・時間帯を選び直す'])]); return; }
      B.cands = r.rows || []; B.pick = -1; B.lineBands = r.lineBands || [];
      if (r.student) S.current = r.student;
      drawCandidates();
    });
  }
  function drawCandidates() {
    var B = S.book, dayLabel = dispDate(B.wishDate), bandLabel = B.wishBands.join('・');
    // 先生ごとに、空いている時刻を小さいボタンで並べる（2026-12-16 社長：全部の時刻を出す。件数が多いのでカードはやめた）。
    // 押したときは描き直さない（長い一覧で、画面がいちばん上へ戻らないように）
    var btns = [], groups = [], byId = {};
    B.cands.forEach(function (c, i) {
      if (!byId[c.teacherId]) { byId[c.teacherId] = { c: c, items: [] }; groups.push(byId[c.teacherId]); }
      var b = h('button', { class: 'tbtn', type: 'button', 'aria-label': c.teacherName + '先生 ' + hm(c.start) + '〜' + hm(c.end), onclick: function () { B.pick = B.pick === i ? -1 : i; paint(); } }, [hm(c.start)]);
      btns[i] = b; byId[c.teacherId].items.push(b);
    });
    var order = {};
    (B.teachers || []).forEach(function (t, i) { order[t.id] = i; });   // 先生の並びは、先生を選ぶ画面と同じ
    groups.sort(function (x, y) { return (order[x.c.teacherId] || 0) - (order[y.c.teacherId] || 0); });
    var picked = h('div', { class: 'picked' }, []);
    var go = h('button', { class: 'btn', onclick: screenConfirm }, [B.mode === '振替' ? 'この時間に振り替える' : 'この時間で予約する']);
    var paint = function () {
      var c = B.cands[B.pick];
      btns.forEach(function (b, i) { b.classList.toggle('on', i === B.pick); b.setAttribute('aria-pressed', i === B.pick ? 'true' : 'false'); });
      picked.textContent = c ? c.teacherName + '先生　' + hm(c.start) + '〜' + hm(c.end) + (B.online ? '（オンライン）' : '') : '時間を 1 つ選んでください';
      go.disabled = !c;
      fitFooter();
    };
    // LINE のメッセージで受け付ける時間帯（2026-12-10）：選んだ時間帯が全部そうなら、その文だけ。一部なら、取れるほうの候補の下に出す
    var lb = (B.lineBands || []).filter(function (x) { return B.wishBands.indexOf(x) >= 0; });
    var openLabel = B.wishBands.filter(function (x) { return lb.indexOf(x) < 0; }).join('・');
    var allLine = lb.length && lb.length === B.wishBands.length;
    var first = B.cands[0];
    var head = allLine ? msg(dayLabel + ' の ' + bandLabel + '：' + LINE_ONLY, 'info')
      : first
      ? h('p', {}, [dayLabel + ' の ' + openLabel + ' で、空いている時間です（1 回 ' + (first.end - first.start) + ' 分）。始まりの時間を 1 つ選んでください。'])
      : msg(dayLabel + ' の ' + openLabel + ' には空きがありません。別の日か時間帯を選ぶか、LINE でご相談ください。', 'warn');
    var online = first ? h('label', { class: 'online-opt' }, [h('input', { type: 'checkbox', checked: B.online, onchange: function (e) { B.online = e.target.checked; paint(); } }), ' オンラインで受ける']) : null;
    var body = [
      h('button', { class: 'btn ghost', style: 'text-align:left;padding:4px 0', onclick: drawCalendar }, ['← 日・時間帯を選び直す']),
      head, online,
    ].concat(groups.map(function (g) {
      return h('div', { class: 'card times' }, [
        h('div', { class: 'tname' }, [g.c.teacherName + '先生', h('span', { class: 'muted small' }, ['　' + g.c.store])]),
        h('div', { class: 'tgrid' }, g.items),
      ]);
    })).concat([
      (lb.length && !allLine) ? msg('「' + lb.join('・') + '」：' + LINE_ONLY, 'info') : null,
      h('p', { class: 'muted small' }, ['ご希望の時間がない場合は、この LINE のトークでご相談ください。']),   // 常に出す（社長）
    ]);
    render(B.mode === '振替' ? '振替先：' + dayLabel + ' の空き' : dayLabel + ' の空き', body, first ? [picked, go] : [go]);
    paint();
  }

  /** 画面⑤：確認（1 件）。docs/screen-line.md 8.4 */
  function screenConfirm() {
    var B = S.book, c = B.cands[B.pick];
    if (!c) return drawCandidates();
    var row = { date: c.date, teacherId: c.teacherId, teacherName: c.teacherName, store: c.store, start: c.start, end: c.end, online: !!B.online };
    var line = function (x) { return h('div', { style: 'margin:3px 0' }, [h('div', { style: 'white-space:nowrap;font-weight:700' }, [dispDate(x.date) + ' ' + hm(x.start) + '〜' + hm(x.end)]), h('div', { class: 'muted small' }, [x.teacherName + '先生・' + (x.online ? 'オンライン' : x.store)])]); };
    // 翌月分は「先使い回数」で消費するので、「残り」ではなく「その月に使える回数」で見せる（今月分は「残り」）
    var m0 = row.date.substring(0, 7), pst = B.plan && B.plan.student;
    var lim0 = (pst && typeof bookingLimit === 'function') ? bookingLimit(m0, pst) : S.current.remaining;
    var countText = (m0 !== todayYmd().substring(0, 7) ? dispMonth(m0) + 'に使える回数 ' : '今月あと ') + lim0 + ' → ' + Math.max(0, lim0 - 1);
    var body = [h('p', {}, ['この内容でよろしいですか？'])];
    if (B.mode === '振替') {
      body.push(h('div', { class: 'card' }, [h('div', { class: 'muted small' }, ['元の予約']), line(B.original), h('div', { style: 'text-align:center;color:#2b5d8c' }, ['↓']), h('div', { class: 'muted small' }, ['新しい予約']), line(row)]));
      if (!hideCnt()) body.push(h('p', { class: 'muted small' }, ['回数は動きません（1回消えて1回入るため）。']));
    } else if (hideCnt()) {
      body.push(h('div', { class: 'card' }, [line(row)]));   // 残り回数を出さない設定の方は「使う回数」の行なし（2026-12-15）
    } else {
      body.push(h('div', { class: 'card' }, [line(row), h('div', { class: 'row between', style: 'margin-top:8px' }, [h('span', { style: 'white-space:nowrap;flex:none' }, ['使う回数']), h('b', { style: 'text-align:right' }, ['1回（' + countText + '）'])])]));
    }
    body.push(msg('振替・キャンセルは' + S.deadlineText + 'までです。' + (hideCnt() ? '' : 'それ以降は回数を消化します。'), 'warn'));
    render('予約内容の確認', body, [
      h('button', { class: 'btn', onclick: function () { doConfirm(row); } }, [B.mode === '振替' ? '振替を確定する' : 'この内容で予約する']),
      h('button', { class: 'btn ghost', onclick: drawCandidates }, ['← 候補に戻る']),
    ]);
  }
  function doConfirm(row) {
    var B = S.book;
    busy('予約内容の確認', '予約しています…（カレンダーに書き込むため少し時間がかかります）', true);
    api('confirm', { studentId: S.current.id, rows: [row], originalId: B.original ? B.original.id : '' }).then(function (r) {
      if (!r.ok) {
        var failed = (r.recheck && r.recheck.failed) || [];
        // 埋まっていたら、端末内の材料に「埋まった枠」を足し、空き状況の先読みを捨てて、候補を出し直す（同じ枠がまた出ないように）
        // 教室がいっぱい（room_full。2026-12-25）のときは、端末内の材料が古いので使うのをやめて（planOk が false になる）、サーバーに聞き直す
        if (r.code === 'room_full') B.planAt = 0;
        else if (failed.length && B.plan) B.plan.bookings.push({ id: '', studentId: '', teacherId: row.teacherId, date: row.date, start: row.start, end: row.end, state: '予約中', store: row.store });
        B.cal = {}; B.pre = null;
        render('予約内容の確認', [
          msg(r.error, 'err'),
          failed.length ? h('p', { class: 'muted small' }, [(r.code === 'room_full' ? '' : 'この時間はほかの方の予約で埋まりました。') + '空きを出し直します。']) : null,
          h('button', { class: 'btn', onclick: screenCandidates }, ['← 候補を選び直す']),
        ]);
        return;
      }
      S.current = r.student;
      var doneLine = function (b) { return h('div', { class: 'card' }, [h('div', { style: 'font-weight:700' }, [dispDate(b.date) + ' ' + hm(b.start) + '〜' + hm(b.end)]), h('div', { class: 'muted' }, [b.teacherName + '先生・' + (b.online ? 'オンライン' : b.store)])]); };
      if (r.transfer) {
        render('振替が完了しました', [msg('振替しました。', 'ok'), doneLine(r.booking),
          h('button', { class: 'btn', onclick: goList }, ['予約の確認・振替へ']), h('button', { class: 'btn sub', onclick: goHome }, ['ホームへ'])]);
        return;
      }
      var ng = r.results.filter(function (x) { return !x.ok; });
      // 「続けてもう1回」（2026-10-21）：その月に使える回数が残っていれば。先生・月・時間帯を引き継ぎ、日は選び直す
      var m = row.date.substring(0, 7), pst = B.plan && B.plan.student;
      var lim = (pst && typeof bookingLimit === 'function') ? bookingLimit(m, { remaining: r.student.remaining, advance: r.student.advance, monthlyCount: r.student.monthlyCount, grantedMonth: pst.grantedMonth }) : Number(r.student.remaining);
      var keep = { teacherIds: B.teacherIds.slice(), month: B.month, bands: B.wishBands.slice() };
      render('予約が完了しました', [
        ng.length ? msg('登録できませんでした。もう一度予約画面からお試しください。', 'warn') : msg('予約しました。', 'ok'),
        doneLine({ date: row.date, start: row.start, end: row.end, teacherName: row.teacherName, store: row.store, online: row.online }),
        hideCnt(r.student) ? null : h('div', { class: 'stat' }, [h('span', {}, ['今月あと']), h('span', {}, [h('b', {}, [String(r.student.remaining)]), ' 回'])]),
        (m !== todayYmd().substring(0, 7) && pst && !hideCnt(r.student)) ? h('div', { class: 'muted small' }, [dispMonth(m) + 'に使える回数：あと ' + lim + ' 回（' + dispMonth(m) + '分は先に使う形で、今月の回数は減りません）']) : null,
        lim > 0 ? h('button', { class: 'btn', onclick: function () { startBooking(null, null, keep); } }, ['続けてもう1回予約する']) : null,
        h('button', { class: lim > 0 ? 'btn sub' : 'btn', onclick: goHome }, ['ホームへ']),
        h('button', { class: 'btn sub', onclick: goList }, ['予約の確認・振替へ']),
        h('button', { class: 'btn sub', onclick: function () { if (window.liff && liff.closeWindow) liff.closeWindow(); } }, ['閉じる']),
      ]);
    });
  }

  // ?debug=1 のときだけ、端末内の計算と GAS の結果を見比べるための入口を出す（秘密の情報は含まない）
  if (DEBUG) window.__beyond = { planApi: planApi, api: api, state: S };
  slowHint();
  start();
})();
