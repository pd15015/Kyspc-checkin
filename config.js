/* KYSPC 체크인 공통 스크립트
 * - Apps Script 웹앱(출석부)의 체크인 API를 호출한다.
 *   1) fetch(GET, CORS)를 먼저 시도하고,
 *   2) 실패하면 JSONP(script 태그)로 폴백한다.
 *   (JSONP는 CORS가 막힌 인앱 브라우저에서도 동작하고, fetch는 JSONP가
 *    막히거나 느린 모바일 브라우저에서 더 안정적이다.)
 * - 명단·사진·전화번호·주소는 이 화면으로 절대 내려오지 않는다.
 */
var KYSPC = (function () {
  var API_URL = 'https://script.google.com/macros/s/AKfycbxiFjiaKoN0ukZIOTlWIBGgZr9Z1rJJFFBr6ciGxhvkJQXH2WoqEXGnpdI5Mjyjd1F3CA/exec';
  var QR_KEY = 'kyspc_checkin_qr';
  var NAME_KEY = 'kyspc_checkin_name';
  var SERVICE_KEY = 'kyspc_checkin_service';
  var TZ = 'America/New_York';

  var seq = 0;

  function buildQuery(params) {
    var qs = [];
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] === undefined || params[k] === null || params[k] === '') return;
      qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    });
    return qs.join('&');
  }

  /* 읽기 요청: fetch(GET, CORS). Apps Script는 script.google.com에서
   * script.googleusercontent.com으로 302를 주는데 두 응답 모두
   * Access-Control-Allow-Origin: * 라서 브라우저 fetch가 그대로 따라갈 수 있다.
   * 20초 안에 응답이 없으면 AbortController로 끊는다. */
  function getFetch(params, timeoutMs) {
    var url = API_URL + '?' + buildQuery(params) + '&_=' + Date.now();
    var opts = {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'follow',
      cache: 'no-store'
    };
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (ctrl) opts.signal = ctrl.signal;

    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        reject(new Error('timeout'));
      }, timeoutMs || 20000);
      fetch(url, opts).then(function (r) { clearTimeout(timer); resolve(r); },
        function (err) { clearTimeout(timer); reject(err); });
    }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.text();
    }).then(function (text) {
      var data = JSON.parse(text);
      if (!data || typeof data.ok === 'undefined') throw new Error('bad response');
      return data;
    });
  }

  function jsonp(params, timeoutMs) {
    return new Promise(function (resolve) {
      var name = '__kyspc_cb_' + Date.now().toString(36) + (seq++).toString(36);
      var script = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        cleanup();
        resolve({ ok: false, error: '서버 응답이 없습니다. 잠시 후 다시 시도해 주세요.', timeout: true });
      }, timeoutMs || 25000);

      function cleanup() {
        clearTimeout(timer);
        delete window[name];
        if (script.parentNode) script.parentNode.removeChild(script);
      }

      window[name] = function (data) {
        if (done) return;
        done = true;
        cleanup();
        resolve(data || { ok: false, error: '빈 응답입니다.' });
      };
      script.onerror = function () {
        if (done) return;
        done = true;
        cleanup();
        resolve({ ok: false, error: '인터넷 연결을 확인해 주세요.' });
      };

      var qs = buildQuery(params);
      script.src = API_URL + '?' + (qs ? qs + '&' : '') + 'callback=' + encodeURIComponent(name);
      script.async = true;
      document.head.appendChild(script);
    });
  }

  /* 읽기 한 번: fetch 먼저, 막히면 예전 방식(JSONP script)으로 폴백. */
  function api(params, timeoutMs) {
    return getFetch(params, timeoutMs).catch(function () {
      return jsonp(params, timeoutMs);
    });
  }

  /* POST(text/plain JSON) 방식. GET이 막힌 환경을 위한 보조 경로. */
  function post(params) {
    return fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(params || {}),
      redirect: 'follow'
    }).then(function (r) { return r.json(); });
  }

  /* 예배 시간대에는 동시 접속이 몰려 잠금 대기 오류가 날 수 있다. 그때만 짧게 다시 시도한다. */
  function apiRetry(params, tries) {
    var left = tries || 3;
    return api(params).then(function (r) {
      var msg = String((r && r.error) || '');
      var retriable = r && !r.ok && (r.timeout || msg.indexOf('잠시 후') >= 0 || msg.indexOf('인터넷') >= 0);
      if (retriable && left > 1) {
        return new Promise(function (res) { setTimeout(res, 1000); })
          .then(function () { return apiRetry(params, left - 1); });
      }
      return r;
    });
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /* America/New_York 기준 오늘 날짜 yyyy-MM-dd */
  function today() {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date());
    } catch (e) {
      var d = new Date();
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }
  }

  /* America/New_York 기준 요일(0=일)과 시각 */
  function nowInNY() {
    var parts = {};
    try {
      new Intl.DateTimeFormat('en-US', {
        timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
    } catch (e) {}
    var wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
    var hour = parseInt(parts.hour, 10);
    var minute = parseInt(parts.minute, 10);
    if (hour === 24) hour = 0;   // 자정을 24시로 주는 브라우저가 있다.
    if (isNaN(hour)) hour = new Date().getHours();
    if (isNaN(minute)) minute = new Date().getMinutes();
    return { weekday: wd === undefined ? new Date().getDay() : wd, minutes: hour * 60 + minute };
  }

  /* 예배 이름에서 시각(분)을 뽑아낸다: "1부 (8:00)" -> 480 */
  function serviceMinutes(name) {
    var m = String(name || '').match(/(\d{1,2})\s*:\s*(\d{2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  /*  성도는 보통 예배 시작 30~60분 전에 도착한다. 그래서 예배마다
   *  [시작 EARLY_BEFORE분 전 ~ 시작 LATE_AFTER분 후]를 그 예배의 시간대로 본다.
   *  - 8:20에 오면 1부(8:00) — 20분 늦은 정도는 1부로 본다.
   *  - 8:50에 오면 2부(9:30) — 1부는 50분 지났으니 다가오는 2부로 본다.
   *  - 시간대 밖(이른 아침·늦은 오후)이면 가장 가까운 예배를 고른다.
   */
  var EARLY_BEFORE = 60;
  var LATE_AFTER = 30;

  /* 지금 시각에 맞는 예배를 고른다. */
  function pickService(services) {
    if (!services || !services.length) return '';
    var now = nowInNY();
    var list = services.slice();

    function byName(word) {
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].name).indexOf(word) >= 0) return list[i].id;
      }
      return '';
    }

    if (now.weekday === 3) {                       // 수요예배
      var wed = byName('수요');
      if (wed) return wed;
    }
    if (now.weekday === 6) {                       // 토요예배
      var sat = byName('토요');
      if (sat) return sat;
    }
    if (now.weekday !== 0) {                       // 주중에는 다음 주일 1부를 기본으로
      var first = byName('1부') || list[0].id;
      return first;
    }
    // 주일: 시각에 맞춰 1·2·3부 (수요·토요 예배는 주일 선택에서 뺀다)
    var timed = [];
    list.forEach(function (s) {
      var name = String(s.name || '');
      if (name.indexOf('수요') >= 0 || name.indexOf('토요') >= 0) return;
      var t = serviceMinutes(name);
      if (t !== null) timed.push({ id: s.id, t: t });
    });
    if (!timed.length) return list[0].id;

    // 1) 지금이 어느 예배의 시간대에 들어가는지 (겹치면 먼저 시작한 예배가 가져간다)
    var inWindow = '';
    var windowT = Infinity;
    timed.forEach(function (s) {
      if (now.minutes >= s.t - EARLY_BEFORE && now.minutes <= s.t + LATE_AFTER && s.t < windowT) {
        inWindow = s.id;
        windowT = s.t;
      }
    });
    if (inWindow) return inWindow;

    // 2) 시간대 밖이면 가장 가까운 예배
    var best = timed[0].id;
    var bestGap = Math.abs(now.minutes - timed[0].t);
    timed.slice(1).forEach(function (s) {
      var gap = Math.abs(now.minutes - s.t);
      if (gap < bestGap) { bestGap = gap; best = s.id; }
    });
    return best;
  }

  /* QR 코드 SVG 생성 (qrcode-generator CDN 사용) */
  function qrSvg(text, cellSize, margin) {
    if (typeof qrcode !== 'function') return null;
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({
      cellSize: cellSize || 5,
      margin: margin === undefined ? 2 : margin,
      scalable: true
    });
  }

  /* QR을 PNG data URL로 (길게 눌러 저장 / 다운로드용) */
  function qrPngDataUrl(text, size) {
    return new Promise(function (resolve) {
      if (typeof qrcode !== 'function') { resolve(''); return; }
      try {
        var qr = qrcode(0, 'L');
        qr.addData(text);
        qr.make();
        var count = qr.getModuleCount();
        var px = Math.max(3, Math.floor((size || 600) / (count + 8)));
        var dim = count * px + px * 8;
        var canvas = document.createElement('canvas');
        canvas.width = dim; canvas.height = dim;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, dim, dim);
        ctx.fillStyle = '#000000';
        for (var r = 0; r < count; r++) {
          for (var c = 0; c < count; c++) {
            if (qr.isDark(r, c)) ctx.fillRect(px * 4 + c * px, px * 4 + r * px, px, px);
          }
        }
        resolve(canvas.toDataURL('image/png'));
      } catch (e) {
        resolve('');
      }
    });
  }

  function beep(ok) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.value = ok ? 880 : 320;
      gain.gain.value = 0.08;
      osc.start();
      setTimeout(function () { gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25); }, ok ? 120 : 260);
      setTimeout(function () { ctx.close(); }, 600);
    } catch (e) {}
  }

  function speak(text) {
    try {
      if (!('speechSynthesis' in window)) return;
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function read(key) {
    try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }
  function unstore(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }

  function prettyDate(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso || '';
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var wd = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return m[1] + '년 ' + Number(m[2]) + '월 ' + Number(m[3]) + '일 (' + wd + ')';
  }

  return {
    API_URL: API_URL,
    QR_KEY: QR_KEY,
    NAME_KEY: NAME_KEY,
    SERVICE_KEY: SERVICE_KEY,
    api: api,
    apiRetry: apiRetry,
    getFetch: getFetch,
    jsonp: jsonp,
    post: post,
    today: today,
    nowInNY: nowInNY,
    pickService: pickService,
    qrSvg: qrSvg,
    qrPngDataUrl: qrPngDataUrl,
    beep: beep,
    speak: speak,
    store: store,
    read: read,
    unstore: unstore,
    prettyDate: prettyDate
  };
})();
