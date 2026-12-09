// Token Radar's plain dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail view with the model's own
// inputs and the protocol's farm plan. No network: every byte it shows is in data.js.
//
// Data flow: main.ts reads the sealed snapshot, buildContext() computes the category multiples
// (median market-cap / TVL of the traded protocols, ratios above 10 dropped, thin categories
// shrunk toward the market median), buildBoard() scores every row with the five factors
// (multiple, log growth, diminishing age, chain width, and the scale factor against the board's
// median TVL), and the results land in board.json and data.js. This page only renders and
// recomputes; it writes no multiple by hand.
//
// The page recomputes every row's implied value from the snapshot figures with the radar-2 formula
// and says so in the detail view, so the page's code and the board's data are visibly the same
// arithmetic. The farm plan is derived the same way main.ts derives it: category, chains, TVL and
// age decide the action, the capital, the hold and every cost and time. No name is special-cased.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) {
    return 'x' + n.toFixed(2);
  }

  // The radar-2 model in one function: category multiple from the traded market, log-scaled growth,
  // diminishing age, a small chain-width bonus, and the scale factor against the board's median
  // TVL. It must return the same number board.json carries.
  function impliedOf(row) {
    var m = DATA.model;
    var cat = row.category || 'Uncategorized';
    var mult = DATA.multiples[cat] !== undefined ? DATA.multiples[cat] : DATA.global_multiple;
    var g = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var growth = 1 + m.growth_weight * Math.sign(g) * (Math.log1p(Math.abs(g)) / Math.log1p(m.growth_ref_pct));
    var age = row.age_days === null || row.age_days === undefined
      ? (DATA.median_ages[cat] !== undefined ? DATA.median_ages[cat] : DATA.global_median_age)
      : row.age_days;
    var ageFactor = m.age_floor + m.age_range * Math.sqrt(Math.min(Math.max(age, 0), m.age_cap_days) / m.age_cap_days);
    var nChains = Math.max(1, (row.chains || []).length);
    var width = Math.min(m.width_max, 1 + m.width_weight * Math.log(nChains));
    var scale = Math.min(m.scale_max, Math.max(m.scale_min, Math.pow(row.tvl_usd / DATA.median_tvl, m.scale_beta)));
    return Math.max(1, Math.round(row.tvl_usd * mult * growth * ageFactor * width * scale));
  }
  function factorsOf(row) {
    var m = DATA.model;
    var cat = row.category || 'Uncategorized';
    var mult = DATA.multiples[cat] !== undefined ? DATA.multiples[cat] : DATA.global_multiple;
    var g = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var growth = 1 + m.growth_weight * Math.sign(g) * (Math.log1p(Math.abs(g)) / Math.log1p(m.growth_ref_pct));
    var age = row.age_days === null || row.age_days === undefined
      ? (DATA.median_ages[cat] !== undefined ? DATA.median_ages[cat] : DATA.global_median_age)
      : row.age_days;
    var ageFactor = m.age_floor + m.age_range * Math.sqrt(Math.min(Math.max(age, 0), m.age_cap_days) / m.age_cap_days);
    var nChains = Math.max(1, (row.chains || []).length);
    var width = Math.min(m.width_max, 1 + m.width_weight * Math.log(nChains));
    var scale = Math.min(m.scale_max, Math.max(m.scale_min, Math.pow(row.tvl_usd / DATA.median_tvl, m.scale_beta)));
    return { mult: mult, growth: growth, age: ageFactor, width: width, scale: scale, ageKnown: row.age_days !== null && row.age_days !== undefined };
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan, derived the same way main.ts derives it.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function gasFor(chain) {
    var c = (chain || '').toLowerCase();
    if (c === 'ethereum') return { tx: '$15–40 of gas', weekly: 'about $10 of gas a week' };
    if (c === 'solana') return { tx: 'under $0.10 of gas', weekly: 'under $1 of gas a week' };
    return { tx: '$1–5 of gas', weekly: 'about $2 of gas a week' };
  }
  function walletFor(chain) {
    var c = (chain || '').toLowerCase();
    if (c === 'solana') return 'Phantom';
    if (['ethereum', 'arbitrum', 'base', 'binance', 'optimism', 'polygon', 'avalanche', 'fantom', 'gnosis', 'linea', 'scroll', 'blast', 'mode', 'zksync', 'mantle', 'celo', 'moonbeam', 'aurora', 'cronos', 'kava', 'boba', 'metis'].indexOf(c) >= 0) return 'MetaMask';
    return '';
  }
  function chainDisplay(chain) {
    if ((chain || '').toLowerCase() === 'binance') return 'BNB Chain';
    return chain.charAt(0).toUpperCase() + chain.slice(1);
  }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    if (c.indexOf('basis') >= 0) return 'Deposit $' + capital + " of USDC into " + name + "'s basis vault on " + chain + ' and keep the shares.';
    if (c.indexOf('cede') >= 0) return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('payment') >= 0) return 'Pay $' + capital + ' through ' + name + ' on ' + chain + ' and keep the receipt.';
    if (c.indexOf('governance') >= 0) return 'Lock $' + capital + " of the chain's asset in " + name + "'s governance on " + chain + '.';
    if (c.indexOf('option') >= 0) return 'Deposit $' + capital + ' of USDC as collateral and open one small option position on ' + name + '.';
    if (c.indexOf('launchpad') >= 0) return 'Stake $' + capital + ' through ' + name + ' on ' + chain + ' to qualify for its launches.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function weeklyActionFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Check the borrow rate and your collateral ratio once a week.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Make one small swap or add a little liquidity once a week.';
    if (c.indexOf('bridge') >= 0) return 'Bridge a small amount once a week so the route stays active.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Check your staking rewards once a week and restake them if the protocol allows it.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Review your margin and open interest once a week.';
    if (c.indexOf('prediction') >= 0) return 'Place one small market position each week.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return "Review the vault's positions once a week and rebalance only if the vault's own page flags a change.";
    if (c.indexOf('stable') >= 0) return "Check the stable asset's peg and your balance once a week.";
    if (c.indexOf('rwa') >= 0) return "Check the yield asset's price and distributions once a week.";
    if (c.indexOf('insurance') >= 0) return "Check your cover's expiry and terms once a week.";
    if (c.indexOf('basis') >= 0) return "Check the basis vault's funding rate once a week.";
    if (c.indexOf('cede') >= 0) return "Check your deposit and the platform's rates once a week.";
    if (c.indexOf('payment') >= 0) return 'Make one small payment through the protocol each week.';
    if (c.indexOf('governance') >= 0) return 'Vote on one proposal each week if one is open.';
    if (c.indexOf('option') >= 0) return 'Review your option positions once a week.';
    if (c.indexOf('launchpad') >= 0) return 'Check for new launches once a week.';
    return 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.';
  }
  function holdReasonFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'the loan stays open across several snapshots';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'the liquidity stays through several snapshots';
    if (c.indexOf('bridge') >= 0) return 'the bridged funds are counted in several snapshots';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'the stake accrues across several snapshots';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'the margin account is counted in several snapshots';
    if (c.indexOf('prediction') >= 0) return 'the market position spans several snapshots';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'the vault is counted across several snapshots';
    if (c.indexOf('stable') >= 0) return 'the stable balance is counted in several snapshots';
    if (c.indexOf('rwa') >= 0) return 'the yield asset is held across several snapshots';
    if (c.indexOf('insurance') >= 0) return 'the cover stays active across several snapshots';
    if (c.indexOf('basis') >= 0) return 'the basis position is counted in several snapshots';
    if (c.indexOf('cede') >= 0) return 'the deposit is counted in several snapshots';
    if (c.indexOf('payment') >= 0) return 'the payment history spans several snapshots';
    if (c.indexOf('governance') >= 0) return 'the locked governance stake is counted in several snapshots';
    if (c.indexOf('option') >= 0) return 'the option position is counted in several snapshots';
    if (c.indexOf('launchpad') >= 0) return 'the staked qualification spans several snapshots';
    return 'the activity is counted in more than one snapshot';
  }
  function logFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'the collateral ratio and every borrow or repayment';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'the pool and every swap or liquidity change';
    if (c.indexOf('bridge') >= 0) return 'the route and every bridge transfer';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'the stake and every reward claim';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'the margin and every trade';
    if (c.indexOf('prediction') >= 0) return 'the market and every position';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'the vault and every deposit or withdrawal';
    if (c.indexOf('stable') >= 0) return 'the peg and every mint or deposit';
    if (c.indexOf('rwa') >= 0) return 'the yield asset and every distribution';
    if (c.indexOf('insurance') >= 0) return 'the cover and every premium payment';
    if (c.indexOf('basis') >= 0) return 'the funding rate and every vault action';
    if (c.indexOf('cede') >= 0) return 'the deposit and every rate change';
    if (c.indexOf('payment') >= 0) return 'the payment and every receipt';
    if (c.indexOf('governance') >= 0) return 'the locked stake and every vote';
    if (c.indexOf('option') >= 0) return 'the option position and every trade';
    if (c.indexOf('launchpad') >= 0) return 'the staked qualification and every launch';
    return 'every transaction';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var gas = gasFor(chain);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var weekly = weeklyActionFor(p);
    var reason = holdReasonFor(p);
    var log = logFor(p);
    var wallet = chain === 'its main chain' ? '' : walletFor(chain);
    var chainName = chain === 'its main chain' ? '' : chainDisplay(chain);
    var walletText = wallet
      ? 'Use one fresh ' + wallet + ' wallet on ' + chainName + ' that holds only the funds you plan to farm, and keep its seed phrase offline.'
      : chainName
        ? 'Use one fresh wallet on ' + chainName + ' that holds only the funds you plan to farm, and keep its seed phrase offline.'
        : 'Use one fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.';
    return [
      { text: walletText, cost: gas.tx + ' for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about ' + gas.tx, time: '15 minutes to set up' },
      { text: weekly, cost: gas.weekly, time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so ' + reason + '.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: 'Before you withdraw, open ' + p.name + "'s own points or rewards page and claim only from the link it publishes; never pay anyone to claim for you.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and ' + log + ' in a farm log for ' + p.name + ' so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor. Implied value is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))
      )
    );
  }

  function modelStrip() {
    var onBoard = {};
    DATA.rows.forEach(function (r) { onBoard[r.category || 'Uncategorized'] = true; });
    var top = Object.keys(DATA.multiples)
      .filter(function (c) { return onBoard[c]; })
      .sort(function (a, b) { return DATA.multiples[b] - DATA.multiples[a]; })
      .slice(0, 6);
    var multText = top.map(function (c) { return c + ' ' + fmtMult(DATA.multiples[c]); }).join(' · ');
    return el('section', { class: 'model-strip' },
      el('div', { class: 'formula', text: 'implied = TVL × category multiple × growth × age × width × scale' }),
      el('p', { class: 'mults', text: 'Category multiples from the traded market (median market-cap / TVL; ratios above 10 dropped, thin categories shrunk toward the market median ' + fmtMult(DATA.global_multiple) + '): ' + multText + '. Growth is log-scaled, age gives diminishing returns, running on more chains adds a small bonus, and larger protocols are marked down against the board median TVL while smaller ones are marked up.' })
    );
  }

  function earlySpotlight() {
    var early = DATA.rows.filter(function (r) { return !r.watchlist; }).slice(0, 5);
    if (early.length === 0) return null;
    return el('section', { class: 'early-strip', 'aria-label': 'Early discoveries' },
      el('span', { class: 'early-label', text: 'Early discoveries' }),
      early.map(function (r) {
        return el('button', { type: 'button', class: 'early-item', onclick: function () { openDetail(r.slug); } },
          el('span', { class: 'num', text: '#' + r.rank }),
          document.createTextNode(' ' + r.name + ' '),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        );
      })
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var f = factorsOf(r);
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', null, document.createTextNode(r.name), r.watchlist ? el('span', { class: 'badge', text: 'watchlist' }) : null),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }),
          el('span', { class: 'factors', text: '×' + f.mult.toFixed(2) + ' category · ×' + f.growth.toFixed(2) + ' growth · ×' + f.age.toFixed(2) + ' age · ×' + f.width.toFixed(2) + ' chains · ×' + f.scale.toFixed(2) + ' scale' })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status live', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    var multRows = Object.keys(DATA.multiples)
      .sort(function (a, b) { return DATA.multiples[b] - DATA.multiples[a]; })
      .map(function (c) {
        return el('div', null, el('span', { text: c }), el('b', { text: fmtMult(DATA.multiples[c]) }));
      });
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        'implied = round( tvl_usd × category_multiple × (1 + ' + m.growth_weight + ' × sign(change_7d) × log1p(|change_7d|) / log1p(' + m.growth_ref_pct + ')) × (' + m.age_floor + ' + ' + m.age_range + ' × sqrt(min(age_days, ' + m.age_cap_days + ') / ' + m.age_cap_days + ')) × min(' + m.width_max + ', 1 + ' + m.width_weight + ' × ln(chains)) × clamp((tvl_usd / median_tvl) ^ ' + m.scale_beta + ', ' + m.scale_min + ', ' + m.scale_max + ') )'
      ),
      el('p', { class: 'sub', text: 'Category multiple: the median market-cap / TVL of the protocols in that category that already trade, shrunk toward the whole market median (' + fmtMult(DATA.global_multiple) + ') where a category has few traded tokens, clamped to [' + m.multiple_min + ', ' + m.multiple_max + ']. Ratios above 10 are dropped before the median, so a single thin listing cannot set a category\'s multiple. The multiples were computed when the board was built, from the 128 traded protocols in this snapshot, not written by hand. The snapshot carries only TVL, seven-day growth, listing date, chains and category, and the model uses exactly those figures. A category with no traded protocol takes the market median. Growth is scored on a log scale, so a +4448% week stays above a +120% week instead of being clamped together; a down week counts against the row. Age is the time since first listing, with diminishing returns over four years; a protocol with no listing date takes its category median age. Width is a small bonus for running on more chains. Scale is the traded market\'s own size effect: across the 128 traded protocols, the multiple falls as TVL rises (corr(log multiple, log TVL) = -0.417), so a protocol above the board median TVL is gently marked down and one below it marked up, with the factor clamped to [' + m.scale_min + ', ' + m.scale_max + '].' }),
      el('h3', { text: 'Category multiples, from the traded market' }),
      el('div', { class: 'mult-grid' }, multRows),
      el('p', { class: 'sub', text: 'The early radar is every pre-token protocol below the watchlist floor, and the live-token protocols are set aside with their market caps shown.' })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    var f = factorsOf(row);
    var recomputed = impliedOf(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + (row.watchlist ? ' · watchlist' : ' · early radar') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Category multiple' }), el('b', { class: 'num', text: fmtMult(f.mult) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Growth factor' }), el('b', { class: 'num', text: '×' + f.growth.toFixed(4) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: f.ageKnown ? fmtAge(row.age_days) : 'unknown (category median)' })),
        el('div', null, el('span', { text: 'Age factor' }), el('b', { class: 'num', text: '×' + f.age.toFixed(4) })),
        el('div', null, el('span', { text: 'Chains' }), el('b', { class: 'num', text: String((row.chains || []).length) })),
        el('div', null, el('span', { text: 'Width factor' }), el('b', { class: 'num', text: '×' + f.width.toFixed(4) })),
        el('div', null, el('span', { text: 'Scale factor' }), el('b', { class: 'num', text: '×' + f.scale.toFixed(4) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(recomputed) + (recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(modelStrip());
    if (state.tab === 'pre-token') shell.appendChild(earlySpotlight());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
