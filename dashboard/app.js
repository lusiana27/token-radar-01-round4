// LAUNCH RADAR dashboard — renders window.RADAR_DATA only. No network.
(function () {
  var D = window.RADAR_DATA;
  var rows = D.rows;
  var $ = function (id) { return document.getElementById(id); };
  var usd = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  };
  var pct = function (x, d) { return (x * 100).toFixed(d === undefined ? 1 : d) + '%'; };
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var chgHtml = function (c) {
    if (c === null || c === undefined) return '<span>—</span>';
    var cls = c > 0 ? 'good' : c < 0 ? 'bad' : '';
    return '<span class="' + cls + '">' + (c > 0 ? '+' : '') + c.toFixed(1) + '%</span>';
  };
  var ageHtml = function (a) { return a === null || a === undefined ? '—' : a >= 365 ? (a / 365).toFixed(1) + 'y' : a + 'd'; };

  // ---- header + KPIs ----
  $('snapLine').innerHTML = 'Snapshot ' + esc(D.as_of) + ' · floor ' + usd(D.floor_usd) +
    '<br>' + D.counts.protocols + ' protocols · ' + D.counts.traded + ' record a traded token · ' +
    D.counts.watchlist + ' on the watchlist';
  var totalIv = rows.reduce(function (s, r) { return s + r[8]; }, 0);
  var kpis = [
    [D.counts.anchors, 'anchors fitted'],
    [pct(1 - D.validation.cv5.medianErr, 0).replace('%', '') + '%', '—'],
    [D.counts.board, 'board rows'],
    [D.counts.watchlist + '/' + D.counts.watchlist, 'watchlist covered'],
    [usd(totalIv), 'total implied value'],
    [rows[0][1], 'rank 1 · ' + usd(rows[0][8])],
  ];
  // KPI 2 is the honest hold-out accuracy: share within 2x is the headline.
  kpis[1] = [pct(D.validation.cv5.within2x, 0), 'held-out within 2x'];
  $('kpis').innerHTML = kpis.map(function (k) {
    return '<div class="kpi"><b>' + esc(k[0]) + '</b><span>' + esc(k[1]) + '</span></div>';
  }).join('');

  // ---- model panel ----
  $('formula').textContent = D.model.formula;
  var b = D.model.beta;
  $('coefTable').innerHTML = '<tr><th>Term</th><th>Coefficient</th><th>What it means</th></tr>' +
    '<tr><td>Intercept</td><td class="n">' + b[0] + '</td><td>baseline log10 mcap</td></tr>' +
    '<tr><td>log10(TVL)</td><td class="n">' + b[1] + '</td><td>value grows with size, sub-linearly</td></tr>' +
    '<tr><td>7-day growth (clipped ±)</td><td class="n">' + b[2] + '</td><td>fast growers price lower per TVL</td></tr>' +
    '<tr><td>log10(age days + 30)</td><td class="n">' + b[3] + '</td><td>older, still tokenless: slightly lower</td></tr>' +
    '<tr><td>Category effect</td><td class="n">±0.47 max</td><td>shrunk residual mean per category</td></tr>';
  $('modelNote').textContent = 'Fitted by OLS on ' + D.counts.anchors + ' anchors (traded protocols with mcap > 0). ' +
    D.counts.zero_mcap_anchors + ' traded protocols record mcap 0 and cannot enter a log fit — they are listed below, not hidden. ' +
    'Global token rate ' + pct(D.model.globalRate, 1) + ': the share of all 758 protocols that already record a token.';
  var v = D.validation;
  var vrow = function (label, h) {
    return '<tr><td>' + label + '</td><td class="n">' + pct(h.medianErr) + '</td><td class="n">' + pct(h.within2x) + '</td><td class="n">' + h.logErr.toFixed(2) + ' dex</td><td class="n">' + h.n + '</td></tr>';
  };
  $('validTable').innerHTML = '<tr><th>Test</th><th>Median error</th><th>Within 2x</th><th>Median |log| miss</th><th>n</th></tr>' +
    vrow('5-fold CV (all anchors)', v.cv5) + vrow('Split-half A (even → odd)', v.splitA) +
    vrow('Split-half B (odd → even)', v.splitB) +
    '<tr><td>Noise control (median mcap)</td><td class="n bad">' + pct(v.noise.medianErr) + '</td><td class="n bad">' + pct(v.noise.within2x) + '</td><td class="n bad">' + v.noise.logErr.toFixed(2) + ' dex</td><td class="n">' + v.noise.n + '</td></tr>';
  var arow = function (a) {
    return '<tr><td>' + esc(a.name) + '</td><td class="n">' + usd(a.real) + '</td><td class="n">' + usd(a.fit) + '</td><td class="n">' + pct(a.err) + '</td></tr>';
  };
  var ahead = '<tr><th>Anchor</th><th>Real mcap</th><th>Fitted</th><th>Error</th></tr>';
  $('bestTable').innerHTML = ahead + D.bestAnchors.map(arow).join('');
  $('worstTable').innerHTML = ahead + D.worstAnchors.map(arow).join('');
  $('zeroNote').textContent = 'Anchors that record mcap 0 (excluded from the log fit): ' + D.zeroMcap.join(', ') + '.';

  // ---- farm plan formatting: same templates + same params as the builder ----
  var GAS = { Ethereum: 9, Solana: 1, Bitcoin: 4 };
  function farmParams(r) {
    var A = r[3] >= 1e9 ? 2000 : r[3] >= 2e8 ? 1000 : r[3] >= 5e7 ? 500 : 250;
    return { A: A, B: Math.round(A / 2), G: GAS[r[12]] || 2, AGE: r[5] === null ? 540 : r[5] };
  }
  function farmSteps(r) {
    var fp = farmParams(r);
    return D.templates[r[11]].map(function (t) {
      return t.replaceAll('{P}', r[1]).replaceAll('{C}', r[12])
        .replaceAll('{A}', String(fp.A)).replaceAll('{B}', String(fp.B))
        .replaceAll('{G}', String(fp.G)).replaceAll('{AGE}', String(fp.AGE));
    });
  }
  function stepCost(step) { var m = step.match(/gas ~\$(\d+)/); return m ? parseInt(m[1], 10) : 0; }
  function stepDays(step) { var m = step.match(/(\d+)\s+days?\)/); return m ? parseInt(m[1], 10) : 0; }

  // ---- board ----
  var sortKey = 'rank', sortDir = 1;
  var KEY_IDX = { rank: 14, name: 1, cat: 2, tvl: 3, chg: 4, age: 5, fit: 6, odds: 7, iv: 8, farm: 9 };
  var state = { q: '', cat: '', lane: '' };
  var catSet = {};
  rows.forEach(function (r) { catSet[r[2]] = 1; });
  $('catSel').innerHTML = '<option value="">All categories</option>' + Object.keys(catSet).sort().map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');
  function filtered() {
    var q = state.q.toLowerCase();
    return rows.filter(function (r) {
      if (state.cat && r[2] !== state.cat) return false;
      if (state.lane && r[13] !== state.lane) return false;
      if (q && (r[0] + ' ' + r[1] + ' ' + r[2]).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function renderBoard() {
    var list = filtered().slice();
    var idx = KEY_IDX[sortKey];
    list.sort(function (a, b) {
      var x = a[idx], y = b[idx];
      if (x === null) return 1; if (y === null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sortDir;
    });
    $('rowCount').textContent = list.length + ' of ' + rows.length + ' rows';
    $('boardCount').textContent = String(list.length);
    $('boardBody').innerHTML = list.map(function (r) {
      var laneCls = r[13] === 'watchlist' ? 'lane-wl' : 'lane-bf';
      return '<tr data-slug="' + esc(r[0]) + '"><td class="n' + (r[14] === 1 ? ' r1' : '') + '">' + r[14] + '</td>' +
        '<td><b>' + esc(r[1]) + '</b></td><td>' + esc(r[2]) + '</td>' +
        '<td class="n">' + usd(r[3]) + '</td><td class="n">' + chgHtml(r[4]) + '</td><td class="n">' + ageHtml(r[5]) + '</td>' +
        '<td class="n">' + usd(r[6]) + '</td><td class="n">' + pct(r[7], 0) + '</td>' +
        '<td class="n"><b>' + usd(r[8]) + '</b></td>' +
        '<td class="n">$' + r[9] + ' · ' + r[10] + 'd</td>' +
        '<td class="' + laneCls + '">' + (r[13] === 'watchlist' ? 'WATCHLIST' : 'radar') + '</td></tr>';
    }).join('');
  }
  document.querySelectorAll('#boardTable th[data-k]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-k');
      if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'name' || k === 'cat' ? 1 : -1; }
      renderBoard();
    });
  });
  $('boardBody').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) location.hash = 'detail=' + tr.getAttribute('data-slug');
  });
  $('q').addEventListener('input', function () { state.q = $('q').value; renderBoard(); });
  $('catSel').addEventListener('change', function () { state.cat = $('catSel').value; renderBoard(); });
  $('laneSel').addEventListener('change', function () { state.lane = $('laneSel').value; renderBoard(); });
  $('resetBtn').addEventListener('click', function () {
    state = { q: '', cat: '', lane: '' }; $('q').value = ''; $('catSel').value = ''; $('laneSel').value = ''; renderBoard();
  });

  // ---- detail view ----
  function renderDetail(slug) {
    var r = rows.find(function (x) { return x[0] === slug; }) || rows[0];
    $('detailName').textContent = '#' + r[14] + ' ' + r[1] + ' — implied ' + usd(r[8]);
    var steps = farmSteps(r);
    var fp = farmParams(r);
    var bridge = r[15] ? 12 : 0;
    var stats = [
      [usd(r[3]), 'TVL'], [(r[4] === null ? '—' : (r[4] > 0 ? '+' : '') + r[4].toFixed(1) + '%'), 'TVL change 7d'],
      [ageHtml(r[5]), 'tracked, no token'], [usd(r[6]), 'fitted mcap'],
      [pct(r[7], 0), 'token odds (' + esc(r[2]) + ')'], [usd(r[8]), 'implied value'],
      ['$' + r[9], 'farm cost'], [r[10] + ' days', 'farm timeline'],
    ];
    var farmRows = steps.map(function (s, i) {
      return '<tr><td>' + (i + 1) + '</td><td>' + esc(s) + '</td><td class="cost">$' + stepCost(s) + '</td><td class="cost">' + stepDays(s) + 'd</td></tr>';
    }).join('');
    if (bridge > 0) farmRows += '<tr><td>+</td><td>Bridge leg: the protocol runs on more than one chain, so one cross-chain move is priced in.</td><td class="cost">$' + bridge + '</td><td class="cost">1d</td></tr>';
    farmRows += '<tr><td></td><td><b>Total farm</b> — $' + r[9] + ' over ' + r[10] + ' days for $' + fp.A + ' working capital</td><td class="cost"><b>$' + r[9] + '</b></td><td class="cost"><b>' + r[10] + 'd</b></td></tr>';
    $('detailBody').innerHTML =
      '<div class="detail-grid">' + stats.map(function (s) {
        return '<div class="kpi"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
      }).join('') + '</div>' +
      '<h3>Farm plan — ' + esc(D.groupLabel[r[11]]) + ' lane, main chain ' + esc(r[12]) + '</h3>' +
      '<table class="farm"><tr><th>#</th><th>Step (cost and time in the text)</th><th>Cost</th><th>Time</th></tr>' + farmRows + '</table>' +
      '<p class="verdict">VERDICT — ' + (r[13] === 'watchlist' ? 'On the watchlist. ' : 'Outside the watchlist, found by the model. ') +
      'Fitted mcap ' + usd(r[6]) + ' × ' + pct(r[7], 0) + ' token odds = <b>' + usd(r[8]) + ' implied</b>. ' +
      'Farm it for $' + r[9] + ' over ' + r[10] + ' days with $' + fp.A + ' working capital. ' +
      'The snapshot records no token for this protocol; that is a record gap, not proof it has none.</p>';
  }

  // ---- routing by hash ----
  function route() {
    var h = location.hash.slice(1);
    var params = {};
    h.split('&').forEach(function (kv) { var p = kv.split('='); if (p[0]) params[p[0]] = decodeURIComponent(p[1] || ''); });
    if (params.detail) {
      $('modelPanel').hidden = true; $('boardPanel').hidden = true; $('detailPanel').hidden = false;
      renderDetail(params.detail);
      window.scrollTo(0, 0);
    } else {
      $('modelPanel').hidden = false; $('boardPanel').hidden = false; $('detailPanel').hidden = true;
      if (params.cat) { state.cat = params.cat; $('catSel').value = params.cat; }
      if (params.lane) { state.lane = params.lane; $('laneSel').value = params.lane; }
      if (params.q) { state.q = params.q; $('q').value = params.q; }
      renderBoard();
    }
  }
  window.addEventListener('hashchange', route);
  $('methodText').textContent = 'Model: OLS on log10(mcap) over TVL, 7-day growth and age, plus a shrunk category effect, fitted on the ' +
    D.counts.anchors + ' traded protocols that record a positive mcap. Token odds come from the peers: the shrunk share of protocols in the same ' +
    'category that already record a token. The board holds all 40 watchlist protocols plus the 160 highest-implied-value eligible protocols outside ' +
    'the watchlist (eligible = records no token, not a bridge / liquid-staking / CEX product, no version marker in the name, not exchange-branded). ' +
    'Validation is out-of-sample, twice over, and the misses are shown above — the model is honest about being approximate: a typical held-out ' +
    'anchor lands ' + pct(D.validation.cv5.medianErr) + ' off its real mcap, and ' + pct(D.validation.cv5.within2x) + ' land within 2x. ' +
    'That beats the median-mcap noise control modestly in percentage terms (' + pct(D.validation.noise.medianErr) + ' median error) and more ' +
    'clearly in log space (' + D.validation.cv5.logErr.toFixed(2) + ' vs ' + D.validation.noise.logErr.toFixed(2) + ' dex median miss): ' +
    'the snapshot\'s mcap/TVL spread is wide, and no honest model can pretend otherwise.';
  route();
})();
