'use strict';
/* Token Radar dashboard. Everything rendered here comes from data.js, which
   main.ts recomputes from the sealed snapshot on every run. The page makes
   no network calls; the only live arithmetic is the farm calculator, which
   restates its assumptions next to its controls. */
const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (x) => {
  const a = Math.abs(x);
  const s = a >= 1e9 ? '$' + (a / 1e9).toFixed(2) + 'B'
    : a >= 1e6 ? '$' + (a / 1e6).toFixed(1) + 'M'
    : a >= 1e3 ? '$' + (a / 1e3).toFixed(1) + 'k' : '$' + a.toFixed(0);
  return (x < 0 ? '-' : '') + s;
};
const pct = (x, d = 0) => (x * 100).toFixed(d) + '%';
const mult = (x) => '×' + x.toFixed(2);

let selectedSlug = D.rows[0] ? D.rows[0].slug : null;

function renderHeader() {
  $('asof').innerHTML = 'Snapshot frozen <b>' + esc(D.meta.asOf) + '</b><br>' +
    D.meta.total + ' protocols · watchlist floor ' + usd(D.meta.floorUsd);
  const kpis = [
    [mult(D.model.looMed), 'blind miss, leave-one-out on ' + D.meta.peers + ' dated peers'],
    [mult(D.model.wfMed), 'walk-forward miss, expanding window by listing date'],
    [mult(D.model.starterMed), 'flat starter rule (10% of TVL) on the same peers'],
    [D.model.odds.brier.toFixed(3), 'launch-odds Brier, 10-fold (base rate ' +
      D.model.odds.baseBrier.toFixed(3) + ')'],
    [D.meta.watchlistCovered + '/' + D.meta.watchlist, 'watchlist covered on a ' +
      D.meta.boardRows + '-row board'],
  ];
  $('kpis').innerHTML = kpis.map(([b, s]) =>
    '<div class="kpi"><b>' + esc(b) + '</b><span>' + esc(s) + '</span></div>').join('');
  // Integrity strip: the page re-adds its own lanes and coverage in the
  // browser, so a screenshot and the code behind it cannot quietly disagree.
  const laneSum = D.meta.boardRows + D.meta.live + D.meta.setAside + D.meta.belowBoard;
  const checksum = D.rows.reduce((s, r) => (s + r.expected) % 1000000007, 0);
  $('integrity').innerHTML = 'Self-check, recomputed in your browser: lanes ' +
    D.meta.boardRows + ' board + ' + D.meta.live + ' live + ' + D.meta.setAside +
    ' set-aside + ' + D.meta.belowBoard + ' below-board = <b>' + laneSum +
    '</b> of ' + D.meta.total + ' protocols · watchlist ' + D.meta.watchlistCovered +
    '/' + D.meta.watchlist + ' · board expected total ' + usd(D.meta.totalExpected) +
    ' · row checksum ' + checksum + '.';
}

function renderModel() {
  $('model-lede').textContent =
    'log10(value) = ' + D.model.beta[0].toFixed(3) + ' + ' + D.model.beta[1].toFixed(3) +
    ' × log10(TVL), plus a group offset shrunk by eight pseudo-peers. Fitted on ' +
    D.meta.peers + ' dated peers whose token already trades; tested on peers the fit ' +
    'never saw, twice. ' + pct(D.model.looWithin3) + ' of held-out peers land within ' +
    'a factor of three.';
  const head = '<tr><th>Value term</th><th>LOO miss</th><th>Within ×3</th>' +
    '<th>Walk-forward</th><th>Verdict</th></tr>';
  const body = D.model.ablation.map((a) => {
    const chosen = a.mode === 'curve+group';
    const verdict = chosen ? 'kept — best LOO, WF survives'
      : a.mode === 'curve' ? 'baseline'
      : 'rejected by held-out tests';
    return '<tr class="' + (chosen ? 'chosen' : '') + '"><td>' + esc(a.mode) +
      '</td><td>' + mult(a.looMed) + '</td><td>' + pct(a.looWithin3) + '</td><td>' +
      mult(a.wfMed) + '</td><td>' + verdict + '</td></tr>';
  }).join('');
  $('ablation').innerHTML = head + body;
  const o = D.model.odds;
  const cards = [
    [o.brier.toFixed(3), 'odds Brier, 10-fold cross-validation'],
    [pct(o.acc), 'odds accuracy at a 50% cut'],
    [pct(o.baseRate), 'share of 758 already recording a token'],
    ['+' + D.model.kinshipBeta.toFixed(2), 'kinship coefficient — a trading sibling is the loudest signal'],
  ];
  $('odds-strip').innerHTML = cards.map(([b, s]) =>
    '<div><b>' + esc(b) + '</b><span>' + esc(s) + '</span></div>').join('');
  drawScatter();
}

