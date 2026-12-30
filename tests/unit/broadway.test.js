const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const bw = require(path.join(ROOT, 'broadway.js'));
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'broadway-sample.json'), 'utf8'));

const iso = ms => new Date(ms).toISOString();
const at = (date, time) => bw.nyWallToInstant(date, time);
const clone = x => JSON.parse(JSON.stringify(x));
const showById = id => data.shows.find(s => s.id === id);

// ---------- calendar dates ----------

test('addDays crosses month ends, New Year and leap days', () => {
    assert.equal(bw.addDays('2026-01-31', 1), '2026-02-01');
    assert.equal(bw.addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(bw.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(bw.addDays('2027-01-01', -1), '2026-12-31');
    assert.equal(bw.addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(bw.addDays('2028-02-29', 1), '2028-03-01');
});

test('daysBetween and weekdayOf use calendar dates', () => {
    assert.equal(bw.daysBetween('2026-12-29', '2027-01-02'), 4);
    assert.equal(bw.daysBetween('2026-03-07', '2026-03-09'), 2); // across the spring clock change
    assert.equal(bw.weekdayOf('2026-12-30'), 'wed');
    assert.equal(bw.weekdayOf('2026-03-08'), 'sun');
});

test('isValidDate and isValidTime reject impossible values', () => {
    assert.equal(bw.isValidDate('2026-02-29'), false);
    assert.equal(bw.isValidDate('2028-02-29'), true);
    assert.equal(bw.isValidDate('2026-13-01'), false);
    assert.equal(bw.isValidDate('2026-1-1'), false);
    assert.equal(bw.isValidTime('24:00'), false);
    assert.equal(bw.isValidTime('19:30'), true);
    assert.equal(bw.isValidTime('7:30'), false);
});

// ---------- New York time ----------

test('wall-clock times in New York map to the right instants in winter and summer', () => {
    assert.equal(iso(at('2026-12-30', '15:00')), '2026-12-30T20:00:00.000Z'); // EST
    assert.equal(iso(at('2026-07-01', '15:00')), '2026-07-01T19:00:00.000Z'); // EDT
});

test('"day before" windows stay correct across clock changes', () => {
    // Clocks go forward on 2026-03-08: Saturday 3 PM to Sunday 3 PM is only 23 hours.
    assert.equal((at('2026-03-08', '15:00') - at('2026-03-07', '15:00')) / 3600000, 23);
    // Clocks go back on 2026-11-01: Saturday 3 PM to Sunday 3 PM is 25 hours.
    assert.equal((at('2026-11-01', '15:00') - at('2026-10-31', '15:00')) / 3600000, 25);
    const spec = { dayOffset: -1, time: '15:00' };
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-03-08', '14:00')), '2026-03-07T20:00:00.000Z');
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-11-01', '14:00')), '2026-10-31T19:00:00.000Z');
});

test('repeated and skipped clock times resolve predictably', () => {
    assert.equal(iso(at('2026-11-01', '01:30')), '2026-11-01T05:30:00.000Z'); // first 1:30
    assert.equal(iso(at('2026-03-08', '02:30')), '2026-03-08T07:30:00.000Z'); // 2:30 does not exist: 3:30 EDT
});

test('"day before" works across month end and New Year', () => {
    assert.equal(iso(bw.resolveTimeSpec({ dayOffset: -1, time: '15:00' }, '2026-03-01', '19:00')), '2026-02-28T20:00:00.000Z');
    assert.equal(iso(bw.resolveTimeSpec({ dayOffset: -1, time: '00:00' }, '2027-01-01', '20:00')), '2026-12-31T05:00:00.000Z');
});

test('nyParts reports the New York date even when it differs from UTC', () => {
    assert.deepEqual(bw.nyParts(Date.parse('2026-12-31T23:30:00Z')), { date: '2026-12-31', time: '18:30', weekday: 'thu' });
    assert.equal(bw.nyParts(Date.parse('2027-01-01T04:59:00Z')).date, '2026-12-31');
    assert.deepEqual(bw.nyParts(Date.parse('2027-01-01T05:00:00Z')), { date: '2027-01-01', time: '00:00', weekday: 'fri' });
});

test('results do not depend on the device time zone', () => {
    const script = `
        const bw = require(${JSON.stringify(path.join(ROOT, 'broadway.js'))});
        const data = require(${JSON.stringify(path.join(ROOT, 'tests', 'fixtures', 'broadway-sample.json'))});
        const now = bw.nyWallToInstant('2026-12-29', '10:00');
        const plan = bw.buildPlan(data, { date: '2026-12-30', slot: 'either', now });
        const out = {
            a: bw.nyWallToInstant('2026-03-08', '15:00'),
            b: bw.nyParts(Date.parse('2027-01-01T04:59:00Z')),
            today: bw.nyToday(now),
            items: ['dayBefore', 'morningOf', 'beforeCurtain'].map(g => plan.groups[g].map(i => [i.id, i.status, i.window.opens, i.window.closes]))
        };
        console.log(JSON.stringify(out));
    `;
    const run = tz => execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    const base = run('America/New_York');
    assert.equal(run('Pacific/Auckland'), base);
    assert.equal(run('Asia/Tokyo'), base);
    assert.equal(run('UTC'), base);
});

// ---------- schedule ----------

test('weekly schedule gives matinee and evening on two-show days', () => {
    const r = bw.performancesOn(showById('fake-lottery-show'), '2026-12-30');
    assert.deepEqual(r.performances, [{ time: '14:00', slot: 'matinee' }, { time: '19:30', slot: 'evening' }]);
    assert.equal(r.exceptionNote, null);
    assert.deepEqual(bw.performancesOn(showById('fake-lottery-show'), '2026-12-28').performances, []); // Monday: dark
});

test('schedule exceptions replace the weekly pattern', () => {
    const none = bw.performancesOn(showById('fake-lottery-show'), '2026-12-24');
    assert.deepEqual(none.performances, []);
    assert.match(none.exceptionNote, /No performance/);
    const holiday = bw.performancesOn(showById('fake-lottery-show'), '2026-12-25'); // Friday, normally 8 PM
    assert.deepEqual(holiday.performances, [{ time: '14:00', slot: 'matinee' }]);
});

test('shows that have not opened or have closed are hidden for the chosen date', () => {
    const now = at('2026-12-29', '10:00');
    assert.equal(bw.runStatusOn(showById('fake-box-office-show'), '2025-12-30'), 'not-started');
    assert.equal(bw.runStatusOn(showById('fake-box-office-show'), '2027-07-01'), 'closed');
    assert.equal(bw.runStatusOn(showById('fake-box-office-show'), '2026-12-30'), null);
    assert.equal(bw.buildPlan(data, { date: '2025-12-30', now }).shows.length, 0);
    const late = bw.buildPlan(data, { date: '2027-07-07', now }); // Wednesday after Show C closed
    assert.ok(!late.shows.some(s => s.show.id === 'fake-box-office-show'));
});

test('a date with no performances produces an empty plan', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-28', now: at('2026-12-27', '10:00') }); // Monday
    assert.equal(plan.shows.length, 0);
    assert.equal(plan.groups.dayBefore.length + plan.groups.morningOf.length + plan.groups.beforeCurtain.length, 0);
});

test('schedules and policies not verified in the last 30 days are flagged', () => {
    const now = at('2026-12-29', '10:00');
    assert.equal(bw.isStale('2026-11-29', now), false); // exactly 30 days
    assert.equal(bw.isStale('2026-11-28', now), true);
    assert.equal(bw.isStale(undefined, now), true);
    const old = clone(data);
    old.shows[0].scheduleLastVerified = '2026-10-01';
    old.shows[0].policies[0].lastVerified = '2026-10-01';
    const plan = bw.buildPlan(old, { date: '2026-12-30', slot: 'evening', now });
    assert.equal(plan.shows.find(s => s.show.id === 'fake-lottery-show').scheduleStale, true);
    const lottery = plan.groups.dayBefore.find(i => i.show.id === 'fake-lottery-show');
    assert.equal(lottery.stale, true);
    const fresh = plan.groups.dayBefore.find(i => i.show.id === 'fake-box-office-show');
    assert.equal(fresh.stale, false);
});

// ---------- policy windows ----------

test('minutes before curtain is relative to each performance', () => {
    const spec = { minutesBeforeCurtain: 120 };
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-03-08', '19:30')), '2026-03-08T21:30:00.000Z');
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-03-08', '14:00')), '2026-03-08T16:00:00.000Z');
});

test('per-weekday overrides apply to the performance weekday', () => {
    const spec = { dayOffset: 0, time: '10:00', byWeekday: { sun: { dayOffset: 0, time: '12:00' } } };
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-12-26', '20:00')), '2026-12-26T15:00:00.000Z'); // Saturday 10:00
    assert.equal(iso(bw.resolveTimeSpec(spec, '2026-12-27', '15:00')), '2026-12-27T17:00:00.000Z'); // Sunday 12:00
});

test('unknown specs resolve to null and never to a guess', () => {
    assert.equal(bw.resolveTimeSpec(null, '2026-12-30', '19:30'), null);
    assert.equal(bw.resolveTimeSpec({ dayOffset: -1 }, '2026-12-30', '19:30'), null);
    assert.equal(bw.resolveTimeSpec({ time: '15:00' }, '2026-12-30', '19:30'), null);
});

test('windowStatus labels open, upcoming, closed and unknown', () => {
    assert.equal(bw.windowStatus(50, 10, 100), 'open');
    assert.equal(bw.windowStatus(5, 10, 100), 'upcoming');
    assert.equal(bw.windowStatus(150, 10, 100), 'closed');
    assert.equal(bw.windowStatus(50, null, null), 'unknown');
    assert.equal(bw.windowStatus(50, null, 100), 'unknown'); // cannot tell whether it has opened
    assert.equal(bw.windowStatus(50, 10, null), 'open');
});

// ---------- the game plan ----------

const NOW = at('2026-12-29', '10:00'); // Tuesday morning, performance day is Wednesday

test('plan groups steps by when to act, in order', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', slot: 'either', now: NOW });
    const ids = g => plan.groups[g].map(i => i.policy.type + ':' + i.show.id + '@' + i.performance.time);
    assert.deepEqual(ids('dayBefore'), [
        'digital-lottery:fake-lottery-show@14:00',
        'digital-lottery:fake-lottery-show@19:30',
        'in-person-lottery:fake-box-office-show@19:00' // unknown times sort last
    ]);
    assert.deepEqual(ids('morningOf'), [
        'digital-rush:fake-digital-rush-show@14:00',
        'digital-rush:fake-digital-rush-show@19:30',
        'in-person-rush:fake-box-office-show@19:00'
    ]);
    assert.deepEqual(ids('beforeCurtain').sort(), [
        'standing-room:fake-lottery-show@14:00',
        'standing-room:fake-lottery-show@19:30',
        'student-rush:fake-digital-rush-show@14:00',
        'student-rush:fake-digital-rush-show@19:30'
    ]);
});

test('matinee and evening on the same day get different deadlines', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', slot: 'either', now: NOW });
    const lotteries = plan.groups.dayBefore.filter(i => i.show.id === 'fake-lottery-show');
    assert.equal(iso(lotteries[0].window.closes), '2026-12-29T17:00:00.000Z'); // matinee: noon ET
    assert.equal(iso(lotteries[1].window.closes), '2026-12-29T20:00:00.000Z'); // evening: 3 PM ET
});

