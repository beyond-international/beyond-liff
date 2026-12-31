/**
 * 提案ロジック（docs/logic-teian.md）。GAS に依存しない。Node で単体テストする。
 *
 * 入力 input:
 *   mode: '通常' | '振替'
 *   student: { id, store, course, courseMinutes, monthlyCount, remaining, advance, grantedMonth,
 *              ngWeekdays:[], timebands:[], status, requestKind, applyMonth, hideCount }
 *              hideCount＝残り回数を画面に出さない方（2026-12-15）。上限に達したときの文だけ変わる（計算は同じ）
 *              noRoom＝教室を使わない行（派遣など。2026-12-25。14章）。教室の数を見ない
 *   teacherIds: [選んだ先生ID]
 *   teachers: [{ id, active, courses:[], stores:[], noSelf, selfEarly }]   noSelf＝生徒さんの画面に出さない先生（2026-12-15。予約は事務が入れる）
 *              selfEarly＝午前も画面から予約できる先生（2026-12-21 社長。画面から予約できる時間の開始を 0 にする。13章）
 *   wishDates: ['yyyy-MM-dd']      画面③でタップした日（2026-10-21 から 1 日だけ。10章）
 *   wishBands: ['午前'|'午後'|'夕方'|'夜']  空＝制限なし（4 区分：〜13:00／13:00〜16:00／16:00〜18:00／18:00〜。2026-12-10 に午前と午後の境を 12:00 → 13:00。1〜2 つ）
 *   targetMonth: 'yyyy-MM'
 *   slots: [{ date, teacherId, store, start, end }]          枠（分）。store が空＝指定なし（担当店舗のどこでも）。その枠の候補の店舗は生徒の店舗
 *   bookings: [{ id, studentId, teacherId, date, start, end, state, store }]
 *   original: 振替の元の予約（bookings の要素と同じ形）| null
 *   room: { store, rooms, rules, uses }   生徒の店舗の教室の数と、教室を使う予約の時刻（2026-12-25。14章）。ない・rooms が空＝上限なし
 *   now: { ymd, minutes }          現在（日本時間）
 *   settings: { releaseDay, releaseMinutes, rangeMonths, stepMinutes, minLeadDays, minLeadMinutes,
 *               absentFreesSlot, spreadWeekly, gapFirst, earlyFirst,
 *               travel: { '店舗A|店舗B': 分 },    店舗間の移動時間（2026-09-25。ない組は 0）
 *               maxTrips: 先生の 1 日の教室の移動の上限（回。2＝1 往復。ない＝上限なし。2026-12-30。15章）
 *               selfHours: { '月': [開始分, 終了分], …, '日': null },   生徒さんが画面から予約できる時間（2026-12-10。11章）。ない＝制限なし。曜日がない・null＝その曜日は画面から取れない
 *               noGaps: bool, fillMinutes: [45, 60],   虫食いを作る時刻を出さない（2026-12-10。11章）
 *               showStepMinutes }   画面に出す刻み（分）。0・なし＝絞らない（2026-12-16。12.1）
 */

var TN_WEEK_ = ['日', '月', '火', '水', '木', '金', '土'];
var tnLimitFn_ = (typeof module !== 'undefined' && typeof require !== 'undefined') ? require('./Membership.js').bookingLimit : null;