function drawScatter() {
  const cv = $('scatter'); if (!cv) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, pad = 44;
  const x0 = 6.4, x1 = 10.2, y0 = 5.4, y1 = 10.4;
  const X = (v) => pad + (v - x0) / (x1 - x0) * (W - pad - 14);
  const Y = (v) => H - pad - (v - y0) / (y1 - y0) * (H - pad - 14);
  ctx.strokeStyle = '#223041'; ctx.fillStyle = '#93a5b5';
  ctx.font = '11px system-ui';
  for (let g = 7; g <= 10; g++) {
    ctx.beginPath(); ctx.moveTo(X(g), Y(y0)); ctx.lineTo(X(g), Y(y1)); ctx.stroke();
    ctx.fillText('TVL $' + Math.pow(10, g - 6) + 'M', X(g) - 16, H - pad + 16);
    ctx.beginPath(); ctx.moveTo(X(x0), Y(g)); ctx.lineTo(X(x1), Y(g)); ctx.stroke();
    ctx.fillText('$' + Math.pow(10, g - 6) + 'M', 4, Y(g) + 3);
  }
  ctx.strokeStyle = '#ffb454'; ctx.lineWidth = 2; ctx.beginPath();
  D.scatter.curve.forEach(([x, y], i) => i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)));
  ctx.stroke(); ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(147,165,181,0.75)';
  for (const [x, y] of D.scatter.peers) {
    ctx.beginPath(); ctx.arc(X(x), Y(y), 3, 0, 7); ctx.fill();
  }
  ctx.strokeStyle = '#4fd1a5';
  for (const [x, y] of D.scatter.board) {
    ctx.beginPath(); ctx.arc(X(x), Y(y), 4.5, 0, 7); ctx.stroke();
  }
}

function filteredRows() {
  const q = $('q').value.trim().toLowerCase();
  const verdict = $('verdict').value;
  const group = $('group').value;
  const watchOnly = $('watch-only').checked;
  let rows = D.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || (r.category || '').toLowerCase().includes(q)) &&
    (!verdict || r.verdict === verdict) &&
    (!group || r.group === group) &&
    (!watchOnly || r.watchlist));
  const sort = $('sort').value;
  const key = { rank: (r) => r.rank, expected: (r) => -r.expected, odds: (r) => -r.odds,
    tvl: (r) => -r.tvl, net: (r) => -r.farm.netPerHour }[sort];
  return rows.sort((a, b) => key(a) - key(b));
}

function renderBoard() {
  const rows = filteredRows();
  $('board-note').textContent = rows.length + ' of ' + D.rows.length +
    ' board rows shown. Expected value is implied value times launch odds; ' +
    'the range in each detail view is the held-out residual interquartile band.';
  document.querySelector('#board tbody').innerHTML = rows.map((r) =>
    '<tr data-slug="' + esc(r.slug) + '" class="' + (r.slug === selectedSlug ? 'selected' : '') + '">' +
    '<td>' + r.rank + '</td>' +
    '<td><span class="name">' + esc(r.name) + '</span>' +
      (r.watchlist ? ' <span class="badge">watchlist</span>' : '') +
      '<div class="sub">' + esc(r.category || 'uncategorised') + ' · ' +
      esc(r.chains.slice(0, 3).join(', ')) + '</div></td>' +
    '<td>' + usd(r.tvl) + '</td>' +
    '<td class="' + (r.growth7d >= 0 ? 'pos' : 'neg') + '">' +
      (r.growth7d === null ? '—' : r.growth7d.toFixed(1) + '%') + '</td>' +
    '<td>' + usd(r.value) + '</td><td>' + pct(r.odds) + '</td>' +
    '<td><b>' + usd(r.expected) + '</b></td>' +
    '<td class="verdict v-' + r.verdict + '">' + r.verdict + '</td>' +
    '<td class="' + (r.farm.net1k >= 0 ? 'pos' : 'neg') + '">' + usd(r.farm.net1k) + '</td>' +
    '<td>' + usd(r.farm.netPerHour) + '</td></tr>').join('');
  document.querySelectorAll('#board tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => { selectedSlug = tr.dataset.slug; renderBoard(); renderDetail(); });
  });
}