test('choosing matinee or evening keeps only that performance and its policies', () => {
    const evening = bw.buildPlan(data, { date: '2026-12-30', slot: 'evening', now: NOW });
    const all = [].concat(evening.groups.dayBefore, evening.groups.morningOf, evening.groups.beforeCurtain);
    assert.ok(all.every(i => i.performance.slot === 'evening'));
    const lotteries = evening.groups.dayBefore.filter(i => i.show.id === 'fake-lottery-show');
    assert.equal(lotteries.length, 1);
    assert.equal(lotteries[0].policy.appliesTo, 'evening');
});

test('the lottery deadline reaches back across New Year', () => {
    const plan = bw.buildPlan(data, { date: '2027-01-01', slot: 'evening', now: at('2026-12-30', '10:00') });
    const lottery = plan.groups.dayBefore.find(i => i.show.id === 'fake-lottery-show');
    assert.equal(iso(lottery.window.opens), '2026-12-31T05:00:00.000Z');
    assert.equal(iso(lottery.window.closes), '2026-12-31T20:00:00.000Z');
    assert.equal(lottery.status, 'upcoming');
});

test('statuses are open, upcoming or closed, and closed options stay visible', () => {
    const early = bw.buildPlan(data, { date: '2026-12-30', slot: 'evening', now: NOW });
    const lottery = early.groups.dayBefore.find(i => i.show.id === 'fake-lottery-show');
    assert.equal(lottery.status, 'open');
    assert.match(bw.describeStatus(lottery), /^Open now, closes /);
    const rush = early.groups.morningOf.find(i => i.show.id === 'fake-digital-rush-show');
    assert.equal(rush.status, 'upcoming');

    const tooLate = bw.buildPlan(data, { date: '2026-12-30', slot: 'evening', now: at('2026-12-29', '16:00') });
    const missed = tooLate.groups.dayBefore.find(i => i.show.id === 'fake-lottery-show');
    assert.ok(missed, 'a missed lottery is still listed');
    assert.equal(missed.status, 'closed');
    assert.match(bw.describeStatus(missed), /^Closed /);
});