function tnP2_(n) { return (n < 10 ? '0' : '') + n; }
function tnDate_(ymd) { var p = ymd.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
function tnYmd_(d) { return d.getFullYear() + '-' + tnP2_(d.getMonth() + 1) + '-' + tnP2_(d.getDate()); }
function tnAddDays_(ymd, n) { var d = tnDate_(ymd); d.setDate(d.getDate() + n); return tnYmd_(d); }
function tnDiffDays_(a, b) { return Math.abs(Math.round((tnDate_(a) - tnDate_(b)) / 86400000)); }
function tnWeekday_(ymd) { return TN_WEEK_[tnDate_(ymd).getDay()]; }
/** 月曜始まりの週のキー（その週の月曜の日付） */
function tnWeekKey_(ymd) { var d = tnDate_(ymd); var back = (d.getDay() + 6) % 7; return tnAddDays_(ymd, -back); }
/** 時間帯の区分（決定 B）。4 区分：境界 13:00・16:00・18:00（2026-12-10 社長：午前と午後の境を 12:00 → 13:00。10/21〜12/10 は 12:00・16:00・18:00、10/16 までは 12:00・17:00 の 3 区分） */
var TN_BANDS_ = [['午前', 0, 780], ['午後', 780, 960], ['夕方', 960, 1080], ['夜', 1080, 1440]];
function tnBand_(start) { for (var i = 0; i < TN_BANDS_.length; i++) if (start < TN_BANDS_[i][2]) return TN_BANDS_[i][0]; return '夜'; }
function tnOverlap_(aS, aE, bS, bE) { return aS < bE && bS < aE; }
function tnMonthAdd_(ym, n) { var p = ym.split('-'); var d = new Date(Number(p[0]), Number(p[1]) - 1 + n, 1); return d.getFullYear() + '-' + tnP2_(d.getMonth() + 1); }
function tnShort_(ymd) { var p = ymd.split('-'); return Number(p[1]) + '/' + Number(p[2]); }
function tnLimit_(targetMonth, student) { return (tnLimitFn_ || bookingLimit)(targetMonth, student); }

/** 1章：前提チェック。問題なければ null、あれば { code, message } */
function tnPrecheck(input) {
  var s = input.student, st = input.settings, now = input.now;
  var thisMonth = now.ymd.substring(0, 7);

  // 1) 在籍
  var applies = s.applyMonth && s.applyMonth <= input.targetMonth;
  if (s.status === '在籍') {
    if ((s.requestKind === '休会' || s.requestKind === '退会') && applies) {
      return { code: 'status', message: s.applyMonth.substring(5) * 1 + '月から' + s.requestKind + 'のため、この月の予約はできません' };
    }
  } else if (s.status === '休会' && s.requestKind === '復帰' && applies) {
    // 復帰の適用月以降は予約可
  } else {
    return { code: 'status', message: s.status + '中のため予約できません' };
  }

  // 2) 対象月
  if (input.targetMonth < thisMonth) return { code: 'month', message: '過去の月は予約できません' };
  if (input.targetMonth > thisMonth) {
    if (input.targetMonth > tnMonthAdd_(thisMonth, st.rangeMonths)) return { code: 'month', message: 'この月の予約はまだ受け付けていません' };
    if (input.targetMonth === tnMonthAdd_(thisMonth, 1)) {
      var day = Number(now.ymd.substring(8));
      var open = day > st.releaseDay || (day === st.releaseDay && now.minutes >= st.releaseMinutes);
      if (!open) return { code: 'month', message: '翌月分の予約は ' + st.releaseDay + '日 ' + tnP2_(Math.floor(st.releaseMinutes / 60)) + ':' + tnP2_(st.releaseMinutes % 60) + ' から受け付けます' };
    }
  }

  // 3) 上限（振替では見ない）。hideCount（残り回数を画面に出さない方。2026-12-15）には回数の話をせず、LINE のメッセージへ案内する
  if (input.mode !== '振替' && tnLimit_(input.targetMonth, s) <= 0) {
    return { code: 'limit', message: s.hideCount ? TN_HIDE_COUNT_MSG : '今月の回数はすべて予約済みです' };
  }

  // 4) 先生
  var ok = tnEligibleTeachers_(input).some(function (t) {
    return input.slots.some(function (sl) { return sl.teacherId === t.id && tnSlotFits_(sl, s) && sl.date.substring(0, 7) === input.targetMonth; });
  });
  if (!ok && tnPickedNoSelf_(input)) return { code: 'teacher', message: TN_NO_SELF_MSG };   // 選んだ先生が「生徒さんの画面に出さない」先生だけ（2026-12-15）
  if (!ok) return { code: 'teacher', message: '選んだ先生はこの月に出勤がありません' };
  return null;
}

/**
 * 3.1：使える先生。
 * 2026-12-15（社長）：noSelf（生徒さんの画面に出さない先生＝固定・クラスだけの先生）は、生徒さんの候補・空き状況・確定・振替の行き先から外す。
 * 固定枠の自動予約（Daily.js）と運営の操作（admin.mjs）はこの関数を通らないので、印は効かない
 */
function tnEligibleTeachers_(input) {
  var s = input.student;
  return input.teachers.filter(function (t) {
    return input.teacherIds.indexOf(t.id) >= 0 && t.active && !t.noSelf && t.courses.indexOf(s.course) >= 0 && t.stores.indexOf(s.store) >= 0;
  });
}
var TN_NO_SELF_MSG = 'この先生のレッスンは、LINE のメッセージでご予約ください';
/** 上限（月の回数）に達したときの文（hideCount＝残り回数を画面に出さない方。2026-12-15） */
var TN_HIDE_COUNT_MSG = 'これ以上のご予約は、LINE のメッセージでご連絡ください';
/** 先生に noSelf の印があるか（2026-12-15） */
function tnNoSelf_(input, teacherId) {
  return (input.teachers || []).some(function (t) { return t.id === teacherId && !!t.noSelf; });
}
/** 選んだ先生（teacherIds）の中に noSelf の先生がいるか */
function tnPickedNoSelf_(input) {
  return (input.teacherIds || []).some(function (id) { return tnNoSelf_(input, id); });
}

/** 2章：提案回数 N */
function tnCount(input) {
  if (input.mode === '振替') return 1;
  // 使える回数（その月の正規分＋繰越）をまとめて提案する（決定 A の変更。2026-09-23 にん。それまでは「月の回数まで」）
  return Math.max(1, tnLimit_(input.targetMonth, input.student));
}

/** 枠が生徒の店舗に合うか（枠の店舗が空＝指定なし＝どこでも） */
function tnSlotFits_(sl, s) { return !sl.store || sl.store === s.store; }

/**
 * 店舗間の移動時間（分）。同じ店舗・不明な店舗・設定のない組は 0。
 * 先生ごとの分数（travel['@' + 先生ID]。2026-12-31。16章）があれば、どの組でもそれを使う（0＝見ない）
 */
function tnTravel_(settings, a, b, teacherId) {
  if (!a || !b || a === b) return 0;
  var t = (settings && settings.travel) || {};
  var own = t['@' + teacherId]; if (own !== undefined && own !== null) return Number(own) || 0;
  var v = t[a + '|' + b]; if (v === undefined) v = t[b + '|' + a];
  return v === undefined ? 0 : Number(v) || 0;
}

/**
 * 3.6：店舗間の移動時間（先生ごとの分数は 16章）。同じ先生の同じ日の予約（塞ぐ状態のもの）と店舗が違うとき、間に移動時間以上の空きが要る。足りなければ理由。
 * オンラインの予約（b.online、または振替元がオンライン）は店舗を移動しないので見ない（2026-10-01）
 */
function tnRejectTravel_(input, c) {
  if (c.online || (input.original && input.original.online)) return null;
  var blocking = tnBlockingStates_(input);
  for (var i = 0; i < input.bookings.length; i++) {
    var b = input.bookings[i];
    if (b.teacherId !== c.teacherId || b.date !== c.date || blocking.indexOf(b.state) < 0 || tnIsOriginal_(input, b)) continue;
    if (!b.store || b.store === c.store || b.online) continue;
    var need = tnTravel_(input.settings, b.store, c.store, c.teacherId);
    if (!need) continue;
    if (b.end <= c.start && c.start - b.end < need) return '店舗間の移動時間';
    if (c.end <= b.start && b.start - c.end < need) return '店舗間の移動時間';
  }
  return null;
}

/**
 * 15章（2026-12-13 社長・2026-12-30 実装）：先生の 1 日の教室の移動の回数。1 往復まで＝移動 2 回まで。
 * list: その先生・その日の [{ start, store, online }]。時刻の順に並べ、前と教室が変わるところを数える。オンラインと店舗なしは飛ばす
 */
function tnTripCount(list) {
  var prev = '', n = 0;
  list.filter(function (b) { return b.store && !b.online; }).sort(function (a, b) { return a.start - b.start; }).forEach(function (b) {
    if (prev && b.store !== prev) n++;
    prev = b.store;
  });
  return n;
}
/**
 * その予約 c（{ start, store }）を足すと、上限を超えるか。list＝足す前のその日の予約（動かす元の予約は除いておく）、max＝上限（空＝上限なし）
 * もう超えている日でも、足して回数が増えないなら over にしない。戻り値：上限なしなら null。{ count: 足したあとの回数, limit, over }
 */
function tnTripCheck(list, c, max) {
  if (max === null || max === undefined || max === '') return null;
  var before = tnTripCount(list), count = tnTripCount(list.concat([{ start: c.start, store: c.store }]));
  return { count: count, limit: Number(max), over: count > Number(max) && count > before };
}
var TN_TRIP_WHY = '教室の移動の回数';
/** 生徒さんの候補・空き状況・確定と振替の再チェック用。オンラインの見分けは tnRejectRoom_ と同じ */
function tnRejectTrips_(input, c) {
  var max = input.settings.maxTrips;
  if (max === null || max === undefined) return null;
  var online = c.online !== undefined ? c.online : (input.original && input.original.online);
  if (online) return null;
  var blocking = tnBlockingStates_(input);
  var r = tnTripCheck(input.bookings.filter(function (b) {
    return b.teacherId === c.teacherId && b.date === c.date && blocking.indexOf(b.state) >= 0 && !tnIsOriginal_(input, b);
  }), c, max);
  return r && r.over ? TN_TRIP_WHY : null;
}

function tnBlockingStates_(input) { return input.settings.absentFreesSlot ? ['予約中'] : ['予約中', '期限後欠席']; }
function tnIsOriginal_(input, b) { return !!(input.original && b.id === input.original.id); }

/** 3.4 の 1〜3：過去・締切、先生の予約、生徒自身の予約。弾く理由を返す（弾かなければ null） */
function tnRejectBasic_(input, c) {
  var st = input.settings, now = input.now;
  if (c.date < now.ymd) return '過去';
  var deadline = tnAddDays_(c.date, -st.minLeadDays);
  if (now.ymd > deadline || (now.ymd === deadline && now.minutes >= st.minLeadMinutes)) return '受付締切';
  // 振替：元の予約とまったく同じ枠（同じ日・同じ開始時刻・同じ先生）は振替先にしない（7章）
  var o = input.original;
  if (o && c.date === o.date && c.start === o.start && c.teacherId === o.teacherId) return '元の予約と同じ枠';
  var blocking = tnBlockingStates_(input);
  var hitTeacher = input.bookings.some(function (b) {
    return b.teacherId === c.teacherId && b.date === c.date && blocking.indexOf(b.state) >= 0 && !tnIsOriginal_(input, b) && tnOverlap_(c.start, c.end, b.start, b.end);
  });
  if (hitTeacher) return '先生の予約と重なる';
  var travel = tnRejectTravel_(input, c);
  if (travel) return travel;
  // 生徒自身：同じ日に予約中があれば弾く（決定 D：1日1回。時間が重ならなくても）
  var hitSelf = input.bookings.some(function (b) {
    return b.studentId === input.student.id && b.date === c.date && b.state === '予約中' && !tnIsOriginal_(input, b);
  });
  if (hitSelf) return '同じ日に予約がある';
  return null;
}

/**
 * 3.4 の 6：画面の時間帯。
 * 3.4 の 4・5（名簿の曜日NG・希望時間帯）は 2026-10-29 に判定から外した：10/16 に運営の画面から外して入れられなくなった列で、
 * 古い値（旧 3 区分の「夕方以降」など）が残っていると 4 区分の判定で候補を全部弾いてしまうため
 */
function tnRejectPrefs_(input, c) {
  var band = tnBand_(c.start);
  if ((input.wishBands || []).length && input.wishBands.indexOf(band) < 0) return '時間帯の希望';
  return null;
}

/**
 * 11章（2026-12-10 社長）：生徒さんが画面から予約できる時間（曜日ごと）。レッスンがその時間の中に収まること。
 * 設定がなければ制限なし。固定枠の自動予約と運営の手入力には掛けない（この関数を通らない）
 */
function tnSelfWindow_(settings, ymd, early) {
  var h = settings && settings.selfHours;
  if (!h) return [0, 1440];
  var w = h[tnWeekday_(ymd)];
  if (!(w && w.length === 2)) return null;
  // 2026-12-21 社長：午前も画面から予約できる先生（selfEarly）は、開始を 0 にする。画面から取れない曜日（null）と終わりの時刻は変えない（13章）
  return early ? [0, w[1]] : w;
}
/** 先生に selfEarly の印があるか（2026-12-21） */
function tnSelfEarly_(input, teacherId) {
  return (input.teachers || []).some(function (t) { return t.id === teacherId && !!t.selfEarly; });
}
function tnRejectSelf_(input, c) {
  var w = tnSelfWindow_(input.settings, c.date, tnSelfEarly_(input, c.teacherId));
  return w && c.start >= w[0] && c.end <= w[1] ? null : '画面から予約できない時間';
}
/**
 * 13章（2026-12-21 社長）：その日に、選んでいて対象になる先生（tnEligibleTeachers_）のうち selfEarly の先生が、
 * その生徒に合う枠を 1 つでも持っているか。true の日は、午前も「LINE から」にしない
 */
function tnEarlyDay(input, date) {
  var s = input.student;
  return tnEligibleTeachers_(input).some(function (t) {
    return !!t.selfEarly && input.slots.some(function (sl) { return sl.date === date && sl.teacherId === t.id && tnSlotFits_(sl, s); });
  });
}
/**
 * 選んだ時間帯のうち、その日は画面から予約できない時間帯（「この時間帯は LINE からご予約ください」を出す）。
 * その時間帯に始まり、画面から予約できる時間に収まる開始時刻が 1 つもない時間帯。bands が空なら 4 区分すべてを見る。
 * 2026-12-21：tnEarlyDay の日は、開始を 0 に広げた時間で見る（13章）
 */
function tnLineBands(input, date, bands) {
  var w = tnSelfWindow_(input.settings, date, tnEarlyDay(input, date)), m = input.student.courseMinutes || 45;
  return TN_BANDS_.filter(function (b) {
    if (bands && bands.length && bands.indexOf(b[0]) < 0) return false;
    return !w || Math.max(w[0], b[1]) > Math.min(w[1] - m, b[2] - 1);
  }).map(function (b) { return b[0]; });
}

/**
 * 11章（2026-12-10 社長）：虫食いを作る時刻か。
 * 候補が入る空き（その先生・その日の、出勤時間の中で予約の入っていない続きの時間。時間帯の外も含めて 1 日全体で見る）について、
 * 「空きの端にくっつけて入れたとき」と比べて、あとから入れられるレッスンの数が減るなら true。
 * 数え方：残った時間に 45 分が何本・60 分が何本入るか（settings.fillMinutes）を、長さごとに比べる。
 * 例：16:00〜18:00 の空きに 45 分 → 16:00・16:15・17:00・17:15 は出す、16:30・16:45 は出さない（60 分が入らなくなる）
 * 2026-12-12 社長：その先生のその日に予約が 1 件もない日は、この決まりを掛けない（全部出す）。
 *   出勤 10:00〜21:00 で予約のない日に、60 分の方の 15:00 が出なかったため（前後が 5 時間ずつになり、45 分が 1 本減る、と数えていた）
 */
function tnWastes_(input, c) {
  var blocking = tnBlockingStates_(input), gS = c.slotStart, gE = c.slotEnd, any = false;
  input.bookings.forEach(function (b) {
    if (b.teacherId !== c.teacherId || b.date !== c.date || blocking.indexOf(b.state) < 0 || tnIsOriginal_(input, b)) return;
    any = true;
    if (b.end <= c.start && b.end > gS) gS = b.end;
    if (b.start >= c.end && b.start < gE) gE = b.start;
  });
  if (!any) return false;
  var left = c.start - gS, right = gE - c.end, rest = left + right;
  var units = (input.settings.fillMinutes && input.settings.fillMinutes.length) ? input.settings.fillMinutes : [45, 60];
  return units.some(function (d) { return Math.floor(left / d) + Math.floor(right / d) < Math.floor(rest / d); });
}

/**
 * 14章（2026-12-18 社長）：教室の数の上限。同じ時刻に教室で行うレッスンは、教室の数まで。
 * 数える予約（教室を使う予約）：その店舗の「予約中」で、オンラインでなく、教室を使わない行（派遣など。noRoom）でもないもの。
 * bookings: [{ id, store, date, start, end, state, online, noRoom }] → [{ id, date, start, end }]
 */
function tnRoomUses(bookings, store) {
  return bookings.filter(function (b) { return b.store === store && b.state === '予約中' && !b.online && !b.noRoom; })
    .map(function (b) { return { id: b.id, date: b.date, start: b.start, end: b.end }; });
}
/**
 * その時間にもう 1 つレッスンを入れたとき、教室がいちばん混む所を見る（読むだけ）。
 * room: { rooms: 教室の数（空＝上限なし）, rules: [{ weekday: 0＝日〜6＝土, start_min, end_min, rooms }], uses: tnRoomUses の結果 }
 * rules の時間に掛かる分だけは、rooms と rules の小さいほうを上限にする。excludeId＝数えない予約（動かす元の予約）
 * 戻り値：上限なしなら null。{ count: 入れたあとの同時の数, limit: その時刻の上限, full: 上限を超えるか }（いちばん超える・余りの少ない時刻の値）
 */
function tnRoomCheck(room, date, start, end, excludeId) {
  if (!room || room.rooms === null || room.rooms === undefined) return null;
  var wd = tnDate_(date).getDay();
  var uses = (room.uses || []).filter(function (u) { return u.date === date && !(excludeId && u.id === excludeId) && tnOverlap_(start, end, u.start, u.end); });
  var rules = (room.rules || []).filter(function (r) { return r.weekday === wd && tnOverlap_(start, end, r.start_min, r.end_min); });
  // 数か上限が変わる時刻（始まり・予約の始まり・例外の始まりと終わり）だけ見ればよい。予約の終わりでは数が減るだけ
  var points = [start];
  uses.forEach(function (u) { if (u.start > start) points.push(u.start); });
  rules.forEach(function (r) { if (r.start_min > start) points.push(r.start_min); if (r.end_min < end) points.push(r.end_min); });
  var worst = null;
  points.forEach(function (t) {
    var count = 1 + uses.filter(function (u) { return u.start <= t && t < u.end; }).length;
    var limit = rules.reduce(function (m, r) { return r.start_min <= t && t < r.end_min ? Math.min(m, r.rooms) : m; }, room.rooms);
    if (!worst || count - limit > worst.count - worst.limit) worst = { count: count, limit: limit };
  });
  return { count: worst.count, limit: worst.limit, full: worst.count > worst.limit };
}
var TN_ROOM_FULL_WHY = '教室がいっぱい';
var TN_ROOM_FULL_MSG = 'その時間は、教室がいっぱいです。別の時間をお選びください。';
/** 生徒さんの候補・空き状況・確定と振替の再チェック用。オンライン（c.online。なければ振替の元の予約）と、教室を使わない行（noRoom）は見ない */
function tnRejectRoom_(input, c) {
  var online = c.online !== undefined ? c.online : (input.original && input.original.online);
  if (!input.room || online || input.student.noRoom) return null;
  var r = tnRoomCheck(input.room, c.date, c.start, c.end, input.original ? input.original.id : '');
  return r && r.full ? TN_ROOM_FULL_WHY : null;
}

/** 3章：候補を作る。dates＝対象の日付、teacherIds＝対象の先生（省略時は使える先生全員） */
function tnCandidates(input, dates, teacherIds) {
  var s = input.student, step = input.settings.stepMinutes;
  var teachers = tnEligibleTeachers_(input).map(function (t) { return t.id; });
  if (teacherIds) teachers = teachers.filter(function (id) { return teacherIds.indexOf(id) >= 0; });
  var out = [];
  dates.forEach(function (date) {
    teachers.forEach(function (tid) {
      input.slots.forEach(function (sl) {
        if (sl.date !== date || sl.teacherId !== tid || !tnSlotFits_(sl, s)) return;
        for (var st = sl.start; st + s.courseMinutes <= sl.end; st += step) {
          var c = { date: date, teacherId: tid, store: s.store, start: st, end: st + s.courseMinutes, slotStart: sl.start, slotEnd: sl.end };   // 指定なしの枠でも、予約の店舗は生徒の店舗
          if (tnRejectBasic_(input, c) || tnRejectSelf_(input, c) || tnRejectPrefs_(input, c) || tnRejectRoom_(input, c) || tnRejectTrips_(input, c)) continue;
          out.push(c);
        }
      });
    });
  });
  return out;
}

/** 4.2：評価値 */
function tnEvaluate_(input, c, selected) {
  var blocking = tnBlockingStates_(input);
  var schedule = input.bookings.filter(function (b) {
    return b.teacherId === c.teacherId && b.date === c.date && blocking.indexOf(b.state) >= 0 && !tnIsOriginal_(input, b);
  }).concat(selected.filter(function (r) { return r.teacherId === c.teacherId && r.date === c.date; }));
  var prevB = schedule.some(function (x) { return x.end === c.start; });
  var nextB = schedule.some(function (x) { return x.start === c.end; });
  var conn = ((prevB || c.start === c.slotStart) ? 1 : 0) + ((nextB || c.end === c.slotEnd) ? 1 : 0);
  var connBooking = (prevB ? 1 : 0) + (nextB ? 1 : 0);
  // 移動が減る方向：その日の先生の予約がみな同じ店舗（または店舗なし）なら 1、別の店舗の予約があれば 0（2026-09-25）
  var stay = schedule.some(function (x) { return x.store && x.store !== c.store; }) ? 0 : 1;

  var prevMonth = tnMonthAdd_(input.targetMonth, -1);
  var wd = tnWeekday_(c.date);
  var last = 0;
  input.bookings.forEach(function (b) {
    if (b.studentId !== input.student.id || b.state !== '予約中' || b.date.substring(0, 7) !== prevMonth) return;
    if (tnWeekday_(b.date) === wd && b.start === c.start) last = Math.max(last, b.teacherId === c.teacherId ? 2 : 1);
  });
  return { conn: conn, connBooking: connBooking, last: last, stay: stay };
}

/** 4.3：比べる順。a が先なら負 */
function tnCompare_(a, b, settings, useDistance) {
  var keys = settings.gapFirst ? ['conn', 'last', 'stay'] : ['last', 'conn', 'stay'];
  for (var i = 0; i < keys.length; i++) if (a.ev[keys[i]] !== b.ev[keys[i]]) return b.ev[keys[i]] - a.ev[keys[i]];
  if (useDistance && a.distance !== b.distance) return a.distance - b.distance;
  if (settings.earlyFirst) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.start !== b.start) return a.start - b.start;
  }
  if (a.teacherId !== b.teacherId) return a.teacherId < b.teacherId ? -1 : 1;
  if (a.start !== b.start) return a.start - b.start;
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