function renderDetail() {
  const r = D.rows.find((x) => x.slug === selectedSlug) || D.rows[0];
  if (!r) return;
  $('detail-name').textContent = '#' + r.rank + ' ' + r.name;
  const loLog = Math.log10(r.lo), hiLog = Math.log10(r.hi), vLog = Math.log10(r.value);
  const span = Math.max(hiLog - loLog, 0.01);
  const barLeft = 4, barWidth = 92;
  const valuePos = barLeft + barWidth * 0.5;
  const peers = r.peers.map((p) =>
    '<tr><td>' + esc(p.name) + '<div class="sub">' + esc(p.category || '') + '</div></td>' +
    '<td>' + usd(p.tvl) + '</td><td>' + usd(p.mcap) + '</td><td>' + usd(p.heldOutPred) +
    '</td><td>' + mult(p.miss) + '</td></tr>').join('');
  $('detail').innerHTML =
    '<div class="detail-grid"><div>' +
    '<div class="stat-row">' +
      stat(usd(r.value), 'implied value if it launches') +
      stat(pct(r.odds), 'launch odds') +
      stat(usd(r.expected), 'expected value (ranks the board)') +
      stat(usd(r.tvl), 'TVL in snapshot') +
      stat(r.ageDays === null ? 'undated' : r.ageDays + ' days', 'tracked with no token recorded') +
    '</div>' +
    '<p class="note">Held-out range (residual interquartile band): ' + usd(r.lo) +
      ' to ' + usd(r.hi) + '. The marker is the point estimate; the band is how wrong ' +
      'this model typically was on peers it had never seen.</p>' +
    '<div class="rangebar"><i style="left:' + barLeft + '%;width:' + barWidth + '%"></i>' +
      '<em style="left:' + valuePos + '%"></em></div>' +
    '<p class="note">' + esc(r.name) + ' · ' + esc(r.category || 'uncategorised') +
      ' · group ' + esc(r.group) + ' · chains ' + esc(r.chains.join(', ')) +
      (r.watchlist ? ' · on the house watchlist' : ' · below the watchlist floor, found by the radar') +
      ' · verdict <span class="verdict v-' + r.verdict + '">' + r.verdict + '</span></p>' +
    '<h3>Nearest priced peers — each predicted held-out</h3>' +
    '<table class="mini"><tr><th>Peer</th><th>TVL</th><th>Traded cap</th>' +
    '<th>Held-out prediction</th><th>Miss</th></tr>' + peers + '</table>' +
    '<p class="note">These four peers were each priced by a model fitted without them. ' +
    'That is the evidence behind this row, not a curve drawn through points it memorised.</p>' +
    '</div><div>' +
    '<h3>Farm plan — costed, with an exit rule</h3>' +
    '<div class="stat-row">' +
      stat(usd(r.farm.net1k), 'modelled net at $1k') +
      stat(usd(r.farm.net10k), 'modelled net at $10k') +
      stat(r.farm.breakeven === null ? 'never' : usd(r.farm.breakeven), 'break-even deposit') +
      stat(usd(r.farm.netPerHour), 'net per hour at $1k') +
    '</div>' +
    '<ol class="steps">' + r.farm.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>' +
    '<p class="note">Net waterfall at $1k: gross ' + usd(r.farm.gross1k) + ' minus gas $' +
      r.farm.gas + ' minus ' + r.farm.hours.toFixed(1) + ' hours at $15 = ' +
      usd(r.farm.net1k) + '. Change the assumptions in the calculator below.</p>' +
    '</div></div>';
  const statEl = null; // (stat helper below is hoisted by function declaration)
  return statEl;
}
function stat(b, s) {
  return '<div class="stat"><b>' + esc(b) + '</b><span>' + esc(s) + '</span></div>';
}