test('options close once the performance has started', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', slot: 'evening', now: at('2026-12-30', '19:45') });
    const standing = plan.groups.beforeCurtain.find(i => i.policy.type === 'standing-room');
    assert.equal(standing.performanceStarted, true);
    assert.equal(standing.status, 'closed');
    assert.match(bw.describeStatus(standing), /already started/);
});

test('a date that has passed carries a notice', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-22', now: NOW });
    assert.ok(plan.notices.some(n => n.kind === 'past'));
    assert.equal(bw.buildPlan(data, { date: '2026-12-30', now: NOW }).notices.length, 0);
});

test('holiday exceptions change the plan and surface a note', () => {
    const closed = bw.buildPlan(data, { date: '2026-12-24', now: NOW });
    assert.ok(!closed.shows.some(s => s.show.id === 'fake-lottery-show'));
    const holiday = bw.buildPlan(data, { date: '2026-12-25', now: NOW });
    const a = holiday.shows.find(s => s.show.id === 'fake-lottery-show');
    assert.deepEqual(a.performances, [{ time: '14:00', slot: 'matinee' }]);
    assert.match(a.exceptionNote, /Holiday schedule/);
});

test('unknown prices and times show as null, never as guesses', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', slot: 'evening', now: NOW });
    const unknown = plan.groups.dayBefore.find(i => i.policy.type === 'in-person-lottery');
    assert.equal(unknown.window.opens, null);
    assert.equal(unknown.window.closes, null);
    assert.equal(unknown.policy.price, null);
    assert.equal(unknown.status, 'unknown');
    assert.equal(bw.formatInstant(unknown.window.opens), 'Not confirmed');
    assert.equal(unknown.policy.confidence, 'conflicting');
});