/** 4.5：理由の一言。2026-10-21 から 1 日の候補なので「同じ週から」「早い日」は出さない（当てはまらなければ空） */
function tnReason_(ev, weekAlreadyUsed) {
  if (ev.last >= 1) return '先月と同じ曜日・時間';
  if (ev.connBooking === 2) return '先生の空き時間がつながります';
  if (ev.connBooking === 1) return '前後の予約とつながります';
  return '';
}

/**
 * 10章（2026-10-21 社長確定）：1 日・時間帯の候補を（画面と API は時間帯を 1 つだけ送る＝2026-12-10 社長。ここは配列のまま受ける）、おすすめ順に limit 件まで出す。生徒はこの中から 1 件を選ぶ。
 * 並びは 4.3（つながり度・先月同枠・移動なし・早さ）。選択済みは空（先生の既存予約だけを予定とする）。
 * 間引き（Q-M にん承認）：同じ先生では、開始がコースの長さ以上離れた候補だけを採る（15:00 を採ったら 15:15・15:30 は飛ばし、15:45 は採る）。
 * 先生が 2 人以上なら、先生ごとの最良を先に 1 件ずつ出してから残りを並べる。limit に満たなければ、飛ばした候補を順に足す。
 * 11章（2026-12-10）：settings.noGaps なら、虫食いを作る時刻（tnWastes_）は候補にしない。空きの端にくっつく時刻は必ず残る。
 * 12章（2026-12-16 社長）：いまの運用は noGaps＝OFF・limit＝0（settings.maxCandidates）＝空いている時刻を全部出す。
 * 12.1（2026-12-16 にん）：settings.showStepMinutes が正なら、画面に出す時刻を絞る（tnShowStep_）。
 * 戻り値：[{ date, teacherId, store, start, end, slotStart, slotEnd, reason }]（おすすめ順）
 */