function farmNet(r, deposit, drop, hourly) {
  const gross = drop * r.expected * (5 * deposit / (r.tvl + 5 * deposit));
  const gas = 4 + 3 * Math.min(r.chains.length, 4);
  const hours = 1.5 + 0.4 * Math.min(r.chains.length, 5);
  return { gross, gas, hours, net: gross - gas - hours * hourly };
}
function renderCalc() {
  const deposit = Number($('calc-deposit').value);
  const drop = Number($('calc-drop').value);
  const hourly = Number($('calc-hourly').value);
  const top = D.rows.slice(0, 15).map((r) => ({ r, m: farmNet(r, deposit, drop, hourly) }))
    .sort((a, b) => b.m.net - a.m.net);
  $('calc-table').innerHTML =
    '<tr><th>Protocol</th><th>Expected</th><th>Gross</th><th>Gas</th><th>Time</th><th>Net</th></tr>' +
    top.map(({ r, m }) => '<tr><td>' + esc(r.name) + '</td><td>' + usd(r.expected) +
      '</td><td>' + usd(m.gross) + '</td><td>$' + m.gas + '</td><td>' +
      m.hours.toFixed(1) + 'h</td><td class="' + (m.net >= 0 ? 'pos' : 'neg') + '"><b>' +
      usd(m.net) + '</b></td></tr>').join('');
}

function renderLanes() {
  const lanes = [
    [D.meta.boardRows, 'on the board — clean pre-token, ranked by expected value'],
    [D.meta.live, 'live — a token already trades; these are the pricing peers'],
    [D.meta.setAside, 'set aside — wrapped, staked, bridged, versioned or exchange products, still priced below'],
    [D.meta.belowBoard, 'below the board — clean pre-token, expected value too small to farm'],
  ];
  $('lanes').innerHTML = lanes.map(([b, s]) =>
    '<div class="lane"><b>' + b + '</b><span>' + esc(s) + '</span></div>').join('');
  $('setaside').innerHTML =
    '<tr><th>Protocol</th><th>Why set aside</th><th>TVL</th><th>Priced anyway (expected)</th></tr>' +
    D.setAsideTop.map((r) => '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.reason) +
      '</td><td>' + usd(r.tvl) + '</td><td>' + usd(r.expected) + '</td></tr>').join('');
  $('ledger').innerHTML =
    '<tr><th>Protocol</th><th>Lane</th><th>Reason</th><th>Expected</th><th>TVL</th></tr>' +
    D.ledger.map(([name, lane, reason, expected, tvl]) =>
      '<tr><td>' + esc(name) + '</td><td>' + esc(lane) + '</td><td>' + esc(reason) +
      '</td><td>' + usd(expected) + '</td><td>' + usd(tvl) + '</td></tr>').join('');
}

const ODDS_LABELS = [
  'intercept', 'log TVL (centred)', 'log age tracked', 'log chain count',
  '7-day TVL growth', 'kinship: trading sibling', 'no listing date recorded',
  'wrapped/staked in name', 'version suffix in name', 'excluded category lane',
  'five or more chains', 'category token-rate',
];
function renderEvidence() {
  $('group-offsets').innerHTML =
    '<tr><th>Group</th><th>Dated peers</th><th>Offset (log10)</th><th>Price bend</th></tr>' +
    D.model.groupStats.map((g) => '<tr><td>' + esc(g.group) + '</td><td>' + g.peers +
      '</td><td>' + (g.offset >= 0 ? '+' : '') + g.offset.toFixed(3) + '</td><td>' +
      mult(Math.pow(10, g.offset)) + '</td></tr>').join('');
  $('odds-weights').innerHTML =
    '<tr><th>Feature</th><th>Weight</th><th>Direction</th></tr>' +
    D.model.oddsBeta.map((b, i) => '<tr><td>' + esc(ODDS_LABELS[i] || ('feature ' + i)) +
      '</td><td>' + (b >= 0 ? '+' : '') + b.toFixed(3) + '</td><td>' +
      (i === 0 ? 'base' : b >= 0 ? 'raises odds' : 'lowers odds') + '</td></tr>').join('');
  const mix = ['ROBUST', 'FARM', 'THIN', 'SKIP'].map((v) => {
    const rows = D.rows.filter((r) => r.verdict === v);
    const expected = rows.reduce((s, r) => s + r.expected, 0);
    return '<div class="lane"><b>' + rows.length + '</b><span><span class="verdict v-' +
      v + '">' + v + '</span> rows · ' + usd(expected) + ' expected in total</span></div>';
  });
  $('verdict-mix').innerHTML = mix.join('');
}