test('a show with no policies is listed as having no discount policy', () => {
    const d = clone(data);
    d.shows.push({
        id: 'bare', title: 'Bare Show', category: 'broadway', theatre: 'T', address: 'A',
        officialUrl: 'https://example.com', opens: '2026-01-01', closes: null,
        weeklySchedule: { wed: ['19:30'] }, scheduleExceptions: [], scheduleSourceUrl: 'https://example.com',
        scheduleLastVerified: '2026-12-29', policies: []
    });
    const plan = bw.buildPlan(d, { date: '2026-12-30', now: NOW });
    assert.deepEqual(plan.noPolicy.map(n => n.show.id), ['bare']);
});

// ---------- filters ----------

const allItems = plan => [].concat(plan.groups.dayBefore, plan.groups.morningOf, plan.groups.beforeCurtain);

test('category filter keeps Broadway or Off-Broadway only', () => {
    const off = bw.buildPlan(data, { date: '2026-12-30', now: NOW, filters: { category: 'off-broadway' } });
    assert.deepEqual([...new Set(allItems(off).map(i => i.show.id))], ['fake-box-office-show']);
    const b = bw.buildPlan(data, { date: '2026-12-30', now: NOW, filters: { category: 'broadway' } });
    assert.ok(allItems(b).every(i => i.show.category === 'broadway'));
});

test('method filter keeps only the chosen methods', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', now: NOW, filters: { methods: ['digital-rush', 'standing-room'] } });
    assert.deepEqual([...new Set(allItems(plan).map(i => i.policy.type))].sort(), ['digital-rush', 'standing-room']);
});

test('max price filter drops dearer options but keeps unknown prices', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', now: NOW, filters: { maxPrice: 35 } });
    const prices = allItems(plan).map(i => i.policy.price);
    assert.ok(prices.every(p => p === null || p <= 35));
    assert.ok(prices.includes(null));
    assert.ok(prices.includes(35));
    assert.ok(!prices.includes(45));
    assert.ok(!prices.includes(40));
});

test('starred-only keeps just the starred shows', () => {
    const plan = bw.buildPlan(data, { date: '2026-12-30', now: NOW, filters: { starredOnly: true }, starred: { 'fake-digital-rush-show': true } });
    assert.deepEqual([...new Set(allItems(plan).map(i => i.show.id))], ['fake-digital-rush-show']);
});