function tnTopRanked(input, date, bands, limit) {
  var inp = {};
  for (var k in input) inp[k] = input[k];
  inp.wishDates = [date]; inp.wishBands = bands || [];
  var n = limit === 0 ? Infinity : (limit || 6);   // 0＝件数の上限なし（2026-12-16 社長：空いている時刻を全部出す。12章）
  var cands = tnCandidates(inp, [date]);
  if (inp.settings.noGaps) cands = cands.filter(function (c) { return !tnWastes_(inp, c); });
  cands.forEach(function (c) { c.ev = tnEvaluate_(inp, c, []); });
  cands = tnShowStep_(inp, cands);
  cands.sort(function (a, b) { return tnCompare_(a, b, inp.settings, false); });
  var gap = inp.student.courseMinutes || 45;
  var picked = [], skipped = [], seen = {};
  var fits = function (c) {
    return picked.every(function (p) { return p.teacherId !== c.teacherId || Math.abs(p.start - c.start) >= gap; });
  };
  // 先生ごとの最良を先に（並びの先頭から、先生ごとに最初の 1 件）
  cands.forEach(function (c) { if (picked.length < n && !seen[c.teacherId]) { seen[c.teacherId] = true; picked.push(c); } });
  cands.forEach(function (c) {
    if (picked.indexOf(c) >= 0) return;
    if (picked.length < n && fits(c)) picked.push(c); else skipped.push(c);
  });
  skipped.forEach(function (c) { if (picked.length < n) picked.push(c); });
  return picked.map(function (c) {
    return { date: c.date, teacherId: c.teacherId, store: c.store, start: c.start, end: c.end, slotStart: c.slotStart, slotEnd: c.slotEnd,
      reason: tnReason_(c.ev, false), fromWish: true, changed: false };
  });
}