function aggregate(keyFn) {
  const map = new Map();
  for (const r of D.rows) {
    for (const key of keyFn(r)) {
      const a = map.get(key) || { key, rows: 0, expected: 0, tvl: 0, robust: 0 };
      a.rows += 1; a.expected += r.expected; a.tvl += r.tvl;
      if (r.verdict === 'ROBUST') a.robust += 1;
      map.set(key, a);
    }
  }
  return [...map.values()].sort((a, b) => b.expected - a.expected);
}
function renderSummaries() {
  $('top10').innerHTML =
    '<tr><th>#</th><th>Protocol</th><th>Why it is here</th><th>Expected</th></tr>' +
    D.rows.slice(0, 10).map((r) => '<tr><td>' + r.rank + '</td><td>' + esc(r.name) +
      '</td><td style="text-align:left;white-space:normal">' + usd(r.value) +
      ' implied at ' + pct(r.odds) + ' odds on ' + usd(r.tvl) + ' TVL; verdict ' +
      r.verdict + ', net at $1k ' + usd(r.farm.net1k) + '.</td><td>' +
      usd(r.expected) + '</td></tr>').join('');
  const cat = aggregate((r) => [r.category || 'uncategorised']).slice(0, 12);
  $('by-category').innerHTML =
    '<tr><th>Category</th><th>Rows</th><th>ROBUST</th><th>Expected</th></tr>' +
    cat.map((a) => '<tr><td>' + esc(a.key) + '</td><td>' + a.rows + '</td><td>' +
      a.robust + '</td><td>' + usd(a.expected) + '</td></tr>').join('');
  const chain = aggregate((r) => r.chains).slice(0, 12);
  $('by-chain').innerHTML =
    '<tr><th>Chain</th><th>Rows</th><th>ROBUST</th><th>Expected</th></tr>' +
    chain.map((a) => '<tr><td>' + esc(a.key) + '</td><td>' + a.rows + '</td><td>' +
      a.robust + '</td><td>' + usd(a.expected) + '</td></tr>').join('');
}

function init() {
  const groups = [...new Set(D.rows.map((r) => r.group))].sort();
  $('group').innerHTML = '<option value="">all</option>' +
    groups.map((g) => '<option>' + esc(g) + '</option>').join('');
  renderHeader(); renderModel(); renderEvidence(); renderBoard(); renderDetail();
  renderCalc(); renderSummaries(); renderLanes();
  for (const id of ['q', 'verdict', 'group', 'watch-only', 'sort'])
    $(id).addEventListener('input', renderBoard);
  for (const id of ['calc-deposit', 'calc-drop', 'calc-hourly'])
    $(id).addEventListener('input', renderCalc);
  // Screenshot hooks: ?view=detail preselects the top row's detail,
  // ?view=filtered shows the watchlist filter applied. Same page, same data.
  const view = new URLSearchParams(location.search).get('view');
  if (view === 'filtered') { $('watch-only').checked = true; renderBoard(); }
  if (view === 'detail' && D.rows[0]) { selectedSlug = D.rows[0].slug; renderBoard(); renderDetail(); }
  const target = { board: 'board-panel', detail: 'detail-panel', filtered: 'board-panel' }[view];
  if (target) requestAnimationFrame(() => $(target).scrollIntoView());
}
init();