test('hasSampleData detects fake shows', () => {
    assert.equal(bw.hasSampleData(data), true);
    assert.equal(bw.hasSampleData({ shows: [{ id: 'x' }] }), false);
});

test('formatClock renders 12-hour times', () => {
    assert.equal(bw.formatClock('00:00'), '12:00 AM');
    assert.equal(bw.formatClock('14:05'), '2:05 PM');
    assert.equal(bw.formatClock('19:30'), '7:30 PM');
});

// ---------- dated schedules, weekly lotteries and unconfirmed times (real data) ----------

const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'broadway-shows.json'), 'utf8'));
const realShow = id => real.shows.find(s => s.id === id);
const realPolicy = (showId, type) => realShow(showId).policies.find(p => p.type === type);

test('dated performances count only inside the coverage window', () => {
    const wicked = realShow('wicked');
    assert.deepEqual(bw.performancesOn(wicked, '2026-12-30'), {
        known: true,
        performances: [{ time: '14:00', slot: 'matinee' }, { time: '19:00', slot: 'evening' }],
        exceptionNote: null
    });
    // Thursday 31 December is dark for every show, and that is a confirmed fact, not a gap.
    const dark = bw.performancesOn(wicked, '2026-12-31');
    assert.equal(dark.known, true);
    assert.deepEqual(dark.performances, []);
    // Outside the window nothing is known, so nothing is guessed from the week before.
    const outside = bw.performancesOn(wicked, '2027-01-10');
    assert.equal(outside.known, false);
    assert.deepEqual(outside.performances, []);
});

test('coverageWindow spans the earliest to the latest confirmed date', () => {
    assert.deepEqual(bw.coverageWindow(real), { from: '2026-12-28', to: '2027-01-17' });
    assert.equal(bw.coverageWindow(data), null); // the fixture uses weekly schedules instead
    const skewed = clone(real);
    skewed.shows.forEach(s => { delete s.performancesCoverage; });
    skewed.shows[0].performancesCoverage = { from: '2026-12-30', to: '2027-01-02', lastVerified: '2026-12-30' };
    assert.deepEqual(bw.coverageWindow(skewed), { from: '2026-12-30', to: '2027-01-02' });
});

test('a date outside the schedule coverage lists shows as "schedule not confirmed"', () => {
    const now = at('2026-12-30', '10:00');
    const plan = bw.buildPlan(real, { date: '2027-01-20', slot: 'either', now });
    assert.equal(plan.shows.length, 0); // Seven Guitars closed on 17 January
    assert.deepEqual(plan.unconfirmed.map(u => u.show.id).sort(), [
        'a-few-good-men', 'aladdin', 'and-juliet', 'billy-crystal-860', 'book-of-mormon', 'buena-vista-social-club',
        'chicago', 'dolly', 'downstate', 'galileo', 'great-gatsby', 'hadestown', 'hamilton', 'harry-potter',
        'here-there-are-blueberries', 'inter-alia', 'its-a-wonderful-life', 'just-in-time', 'lion-king',
        'little-shop-of-horrors', 'lost-boys', 'maybe-happy-ending', 'mj', 'much-ado', 'now-you-see-me', 'oh-mary',
        'operation-mincemeat', 'other-desert-cities', 'outsiders', 'paranormal-activity', 'play-that-goes-wrong',
        'rocky-horror', 'schmigadoon', 'six', 'stranger-things', 'traitorz', 'view-from-the-bridge', 'wanted',
        'wicked'
    ]);
    assert.equal(plan.groups.dayBefore.length + plan.groups.morningOf.length + plan.groups.beforeCurtain.length, 0);
});

test('shows that have closed are hidden, not listed as unconfirmed', () => {
    const plan = bw.buildPlan(real, { date: '2027-01-12', now: at('2026-12-30', '10:00') });
    const ids = plan.unconfirmed.map(u => u.show.id);
    ['midnight', 'katsura-sunshines-rakugo', 'pre-existing-condition'].forEach(id => assert.ok(!ids.includes(id), `${id} closed before 12 January`));
    assert.ok(ids.includes('traitorz'));
    assert.ok(plan.shows.some(s => s.show.id === 'seven-guitars'));
});

