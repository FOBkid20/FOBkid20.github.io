(function () {
    'use strict';

    var NY_ZONE = 'America/New_York';
    var STALE_DAYS = 30;
    var STORAGE_KEY = 'broadwayPlanner.v1';
    var WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

    var METHOD_LABELS = {
        'digital-lottery': 'Digital lottery',
        'in-person-lottery': 'In-person lottery',
        'digital-rush': 'Digital rush',
        'in-person-rush': 'In-person rush',
        'student-rush': 'Student rush',
        'standing-room': 'Standing room',
        'youth-program': 'Youth program'
    };
    var METHOD_RANK = {
        'digital-lottery': 0, 'in-person-lottery': 1, 'digital-rush': 2, 'in-person-rush': 3,
        'student-rush': 4, 'youth-program': 5, 'standing-room': 6
    };
    var DEFAULT_GROUP = {
        'digital-lottery': 'dayBefore', 'in-person-lottery': 'dayBefore',
        'digital-rush': 'morningOf', 'in-person-rush': 'morningOf', 'student-rush': 'morningOf',
        'youth-program': 'morningOf', 'standing-room': 'beforeCurtain'
    };
    var GROUP_LABELS = {
        dayBefore: 'Before the day: lotteries to enter',
        morningOf: 'Morning of: rush',
        beforeCurtain: 'Before curtain: standing room and last-minute'
    };
    var GROUP_ORDER = ['dayBefore', 'morningOf', 'beforeCurtain'];
    var CONFIDENCE_LABELS = { official: 'Official source', secondary: 'Secondary source', conflicting: 'Sources disagree' };

    // ---------- calendar dates (plain YYYY-MM-DD strings, no time zones) ----------

    function isValidDate(s) {
        if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
        var p = s.split('-').map(Number);
        var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
        return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
    }

    function isValidTime(s) {
        return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
    }

    function addDays(dateStr, n) {
        var p = dateStr.split('-').map(Number);
        var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
        return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    }

    function daysBetween(fromDate, toDate) {
        var a = fromDate.split('-').map(Number);
        var b = toDate.split('-').map(Number);
        return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
    }

    function weekdayOf(dateStr) {
        var p = dateStr.split('-').map(Number);
        return WEEKDAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    // ---------- New York wall-clock time <-> real instants ----------

    var nyPartsFormat = new Intl.DateTimeFormat('en-US', {
        timeZone: NY_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short'
    });

    function nyParts(ms) {
        var o = {};
        nyPartsFormat.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
        return {
            date: o.year + '-' + o.month + '-' + o.day,
            time: o.hour + ':' + o.minute,
            weekday: o.weekday.toLowerCase().slice(0, 3)
        };
    }

    function nyOffsetMinutes(ms) {
        var p = nyParts(ms);
        var d = p.date.split('-').map(Number);
        var t = p.time.split(':').map(Number);
        var asUtc = Date.UTC(d[0], d[1] - 1, d[2], t[0], t[1]);
        return Math.round((asUtc - Math.floor(ms / 60000) * 60000) / 60000);
    }

    // The instant at which clocks in New York read `time` on `dateStr`. For a
    // repeated hour (clocks go back) this is the first occurrence; for a skipped
    // hour (clocks go forward) it is the same moment as an hour later.
    function nyWallToInstant(dateStr, time) {
        var d = dateStr.split('-').map(Number);
        var t = time.split(':').map(Number);
        var guess = Date.UTC(d[0], d[1] - 1, d[2], t[0], t[1]);
        var off = nyOffsetMinutes(guess);
        var inst = guess - off * 60000;
        var off2 = nyOffsetMinutes(inst);
        if (off2 !== off) {
            var alt = guess - off2 * 60000;
            var altParts = nyParts(alt);
            if (altParts.date === dateStr && altParts.time === time) inst = alt;
        }
        return inst;
    }

    function nyToday(nowMs) { return nyParts(nowMs).date; }

    // ---------- schedule ----------

    function slotOf(time) { return time < '17:00' ? 'matinee' : 'evening'; }

    // Performances for a show on a date, in order of trust: a scheduleException
    // for that date, then the dated `performances` list (only inside its
    // `performancesCoverage` window, where a date with no entry is dark), then a
    // verified `weeklySchedule`. With none of these the schedule is unknown
    // (`known: false`) and the planner says so rather than guessing.
    function performancesOn(show, dateStr) {
        var exception = null;
        (show.scheduleExceptions || []).forEach(function (e) { if (e.date === dateStr) exception = e; });
        var times = null;
        var note = null;
        if (exception) {
            times = exception.times || [];
            note = exception.note || 'Schedule exception';
        } else {
            var cov = show.performancesCoverage;
            if (cov && dateStr >= cov.from && dateStr <= cov.to) {
                var entry = null;
                (show.performances || []).forEach(function (e) { if (e.date === dateStr) entry = e; });
                times = entry ? (entry.times || []) : [];
                note = entry && entry.note ? entry.note : null;
            } else if (show.weeklySchedule) {
                times = show.weeklySchedule[weekdayOf(dateStr)] || [];
            }
        }
        return {
            known: times !== null,
            performances: (times || []).slice().sort().map(function (t) { return { time: t, slot: slotOf(t) }; }),
            exceptionNote: note
        };
    }

    // 'not-started' / 'closed' / null (running) for a given date.
    function runStatusOn(show, dateStr) {
        if (show.opens && dateStr < show.opens) return 'not-started';
        if (show.closes && dateStr > show.closes) return 'closed';
        return null;
    }

    function isStale(lastVerified, nowMs) {
        if (!isValidDate(lastVerified)) return true;
        return daysBetween(lastVerified, nyToday(nowMs)) > STALE_DAYS;
    }

    // ---------- policy windows ----------

    // Resolves one time spec to an instant (ms) for a given performance, or
    // null when the data does not say. Supports a day offset plus a clock time,
    // minutes before curtain, and per-weekday overrides keyed by the
    // performance's weekday.
    function resolveTimeSpec(spec, perfDate, perfTime) {
        if (!spec) return null;
        var effective = spec;
        if (spec.byWeekday && spec.byWeekday[weekdayOf(perfDate)]) effective = spec.byWeekday[weekdayOf(perfDate)];
        if (effective.unconfirmed) return null;
        if (typeof effective.weekdayBefore === 'string' && isValidTime(effective.time)) {
            // Weekly windows: the latest `weekdayBefore` strictly before the day
            // that starts the performance's week (Monday by default, or the
            // spec's `weekStart`), optionally some whole weeks earlier.
            var startDay = effective.weekStart || 'mon';
            var weekStart = addDays(perfDate, -((WEEKDAYS.indexOf(weekdayOf(perfDate)) - WEEKDAYS.indexOf(startDay) + 7) % 7));
            var day = addDays(weekStart, -1);
            while (weekdayOf(day) !== effective.weekdayBefore) day = addDays(day, -1);
            return nyWallToInstant(addDays(day, -7 * (effective.weeksEarlier || 0)), effective.time);
        }
        if (typeof effective.minutesBeforeCurtain === 'number') {
            return nyWallToInstant(perfDate, perfTime) - effective.minutesBeforeCurtain * 60000;
        }
        if (typeof effective.dayOffset === 'number' && isValidTime(effective.time)) {
            return nyWallToInstant(addDays(perfDate, effective.dayOffset), effective.time);
        }
        return null;
    }

    function policyWindow(policy, perfDate, perfTime) {
        return {
            opens: resolveTimeSpec(policy.opens, perfDate, perfTime),
            closes: resolveTimeSpec(policy.closes, perfDate, perfTime),
            drawings: (policy.drawings || []).map(function (d) { return resolveTimeSpec(d, perfDate, perfTime); })
        };
    }

    function windowStatus(nowMs, opensMs, closesMs) {
        if (opensMs == null && closesMs == null) return 'unknown';
        if (closesMs != null && nowMs > closesMs) return 'closed';
        if (opensMs != null && nowMs < opensMs) return 'upcoming';
        if (opensMs != null) return 'open';
        return 'unknown';
    }

    function policyAppliesTo(policy, slot) {
        var a = policy.appliesTo || 'all';
        return a === 'all' || a === slot;
    }

    // Which step of the game plan a policy belongs in: anything you must do
    // before the performance day goes in "day before"; standing room and
    // anything opening shortly before curtain goes in "before curtain".
    function actionGroup(policy, win, perfDate, perfTime) {
        if (win.opens == null) return DEFAULT_GROUP[policy.type] || 'morningOf';
        var openDate = nyParts(win.opens).date;
        if (openDate < perfDate) return 'dayBefore';
        var curtain = nyWallToInstant(perfDate, perfTime);
        if (policy.type === 'standing-room' || curtain - win.opens <= 180 * 60000) return 'beforeCurtain';
        return 'morningOf';
    }

    // ---------- filters ----------

    function passesFilters(show, policy, filters) {
        filters = filters || {};
        if (filters.category && filters.category !== 'all' && show.category !== filters.category) return false;
        if (filters.methods && filters.methods.length && filters.methods.indexOf(policy.type) === -1) return false;
        // An unknown price cannot be shown to exceed the limit, so it stays.
        if (typeof filters.maxPrice === 'number' && typeof policy.price === 'number' && policy.price > filters.maxPrice) return false;
        return true;
    }

    // ---------- the game plan ----------

    function itemId(showId, policyIndex, dateStr, perfTime) {
        return showId + '|' + policyIndex + '|' + dateStr + '|' + perfTime;
    }

    // Builds everything the page needs for one chosen date.
    // options: { date, slot: 'either'|'matinee'|'evening', filters, starred: {id:true}, now }
    function buildPlan(data, options) {
        var now = options.now;
        var dateStr = options.date;
        var slot = options.slot || 'either';
        var filters = options.filters || {};
        var starred = options.starred || {};
        var plan = {
            date: dateStr,
            today: nyToday(now),
            notices: [],
            groups: { dayBefore: [], morningOf: [], beforeCurtain: [] },
            noPolicy: [],
            shows: [],
            unconfirmed: [],
            hiddenClosed: 0
        };

        if (dateStr < plan.today) plan.notices.push({ kind: 'past', text: 'That date has already passed in New York.' });

        (data.shows || []).forEach(function (show) {
            if (filters.category && filters.category !== 'all' && show.category !== filters.category) return;
            if (filters.starredOnly && !starred[show.id]) return;
            if (filters.excludedShows && filters.excludedShows[show.id]) return;
            if (runStatusOn(show, dateStr)) return;

            var sched = performancesOn(show, dateStr);
            if (!sched.known) {
                plan.unconfirmed.push({ show: show });
                return;
            }
            var perfs = sched.performances.filter(function (p) { return slot === 'either' || p.slot === slot; });
            if (!perfs.length) return;

            var scheduleStale = isStale(show.scheduleLastVerified, now);
            plan.shows.push({ show: show, performances: perfs, exceptionNote: sched.exceptionNote, scheduleStale: scheduleStale });

            var policies = show.policies || [];
            if (!policies.length) {
                plan.noPolicy.push({ show: show, performances: perfs });
                return;
            }

            var anyShown = false;
            perfs.forEach(function (perf) {
                var curtain = nyWallToInstant(dateStr, perf.time);
                policies.forEach(function (policy, idx) {
                    if (!policyAppliesTo(policy, perf.slot)) return;
                    if (!passesFilters(show, policy, filters)) return;
                    var win = policyWindow(policy, dateStr, perf.time);
                    var isClosed = now > curtain || windowStatus(now, win.opens, win.closes) === 'closed';
                    if (filters.hideClosed && isClosed) { plan.hiddenClosed += 1; return; }
                    var item = {
                        id: itemId(show.id, idx, dateStr, perf.time),
                        date: dateStr,
                        policyIndex: idx,
                        show: show,
                        policy: policy,
                        performance: perf,
                        curtain: curtain,
                        window: win,
                        status: now > curtain ? 'closed' : windowStatus(now, win.opens, win.closes),
                        performanceStarted: now > curtain,
                        group: actionGroup(policy, win, dateStr, perf.time),
                        stale: isStale(policy.lastVerified, now)
                    };
                    plan.groups[item.group].push(item);
                    anyShown = true;
                });
            });
            if (!anyShown && !hasActiveFilters(filters)) plan.noPolicy.push({ show: show, performances: perfs });
        });

        GROUP_ORDER.forEach(function (g) {
            plan.groups[g].sort(function (a, b) {
                var ao = a.window.opens == null ? Infinity : a.window.opens;
                var bo = b.window.opens == null ? Infinity : b.window.opens;
                if (ao !== bo) return ao - bo;
                var r = (METHOD_RANK[a.policy.type] || 0) - (METHOD_RANK[b.policy.type] || 0);
                if (r) return r;
                if (a.show.title !== b.show.title) return a.show.title < b.show.title ? -1 : 1;
                return a.performance.time < b.performance.time ? -1 : 1;
            });
        });
        return plan;
    }

    // Chosen dates: valid, no repeats, in order, and no more than max of them.
    function normalizeDates(list, max) {
        var seen = {};
        var out = [];
        (list || []).forEach(function (d) {
            if (isValidDate(d) && !seen[d]) { seen[d] = true; out.push(d); }
        });
        out.sort();
        return max ? out.slice(0, max) : out;
    }

    var DIGITAL_TYPES = { 'digital-lottery': true, 'digital-rush': true };

    // The to-do list across all chosen dates: everything still open now (soonest
    // deadline first), then what opens later, day by day, then what has no
    // confirmed time. Closed options are left out. Items that share a window
    // (for example a matinee and an evening lottery that both close at 3 PM
    // the day before) become one entry listing every performance it covers.
    function buildSummary(plans) {
        var merged = {};
        var order = [];
        plans.forEach(function (plan) {
            GROUP_ORDER.forEach(function (g) {
                plan.groups[g].forEach(function (item) {
                    if (item.status === 'closed') return;
                    var key = [item.show.id, item.policyIndex, item.window.opens, item.window.closes].join('|');
                    if (!merged[key]) {
                        merged[key] = { show: item.show, policy: item.policy, window: item.window, status: item.status, performances: [], ids: [] };
                        order.push(key);
                    }
                    merged[key].performances.push({ date: item.date, time: item.performance.time, slot: item.performance.slot });
                    merged[key].ids.push(item.id);
                });
            });
        });
        var entries = order.map(function (k) { return merged[k]; });
        var openNow = entries.filter(function (e) { return e.status === 'open'; });
        var unconfirmed = entries.filter(function (e) { return e.status !== 'open' && e.window.opens == null; });
        var later = entries.filter(function (e) { return e.status !== 'open' && e.window.opens != null; });
        function byTitle(a, b) { return a.show.title < b.show.title ? -1 : a.show.title > b.show.title ? 1 : 0; }
        openNow.sort(function (a, b) {
            var ac = a.window.closes == null ? Infinity : a.window.closes;
            var bc = b.window.closes == null ? Infinity : b.window.closes;
            return ac - bc || byTitle(a, b);
        });
        later.sort(function (a, b) { return a.window.opens - b.window.opens || byTitle(a, b); });
        var days = [];
        later.forEach(function (e) {
            var d = nyParts(e.window.opens).date;
            if (!days.length || days[days.length - 1].date !== d) days.push({ date: d, entries: [] });
            days[days.length - 1].entries.push(e);
        });
        unconfirmed.sort(byTitle);
        return { openNow: openNow, days: days, unconfirmed: unconfirmed, total: entries.length };
    }

    function hasActiveFilters(f) {
        return !!(f && ((f.methods && f.methods.length) || typeof f.maxPrice === 'number' || f.hideClosed));
    }

    // The earliest and latest dates any show's schedule is confirmed for, or
    // null if no show has a dated schedule. Dates inside it can still be
    // unconfirmed for individual shows.
    function coverageWindow(data) {
        var from = null;
        var to = null;
        (data.shows || []).forEach(function (s) {
            if (!s.performancesCoverage) return;
            if (from === null || s.performancesCoverage.from < from) from = s.performancesCoverage.from;
            if (to === null || s.performancesCoverage.to > to) to = s.performancesCoverage.to;
        });
        return from && to ? { from: from, to: to } : null;
    }

    function hasSampleData(data) {
        return !!(data && ((data.shows || []).some(function (s) { return s.fake; })));
    }

    // ---------- formatting ----------

    var instantFormat = new Intl.DateTimeFormat('en-US', {
        timeZone: NY_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });

    function formatInstant(ms) {
        return ms == null ? 'Not confirmed' : instantFormat.format(new Date(ms)).replace(',', '') + ' ET';
    }

    function formatClock(time) {
        var p = time.split(':').map(Number);
        var h = p[0] % 12 === 0 ? 12 : p[0] % 12;
        return h + ':' + pad2(p[1]) + ' ' + (p[0] < 12 ? 'AM' : 'PM');
    }

    function formatDateLong(dateStr) {
        var p = dateStr.split('-').map(Number);
        return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
            .format(new Date(Date.UTC(p[0], p[1] - 1, p[2])));
    }

    function formatDateShort(dateStr) {
        var p = dateStr.split('-').map(Number);
        return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
            .format(new Date(Date.UTC(p[0], p[1] - 1, p[2])));
    }

    function describeStatus(item) {
        var w = item.window;
        if (item.performanceStarted) return 'Closed: this performance has already started';
        switch (item.status) {
            case 'open': return w.closes != null ? 'Open now, closes ' + formatInstant(w.closes) : 'Open now (closing time not confirmed)';
            case 'upcoming': return 'Opens ' + formatInstant(w.opens);
            case 'closed': return 'Closed ' + formatInstant(w.closes);
            default: return 'Timing not confirmed';
        }
    }

    // ---------- saved state (stars and ticked steps) ----------

    function loadState() {
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            var s = raw ? JSON.parse(raw) : null;
            if (s && typeof s === 'object') return { starred: s.starred || {}, done: s.done || {}, hidden: s.hidden || {} };
        } catch (e) { /* storage blocked or corrupt: start empty */ }
        return { starred: {}, done: {}, hidden: {} };
    }

    function saveState(state) {
        try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    }

    // ---------- page ----------

    function el(tag, props, children) {
        var node = document.createElement(tag);
        Object.keys(props || {}).forEach(function (k) {
            if (k === 'class') node.className = props[k];
            else if (k === 'text') node.textContent = props[k];
            else node.setAttribute(k, props[k]);
        });
        (children || []).forEach(function (c) { if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
        return node;
    }

    function link(href, text) {
        return el('a', { href: href, target: '_blank', rel: 'noopener', text: text });
    }

    function hostLabel(url) {
        try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return 'Source'; }
    }

    // A short list of the show's known offers, for shows whose schedule is not
    // confirmed for the chosen date (so no times can be worked out).
    function offersSummary(show) {
        var policies = show.policies || [];
        if (!policies.length) return null;
        return el('ul', { class: 'bw-offers' }, policies.map(function (p) {
            var price = typeof p.price === 'number' ? ' \u00B7 $' + p.price : '';
            var flag = p.confidence === 'conflicting' ? ' \u00B7 sources disagree' : (p.confidence === 'secondary' ? ' \u00B7 secondary source' : '');
            return el('li', { text: (METHOD_LABELS[p.type] || p.type) + price + flag });
        }));
    }

    function detailRow(label, value) {
        var v = (typeof value === 'string' || value == null) ? el('span', { text: value == null ? 'Not confirmed' : value }) : value;
        return [el('dt', { text: label }), el('dd', {}, [v])];
    }

    function renderItem(item, ui) {
        var p = item.policy;
        var show = item.show;
        var perfLabel = formatClock(item.performance.time) + ' ' + (item.performance.slot === 'matinee' ? 'matinee' : 'evening');
        var starBtn = el('button', {
            type: 'button', class: 'bw-star', 'aria-pressed': ui.state.starred[show.id] ? 'true' : 'false',
            'aria-label': 'Star ' + show.title, text: ui.state.starred[show.id] ? '\u2605' : '\u2606'
        });
        starBtn.addEventListener('click', function () { ui.toggleStar(show.id); });

        var doneBox = el('input', { type: 'checkbox', id: 'done-' + item.id.replace(/[^a-zA-Z0-9]/g, '-') });
        doneBox.checked = !!ui.state.done[item.id];
        doneBox.addEventListener('change', function () { ui.toggleDone(item.id, doneBox.checked); });

        var statusClass = 'bw-status bw-status-' + item.status;
        var rows = [];
        rows = rows.concat(detailRow('Price', typeof p.price === 'number'
            ? '$' + p.price + (p.priceNote ? ' (' + p.priceNote + ')' : '')
            : (p.priceNote ? 'Not confirmed (' + p.priceNote + ')' : null)));
        rows = rows.concat(detailRow('Where', p.url ? link(p.url, p.platform || 'Link') : (p.platform || null)));
        rows = rows.concat(detailRow('Opens', formatInstant(item.window.opens)));
        rows = rows.concat(detailRow('Closes', formatInstant(item.window.closes)));
        if (/lottery/.test(p.type)) {
            var told = p.winnersNote
                ? p.winnersNote
                : (item.window.drawings.length ? item.window.drawings.map(formatInstant).join(', ') : null);
            rows = rows.concat(detailRow('Winners told', told));
            rows = rows.concat(detailRow('Time to pay', typeof p.claimMinutes === 'number' ? p.claimMinutes + ' minutes' : null));
        }
        rows = rows.concat(detailRow('Ticket limit', typeof p.ticketLimit === 'number' ? String(p.ticketLimit) : null));
        rows = rows.concat(detailRow('Eligibility', p.eligibility || 'None stated'));
        if (p.onlyIfSoldOut) rows = rows.concat(detailRow('Availability', 'Only when the performance is sold out'));

        var footer = el('div', { class: 'bw-card-foot' }, [
            el('span', { class: 'bw-badge bw-conf-' + p.confidence, text: CONFIDENCE_LABELS[p.confidence] || 'Source not rated' }),
            p.sourceUrl ? link(p.sourceUrl, 'Source') : null,
            (p.alsoConfirmedBy || []).length ? el('span', { class: 'bw-also' }, ['Also: '].concat((p.alsoConfirmedBy || []).map(function (u) { return link(u, hostLabel(u)); }).reduce(function (acc, a, i) { if (i) acc.push(', '); acc.push(a); return acc; }, []))) : null,
            el('span', { class: 'bw-checked', text: 'Checked ' + (p.lastVerified || 'never') }),
            item.stale ? el('span', { class: 'bw-badge bw-stale', text: 'Not checked in 30+ days' }) : null
        ]);

        var children = [
            el('div', { class: 'bw-card-head' }, [
                starBtn,
                el('div', { class: 'bw-card-title' }, [
                    el('h3', {}, [link(show.officialUrl, show.title)]),
                    el('p', { class: 'bw-sub', text: (METHOD_LABELS[p.type] || p.type) + ' \u00B7 ' + perfLabel })
                ])
            ]),
            el('p', { class: statusClass, text: describeStatus(item) }),
            el('dl', { class: 'bw-details' }, rows)
        ];
        if (p.notes) children.push(el('p', { class: 'bw-notes', text: p.notes }));
        if (p.confidence === 'conflicting') {
            var srcs = (p.conflictingSourceUrls || []).map(function (u, i) { return link(u, hostLabel(u)); });
            children.push(el('p', { class: 'bw-conflict' }, ['Sources disagree about this policy; check these before relying on it: '].concat(srcs.reduce(function (acc, a, i) { if (i) acc.push(', '); acc.push(a); return acc; }, []))));
        }
        children.push(el('label', { class: 'bw-done', for: doneBox.id }, [doneBox, ' Done']));
        children.push(footer);
        return el('article', { class: 'bw-card' + (ui.state.done[item.id] ? ' is-done' : '') }, children);
    }

    function renderPlan(plan, ui, container) {
        var out = container || ui.results;
        if (!container) out.textContent = '';
        plan.notices.forEach(function (n) { out.appendChild(el('p', { class: 'bw-notice', text: n.text })); });

        var any = false;
        GROUP_ORDER.forEach(function (g) {
            var items = plan.groups[g];
            if (!items.length) return;
            any = true;
            var section = el('section', { class: 'bw-group' }, [el('h2', { text: GROUP_LABELS[g] })]);
            items.forEach(function (it) { section.appendChild(renderItem(it, ui)); });
            out.appendChild(section);
        });

        plan.shows.forEach(function (s) {
            var warn = [];
            if (s.exceptionNote) warn.push(s.exceptionNote + '.');
            if (s.scheduleStale) warn.push('This schedule has not been checked recently. Confirm the performance before you plan around it.');
            if (warn.length) {
                out.appendChild(el('p', { class: 'bw-notice' }, [el('strong', { text: s.show.title + ': ' }), warn.join(' '), ' ', s.show.scheduleSourceUrl ? link(s.show.scheduleSourceUrl, 'Schedule source') : null]));
            }
        });

        if (plan.unconfirmed.length) {
            any = true;
            var uc = el('section', { class: 'bw-group' }, [
                el('h2', { text: 'Schedule not confirmed for this date' }),
                el('p', { class: 'bw-notice', text: 'I only confirm performance times a week at a time. These shows may be playing on ' + formatDateLong(plan.date) + ', but I can\u2019t tell you when. Check the show\u2019s own calendar.' })
            ]);
            plan.unconfirmed.forEach(function (u) {
                uc.appendChild(el('article', { class: 'bw-card' }, [
                    el('h3', {}, [link(u.show.officialUrl, u.show.title)]),
                    el('p', { class: 'bw-sub', text: u.show.theatre }),
                    offersSummary(u.show),
                    u.show.scheduleSourceUrl ? el('p', {}, [link(u.show.scheduleSourceUrl, 'Check the show\u2019s calendar')]) : null
                ]));
            });
            out.appendChild(uc);
        }

        if (plan.noPolicy.length) {
            any = true;
            var np = el('section', { class: 'bw-group' }, [el('h2', { text: 'No discount policy found' })]);
            plan.noPolicy.forEach(function (n) {
                np.appendChild(el('article', { class: 'bw-card' }, [
                    el('h3', {}, [link(n.show.officialUrl, n.show.title)]),
                    el('p', { class: 'bw-sub', text: n.performances.map(function (p) { return formatClock(p.time); }).join(', ') }),
                    el('p', { text: 'No discount policy found.' })
                ]));
            });
            out.appendChild(np);
        }

        if (!any) {
            out.appendChild(el('p', { class: 'bw-empty', text: plan.hiddenClosed ? 'Every option for this date has closed. Untick "Hide closed options" to see them.' : plan.shows.length ? 'No options match these filters.' : 'No shows are performing on ' + formatDateLong(plan.date) + ' for that time of day.' }));
        }
    }

    // "Tue 9:00 AM", or with the date when it falls on another day than ref.
    function whenText(ms, refDate) {
        var p = nyParts(ms);
        var clock = formatClock(p.time);
        return p.date === refDate ? clock : formatDateShort(p.date) + ' ' + clock;
    }

    function summaryAction(e, refDate) {
        var p = e.policy;
        var w = e.window;
        var opens = w.opens == null ? null : whenText(w.opens, refDate);
        var closes = w.closes == null ? null : whenText(w.closes, refDate);
        var label = METHOD_LABELS[p.type] || p.type;
        if (DIGITAL_TYPES[p.type] && /lottery/.test(p.type)) {
            if (opens && closes) return 'Enter the ' + label.toLowerCase() + ' between ' + opens + ' and ' + closes + '.';
            if (opens) return 'Enter the ' + label.toLowerCase() + ' from ' + opens + ' (closing time not confirmed).';
            return 'Enter the ' + label.toLowerCase() + ' (times not confirmed).';
        }
        if (DIGITAL_TYPES[p.type]) return (opens ? 'Opens ' + opens + '.' : 'Opening time not confirmed.');
        var where = (p.platform || (e.show.theatre + ' box office')) + (e.show.address ? ', ' + e.show.address : '');
        var when = opens ? 'from ' + opens : '(time not confirmed)';
        return 'Go to ' + where + ' ' + when + (p.onlyIfSoldOut ? ', only if the show is sold out.' : '.');
    }

    function summaryEntry(e, refDate, ui) {
        var p = e.policy;
        var forText = e.performances.map(function (pf) {
            return formatDateShort(pf.date) + ' ' + formatClock(pf.time) + ' ' + (pf.slot === 'matinee' ? 'matinee' : 'evening');
        }).join('; ');
        var price = typeof p.price === 'number' ? ' \u00B7 $' + p.price : '';
        var allDone = e.ids.every(function (id) { return ui.state.done[id]; });
        var box = el('input', { type: 'checkbox', id: 'sum-' + e.ids[0].replace(/[^a-zA-Z0-9]/g, '-') });
        box.checked = allDone;
        box.addEventListener('change', function () { e.ids.forEach(function (id) { ui.toggleDone(id, box.checked, true); }); ui.refresh(); });
        var kids = [
            el('p', { class: 'bw-sum-title' }, [link(e.show.officialUrl, e.show.title), ' \u00B7 ' + (METHOD_LABELS[p.type] || p.type) + price]),
            el('p', { class: 'bw-sum-do', text: summaryAction(e, refDate) }),
            el('p', { class: 'bw-sub', text: 'For ' + forText })
        ];
        if (DIGITAL_TYPES[p.type] && p.url) kids.push(el('p', {}, [link(p.url, 'Open ' + (p.platform || hostLabel(p.url)))]));
        if (p.confidence === 'conflicting') kids.push(el('p', { class: 'bw-conflict', text: 'Sources disagree on this offer; check it before relying on it.' }));
        kids.push(el('label', { class: 'bw-done', for: box.id }, [box, ' Done']));
        return el('li', { class: 'bw-sum-item' + (allDone ? ' is-done' : '') }, kids);
    }

    function renderSummary(plans, ui, container) {
        container.textContent = '';
        if (!plans.length) return;
        var sum = buildSummary(plans);
        container.appendChild(el('h2', { text: 'Your schedule' }));
        if (!sum.total) {
            container.appendChild(el('p', { class: 'bw-sum-empty', text: 'Nothing left to enter or line up for on these dates.' }));
            return;
        }
        container.appendChild(el('p', { class: 'bw-hint', text: 'Everything above that you can still act on, in the order to do it. Tick Done as you go. Use Choose shows to narrow it down.' }));
        function section(title, entries, refDate) {
            if (!entries.length) return;
            var ul = el('ul', { class: 'bw-sum-list' });
            entries.forEach(function (e) { ul.appendChild(summaryEntry(e, refDate, ui)); });
            container.appendChild(el('section', { class: 'bw-sum-day' }, [el('h3', { text: title }), ul]));
        }
        section('Open right now', sum.openNow, plans[0].today);
        sum.days.forEach(function (d) { section(formatDateLong(d.date), d.entries, d.date); });
        section('Times not confirmed', sum.unconfirmed, plans[0].today);
    }

    function init() {
        var root = document.getElementById('bw-app');
        if (!root) return;
        var results = document.getElementById('bw-results');
        var summaryBox = document.getElementById('bw-summary');
        var banner = document.getElementById('bw-banner');
        var dateInput = document.getElementById('bw-date');
        var state = loadState();
        var data = null;

        function methodsSelected() {
            return Array.prototype.slice.call(document.querySelectorAll('.bw-method:checked')).map(function (c) { return c.value; });
        }

        var MAX_DATES = 14;
        var dates = [nyToday(Date.now())];
        var datesAreDefault = true; // the starting date is replaced by the first date the user picks
        var chipBox = document.getElementById('bw-dates');
        var showList = document.getElementById('bw-show-list');

        function drawChips() {
            chipBox.textContent = '';
            dates.forEach(function (d) {
                var chip = el('span', { class: 'bw-chip' }, [el('span', { text: formatDateShort(d) })]);
                if (dates.length > 1) {
                    var rm = el('button', { type: 'button', class: 'bw-chip-x', 'aria-label': 'Remove ' + formatDateLong(d), text: '\u00d7' });
                    rm.addEventListener('click', function () {
                        dates = dates.filter(function (x) { return x !== d; });
                        datesAreDefault = false;
                        drawChips();
                        render();
                    });
                    chip.appendChild(rm);
                }
                chipBox.appendChild(chip);
            });
        }

        function hiddenCount() {
            return (data.shows || []).filter(function (sh) { return state.hidden[sh.id]; }).length;
        }

        function updateShowSummary() {
            var total = (data.shows || []).length;
            document.getElementById('bw-shows-summary').textContent = 'Choose shows (' + (total - hiddenCount()) + ' of ' + total + ' selected)';
        }

        function buildShowPicker() {
            showList.textContent = '';
            (data.shows || []).slice().sort(function (a, b) { return a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1; }).forEach(function (sh) {
                var cb = el('input', { type: 'checkbox', 'data-show': sh.id });
                cb.checked = !state.hidden[sh.id];
                cb.addEventListener('change', function () {
                    if (cb.checked) delete state.hidden[sh.id]; else state.hidden[sh.id] = true;
                    saveState(state);
                    render();
                });
                var label = el('label', { class: 'bw-show-opt', 'data-title': sh.title.toLowerCase() }, [cb, ' ' + sh.title]);
                if (sh.category === 'off-broadway') label.appendChild(el('span', { class: 'bw-tag', text: 'Off-Broadway' }));
                showList.appendChild(label);
            });
        }

        // Ticks exactly the starred shows. With no stars yet, nothing changes and a note explains why.
        function selectStarredShows() {
            var note = document.getElementById('bw-starred-note');
            var starredIds = (data.shows || []).filter(function (sh) { return state.starred[sh.id]; }).map(function (sh) { return sh.id; });
            if (!starredIds.length) {
                note.textContent = 'You have not starred any shows yet. Tap the star on a result to bookmark a show.';
                return;
            }
            note.textContent = '';
            state.hidden = {};
            (data.shows || []).forEach(function (sh) { if (!state.starred[sh.id]) state.hidden[sh.id] = true; });
            Array.prototype.forEach.call(showList.querySelectorAll('input'), function (cb) {
                cb.checked = !state.hidden[cb.getAttribute('data-show')];
            });
            saveState(state);
            render();
        }

        function setVisibleShows(on) {
            Array.prototype.forEach.call(showList.querySelectorAll('label'), function (label) {
                if (label.hidden) return;
                var cb = label.querySelector('input');
                cb.checked = on;
                if (on) delete state.hidden[cb.getAttribute('data-show')]; else state.hidden[cb.getAttribute('data-show')] = true;
            });
            saveState(state);
            render();
        }

        function render() {
            if (!data) return;
            updateShowSummary();
            results.textContent = '';
            if (hiddenCount() === (data.shows || []).length) {
                results.appendChild(el('p', { class: 'bw-empty', text: 'No shows are selected. Open "Choose shows" and tick at least one.' }));
                summaryBox.textContent = '';
                return;
            }
            var maxRaw = document.getElementById('bw-max-price').value;
            var slot = (document.querySelector('input[name="bw-slot"]:checked') || {}).value || 'either';
            var filters = {
                category: document.getElementById('bw-category').value,
                methods: methodsSelected(),
                maxPrice: maxRaw === '' ? undefined : Number(maxRaw),
                starredOnly: document.getElementById('bw-starred-only').checked,
                hideClosed: document.getElementById('bw-hide-closed').checked,
                excludedShows: state.hidden
            };
            var now = Date.now();
            var plans = [];
            dates.forEach(function (d) {
                var plan = buildPlan(data, { date: d, slot: slot, filters: filters, starred: state.starred, now: now });
                var box = results;
                if (dates.length > 1) {
                    box = el('section', { class: 'bw-day' }, [el('h2', { class: 'bw-day-title', text: formatDateLong(d) })]);
                    results.appendChild(box);
                }
                renderPlan(plan, ui, box);
                plans.push(plan);
            });
            renderSummary(plans, ui, summaryBox);
        }

        var ui = {
            results: results,
            state: state,
            toggleStar: function (id) {
                if (state.starred[id]) delete state.starred[id]; else state.starred[id] = true;
                saveState(state);
                render();
            },
            toggleDone: function (id, on, quiet) {
                if (on) state.done[id] = true; else delete state.done[id];
                saveState(state);
                if (!quiet) render();
            },
            refresh: function () { render(); }
        };

        dateInput.value = dates[0];
        drawChips();
        // Each date picked is added as a chip; the starting date (today) is replaced by the first pick.
        function pickDate(d) {
            if (!isValidDate(d)) return;
            if (datesAreDefault) { dates = [d]; datesAreDefault = false; } else { dates = normalizeDates(dates.concat(d), MAX_DATES); }
            drawChips();
            render();
        }
        dateInput.addEventListener('change', function () { pickDate(dateInput.value); });
        Array.prototype.forEach.call(document.querySelectorAll('#bw-controls input, #bw-controls select'), function (c) {
            if (c === dateInput || c.type === 'search' || c.getAttribute('data-show')) return;
            c.addEventListener('change', render);
            c.addEventListener('input', render);
        });
        document.getElementById('bw-today').addEventListener('click', function () {
            dateInput.value = nyToday(Date.now());
            pickDate(dateInput.value);
        });
        document.getElementById('bw-shows-starred').addEventListener('click', selectStarredShows);
        document.getElementById('bw-shows-all').addEventListener('click', function () { setVisibleShows(true); });
        document.getElementById('bw-shows-none').addEventListener('click', function () { setVisibleShows(false); });
        document.getElementById('bw-show-search').addEventListener('input', function (e) {
            var q = e.target.value.trim().toLowerCase();
            Array.prototype.forEach.call(showList.querySelectorAll('label'), function (label) {
                label.hidden = q !== '' && label.getAttribute('data-title').indexOf(q) === -1;
            });
        });

        fetch('../data/broadway-shows.json')
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function (json) {
                data = json;
                buildShowPicker();
                if (hasSampleData(json)) {
                    banner.hidden = false;
                    banner.textContent = 'Sample data: these shows and policies are made up to test the planner. Do not rely on them.';
                } else if (json.lastFullReview) {
                    banner.hidden = false;
                    var cov = coverageWindow(json);
                    banner.textContent = 'Policies last fully reviewed ' + json.lastFullReview + '. ' +
                        (cov ? 'Performance times are confirmed for some shows between ' + cov.from + ' and ' + cov.to + '; other dates show "Schedule not confirmed". ' : '') +
                        'Always confirm with the show before you go.';
                }
                render();
            })
            .catch(function () {
                results.textContent = 'The show data could not be loaded. Try reloading the page.';
            });
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
        else init();
    }

    // No-op in the browser (module is undefined there); lets Node's test
    // runner require() the pure helpers without a DOM.
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            NY_ZONE: NY_ZONE, STALE_DAYS: STALE_DAYS, METHOD_LABELS: METHOD_LABELS,
            isValidDate: isValidDate, isValidTime: isValidTime, addDays: addDays, daysBetween: daysBetween,
            weekdayOf: weekdayOf, nyParts: nyParts, nyWallToInstant: nyWallToInstant, nyToday: nyToday,
            slotOf: slotOf, performancesOn: performancesOn, runStatusOn: runStatusOn, isStale: isStale,
            resolveTimeSpec: resolveTimeSpec, policyWindow: policyWindow, windowStatus: windowStatus,
            policyAppliesTo: policyAppliesTo, actionGroup: actionGroup, passesFilters: passesFilters, normalizeDates: normalizeDates,
            buildPlan: buildPlan, buildSummary: buildSummary, hasSampleData: hasSampleData, coverageWindow: coverageWindow, formatInstant: formatInstant,
            formatClock: formatClock, describeStatus: describeStatus
        };
    }
})();