/**
 * 12.1（2026-12-16 にん）：画面に出す時刻の絞り込み。cands には ev（tnEvaluate_）が付いていること。
 * settings.showStepMinutes が正のときだけ、次のどちらかに当たる時刻を残す（0・未設定＝絞らない）
 *   - 時計の刻みに乗る時刻（0 時から数えて showStepMinutes の倍数。出勤の始まりからではない）
 *   - 先生の予約か出勤の端にすきまなく接する時刻（ev.conn > 0。振替の元の予約は数えない）
 * その先生・その時間帯（tnBand_）で 1 つも残らないときは、その先生・その時間帯の候補を全部残す（空きがあるのに何も出ない、を防ぐ）。
 * 確定の再チェック（tnRecheck）と空き状況の ○△ には掛けない（画面に出す数を減らすだけ）
 */
function tnShowStep_(input, cands) {
  var step = Number(input.settings.showStepMinutes) || 0;
  if (step <= 0) return cands;
  var keep = function (c) { return c.start % step === 0 || (c.ev && c.ev.conn > 0); };
  var hit = {};   // 先生・時間帯ごとに、残る時刻が 1 つでもあるか
  cands.forEach(function (c) { if (keep(c)) hit[c.teacherId + '|' + c.date + '|' + tnBand_(c.start)] = true; });
  return cands.filter(function (c) { return keep(c) || !hit[c.teacherId + '|' + c.date + '|' + tnBand_(c.start)]; });
}