test('a confirmed dark day drops the Broadway shows but keeps shows that do play', () => {
    const plan = bw.buildPlan(real, { date: '2026-12-31', now: at('2026-12-30', '10:00') });
    // Thursday 31 December is dark for most Broadway shows (Aladdin plays a 1 PM matinee), and that is a confirmed fact, not a gap.
    assert.deepEqual(plan.shows.map(s => s.show.id).sort(), ['aladdin', 'seven-guitars']);
    const broadway = ['wicked', 'hamilton', 'chicago', 'book-of-mormon', 'lion-king', 'hadestown', 'six', 'mj', 'maybe-happy-ending'];
    assert.ok(plan.unconfirmed.every(u => !broadway.includes(u.show.id)));
});

test('weekly lotteries are anchored to the performance\'s Monday-Sunday week', () => {
    const lottery = realPolicy('hamilton', 'digital-lottery');
    // Tuesday 5 January 2027: week starts Monday 4 January.
    const tue = bw.policyWindow(lottery, '2027-01-05', '19:00');
    assert.equal(iso(tue.opens), '2026-12-25T15:00:00.000Z');  // Friday 25 December, 10:00 EST
    assert.equal(iso(tue.closes), '2026-12-31T17:00:00.000Z'); // Thursday 31 December, 12:00 EST
    // Sunday 3 January still belongs to the week that starts Monday 28 December.
    const sun = bw.policyWindow(lottery, '2027-01-03', '13:00');
    assert.equal(iso(sun.opens), '2026-12-18T15:00:00.000Z');  // Friday 18 December
    assert.equal(iso(sun.closes), '2026-12-24T17:00:00.000Z'); // Thursday 24 December
    // Every day of one week shares the same window.
    const sat = bw.policyWindow(lottery, '2027-01-09', '19:00');
    assert.equal(iso(sat.closes), iso(tue.closes));
});

test('weekly lotteries cross a daylight-saving change correctly', () => {
    const lottery = realPolicy('hamilton', 'digital-lottery');
    // Week of Monday 9 March 2026 (clocks went forward on 8 March): closes Thursday 5 March at noon EST.
    const w = bw.policyWindow(lottery, '2026-03-10', '19:00');
    assert.equal(iso(w.closes), '2026-03-05T17:00:00.000Z');
    // Week of Monday 2 November 2026 (clocks went back on 1 November): closes Thursday 29 October at noon EDT.
    const n = bw.policyWindow(lottery, '2026-11-03', '19:00');
    assert.equal(iso(n.closes), '2026-10-29T16:00:00.000Z');
});

test('weekday overrides can mark a time as not confirmed', () => {
    const lottery = realPolicy('book-of-mormon', 'digital-lottery');
    const wed = bw.policyWindow(lottery, '2026-12-30', '19:00');
    assert.equal(iso(wed.closes), '2026-12-30T14:30:00.000Z'); // 9:30 AM EST on the day
    assert.equal(wed.opens, null);
    ['2027-01-02', '2027-01-03', '2027-01-04'].forEach(d => { // Saturday, Sunday, Monday
        assert.equal(bw.policyWindow(lottery, d, '19:00').closes, null, d);
    });
});

test('box office opening times differ on Sunday', () => {
    const rush = realPolicy('wicked', 'in-person-rush');
    assert.equal(iso(bw.policyWindow(rush, '2027-01-02', '20:00').opens), '2027-01-02T15:00:00.000Z'); // Saturday 10 AM
    assert.equal(iso(bw.policyWindow(rush, '2027-01-03', '14:00').opens), '2027-01-03T17:00:00.000Z'); // Sunday noon
});

test('disagreeing sources are shown as conflicting with no price', () => {
    const now = at('2026-12-30', '10:00');
    const plan = bw.buildPlan(real, { date: '2026-12-30', slot: 'evening', now });
    const all = [].concat(plan.groups.dayBefore, plan.groups.morningOf, plan.groups.beforeCurtain);
    const conflicting = all.filter(i => i.policy.confidence === 'conflicting');
    assert.deepEqual(conflicting.map(i => i.show.id).sort(), ['book-of-mormon', 'lion-king', 'maybe-happy-ending', 'operation-mincemeat']);
    conflicting.forEach(i => {
        assert.equal(i.policy.price, null);
        assert.ok(i.policy.conflictingSourceUrls.length >= 2);
    });
});

test('real data: a Wednesday plan has Wicked\'s lottery before the day and its rush in the morning', () => {
    const now = at('2026-12-29', '10:00');
    const plan = bw.buildPlan(real, { date: '2026-12-30', slot: 'evening', now });
    const wickedLottery = plan.groups.dayBefore.find(i => i.show.id === 'wicked');
    assert.equal(wickedLottery.policy.type, 'digital-lottery');
    assert.equal(wickedLottery.status, 'open'); // 10 AM on the day before is between 9 AM and 3 PM
    const wickedRush = plan.groups.morningOf.find(i => i.show.id === 'wicked');
    assert.equal(wickedRush.policy.type, 'in-person-rush');
    assert.equal(wickedRush.status, 'upcoming');
    assert.ok(plan.groups.beforeCurtain.some(i => i.show.id === 'chicago' && i.policy.type === 'standing-room'));
});

test('weeks can start on another day: A View from the Bridge\'s Tuesday-to-Monday lottery', () => {
    const lottery = realPolicy('view-from-the-bridge', 'digital-lottery');
    // Tuesday 5 January and the following Monday 11 January share one lottery: Monday 4 January at noon.
    const tue = bw.policyWindow(lottery, '2027-01-05', '19:00');
    const mon = bw.policyWindow(lottery, '2027-01-11', '19:00');
    assert.equal(iso(tue.closes), '2027-01-04T17:00:00.000Z');
    assert.equal(iso(mon.closes), iso(tue.closes));
    // The next Tuesday starts a new lottery, which closed Monday 11 January.
    assert.equal(iso(bw.policyWindow(lottery, '2027-01-12', '19:00').closes), '2027-01-11T17:00:00.000Z');
    assert.equal(tue.opens, null);
});

test('Seven Guitars uses Lincoln Center Theater\'s own dated schedule through its closing', () => {
    const sg = realShow('seven-guitars');
    assert.equal(sg.closes, '2027-01-17');
    assert.deepEqual(bw.performancesOn(sg, '2026-12-31').performances, [{ time: '13:00', slot: 'matinee' }]); // New Year's Eve matinee only
    assert.deepEqual(bw.performancesOn(sg, '2027-01-04').performances, []); // Monday: dark
    assert.deepEqual(bw.performancesOn(sg, '2027-01-10').performances, [{ time: '15:00', slot: 'matinee' }]);
    const lottery = realPolicy('seven-guitars', 'digital-lottery');
    const w = bw.policyWindow(lottery, '2027-01-02', '20:00');
    assert.equal(iso(w.opens), '2027-01-01T05:01:00.000Z');   // 12:01 AM EST the day before
    assert.equal(iso(w.closes), '2027-01-01T20:00:00.000Z');  // 3 PM EST
    assert.deepEqual(w.drawings.map(iso), ['2027-01-01T15:00:00.000Z', '2027-01-01T20:00:00.000Z']);
    const rush = bw.policyWindow(realPolicy('seven-guitars', 'student-rush'), '2027-01-02', '20:00');
    assert.equal(iso(rush.opens), '2027-01-02T23:00:00.000Z'); // two hours before the 8 PM curtain
});

test('Little Shop\'s lottery runs two days ahead and its price is withheld because sources disagree', () => {
    const lottery = realPolicy('little-shop-of-horrors', 'digital-lottery');
    assert.equal(lottery.price, null);
    assert.equal(lottery.confidence, 'conflicting');
    const w = bw.policyWindow(lottery, '2027-01-14', '19:00');
    assert.equal(iso(w.opens), '2027-01-12T05:00:00.000Z');
    assert.equal(iso(w.closes), '2027-01-12T20:00:00.000Z');
});

test('Lucky Seat lotteries close on the day, with weekend and Monday times unconfirmed', () => {
    const lottery = realPolicy('traitorz', 'digital-lottery');
    assert.equal(iso(bw.policyWindow(lottery, '2026-12-30', '19:00').closes), '2026-12-30T14:30:00.000Z');
    assert.equal(bw.policyWindow(lottery, '2027-01-02', '19:00').closes, null);
});