/**
 * 画面に出す候補（2026-12-10 にん）：おすすめ順で選んだ limit 件（tnTopRanked）を、**時間の早い順**に並べて返す。
 * 同じ時刻は先生の名前順（名前がなければ ID 順）。選び方は変えない（候補が limit 件より多いときに、良い時刻を残すため）。
 * 虫食いになる時刻が出なくなったので、良い時刻を上に寄せるより、時間順のほうが分かりやすい
 */
function tnTopCandidates(input, date, bands, limit) {
  var name = {};
  (input.teachers || []).forEach(function (t) { name[t.id] = t.name || t.id; });
  return tnTopRanked(input, date, bands, limit).sort(function (a, b) {
    if (a.start !== b.start) return a.start - b.start;
    var x = name[a.teacherId] || a.teacherId, y = name[b.teacherId] || b.teacherId;
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/**
 * 8章：確定時の再チェック。
 * 戻り値 { ok, limitShort: bool, limit, failed: [{ index, why }] }
 */
function tnRecheck(input, rows) {
  var limit = tnLimit_(input.targetMonth, input.student);
  var limitShort = input.mode !== '振替' && limit < rows.length;
  var failed = [];
  rows.forEach(function (r, i) {
    var inSlot = input.slots.some(function (sl) {
      return sl.date === r.date && sl.teacherId === r.teacherId && sl.start <= r.start && r.end <= sl.end;
    });
    // 生徒さんの画面に出さない先生（2026-12-15）は、確定・振替の行き先にしない（通信を手で組み立てたときだけ届く）
    var why = tnNoSelf_(input, r.teacherId) ? '画面に出さない先生'
      : inSlot ? (tnRejectBasic_(input, r) || tnRejectSelf_(input, r) || tnRejectRoom_(input, r) || tnRejectTrips_(input, r)) : '出勤時間外';   // 画面から予約できる時間（11章）と教室の数（14章）は、確定のときにも見る
    if (why) failed.push({ index: i, why: why });
  });
  return { ok: !limitShort && !failed.length, limitShort: limitShort, limit: limit, failed: failed };
}

if (typeof module !== 'undefined') {
  module.exports = {
    tnPrecheck: tnPrecheck, tnCount: tnCount, tnCandidates: tnCandidates, tnTopRanked: tnTopRanked, tnTopCandidates: tnTopCandidates, tnRecheck: tnRecheck, tnBand_: tnBand_, tnLineBands: tnLineBands, tnEarlyDay: tnEarlyDay, tnWastes_: tnWastes_, tnShowStep_: tnShowStep_,
    tnRoomUses: tnRoomUses, tnRoomCheck: tnRoomCheck, TN_ROOM_FULL_WHY: TN_ROOM_FULL_WHY, TN_ROOM_FULL_MSG: TN_ROOM_FULL_MSG,
    tnTripCount: tnTripCount, tnTripCheck: tnTripCheck, TN_TRIP_WHY: TN_TRIP_WHY, tnRejectTravel_: tnRejectTravel_,
    TN_NO_SELF_MSG: TN_NO_SELF_MSG, TN_HIDE_COUNT_MSG: TN_HIDE_COUNT_MSG,
  };
}