test('hiding closed options drops closed lotteries and finished performances but keeps open and upcoming ones', () => {
    // Wednesday 30 December, 8 PM: the matinee is over and the day-before lotteries closed yesterday.
    const now = at('2026-12-30', '20:00');
    const all = bw.buildPlan(real, { date: '2026-12-30', slot: 'either', now });
    const flat = p => [].concat(p.groups.dayBefore, p.groups.morningOf, p.groups.beforeCurtain);
    assert.ok(flat(all).some(i => i.status === 'closed'), 'closed items are shown by default');
    const hidden = bw.buildPlan(real, { date: '2026-12-30', slot: 'either', now, filters: { hideClosed: true } });
    assert.ok(flat(hidden).length > 0);
    assert.ok(flat(hidden).every(i => i.status !== 'closed'));
    assert.equal(flat(hidden).length + hidden.hiddenClosed, flat(all).length);
    assert.equal(all.hiddenClosed, 0);
    // Items that are still open or upcoming are kept.
    assert.deepEqual(flat(hidden).map(i => i.id), flat(all).filter(i => i.status !== 'closed').map(i => i.id));
});

test('hiding closed options does not turn hidden items into "no discount policy found"', () => {
    const plan = bw.buildPlan(real, { date: '2026-12-29', slot: 'either', now: at('2026-12-30', '12:00'), filters: { hideClosed: true } });
    assert.equal(plan.noPolicy.filter(n => n.show.id === 'wicked').length, 0);
    assert.ok(plan.hiddenClosed > 0);
});

test('normalizeDates keeps valid dates once each, in order, up to the limit', () => {
    assert.deepEqual(bw.normalizeDates(['2027-01-05', '2026-12-30', '2027-01-05', 'nope', '2027-02-30', ''], 14), ['2026-12-30', '2027-01-05']);
    assert.deepEqual(bw.normalizeDates(['2027-01-03', '2027-01-02', '2027-01-01'], 2), ['2027-01-01', '2027-01-02']);
    assert.deepEqual(bw.normalizeDates(null, 14), []);
});

test('shows the user unticks are left out of the plan, including the "schedule not confirmed" list', () => {
    const now = at('2026-12-29', '10:00');
    const excluded = { hamilton: true, wicked: true };
    const covered = bw.buildPlan(real, { date: '2026-12-30', slot: 'evening', now, filters: { excludedShows: excluded } });
    const all = [].concat(covered.groups.dayBefore, covered.groups.morningOf, covered.groups.beforeCurtain);
    assert.ok(all.length > 0);
    assert.ok(all.every(i => !excluded[i.show.id]));
    assert.ok(covered.shows.every(s => !excluded[s.show.id]));
    const outside = bw.buildPlan(real, { date: '2027-01-20', slot: 'either', now, filters: { excludedShows: excluded } });
    assert.ok(outside.unconfirmed.length > 0);
    assert.ok(outside.unconfirmed.every(u => !excluded[u.show.id]));
    const unfiltered = bw.buildPlan(real, { date: '2026-12-30', slot: 'evening', now });
    assert.ok([].concat(unfiltered.groups.dayBefore).some(i => i.show.id === 'wicked'));
});

test('the summary lists what is open now by deadline, then later steps day by day, and leaves out closed ones', () => {
    const now = at('2026-12-29', '10:00');
    const plans = ['2026-12-30', '2026-12-31'].map(d => bw.buildPlan(real, { date: d, slot: 'either', now }));
    const sum = bw.buildSummary(plans);
    assert.ok(sum.total > 0);
    const all = [].concat(sum.openNow, ...sum.days.map(d => d.entries), sum.unconfirmed);
    assert.ok(all.every(e => e.status !== 'closed'));
    // Wicked's lottery (open 9 AM to 3 PM the day before) is open now and covers the matinee and the evening show on the 30th.
    const wicked = sum.openNow.find(e => e.show.id === 'wicked' && e.policy.type === 'digital-lottery' && e.performances.some(p => p.date === '2026-12-30'));
    assert.ok(wicked);
    assert.deepEqual(wicked.performances.filter(p => p.date === '2026-12-30').map(p => p.slot).sort(), ['evening', 'matinee']);
    // Open-now entries are ordered by closing time, and later days are in date order.
    const closes = sum.openNow.map(e => e.window.closes == null ? Infinity : e.window.closes);
    assert.deepEqual(closes, closes.slice().sort((a, b) => a - b));
    const dayDates = sum.days.map(d => d.date);
    assert.deepEqual(dayDates, dayDates.slice().sort());
    sum.days.forEach(d => d.entries.forEach(e => assert.equal(bw.nyParts(e.window.opens).date, d.date)));
});

test('the summary is empty when everything has closed', () => {
    const now = at('2026-12-30', '23:30');
    const sum = bw.buildSummary([bw.buildPlan(real, { date: '2026-12-30', slot: 'either', now })]);
    assert.equal(sum.openNow.length + sum.unconfirmed.length, 0);
});
