const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers');
const { isValidDate, isValidTime } = require(path.join(ROOT, 'broadway.js'));

const load = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const real = load('data/broadway-shows.json');
const sample = load('tests/fixtures/broadway-sample.json');

const CATEGORIES = ['broadway', 'off-broadway'];
const TYPES = ['digital-lottery', 'in-person-lottery', 'digital-rush', 'in-person-rush', 'student-rush', 'standing-room', 'youth-program'];
const CONFIDENCE = ['official', 'secondary', 'conflicting'];
const APPLIES = ['all', 'matinee', 'evening'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const isHttpsUrl = s => {
    try { return new URL(s).protocol === 'https:'; } catch (e) { return false; }
};

function checkTimeSpec(spec, where, errors) {
    if (spec === null) return; // unknown is allowed and shows as "Not confirmed"
    if (typeof spec !== 'object') { errors.push(`${where}: must be an object or null`); return; }
    if (spec.unconfirmed === true) return;
    if (Object.prototype.hasOwnProperty.call(spec, 'minutesBeforeCurtain')) {
        if (!Number.isInteger(spec.minutesBeforeCurtain) || spec.minutesBeforeCurtain < 0) errors.push(`${where}: minutesBeforeCurtain must be a whole number >= 0`);
    } else if (Object.prototype.hasOwnProperty.call(spec, 'weekdayBefore')) {
        if (!WEEKDAYS.includes(spec.weekdayBefore)) errors.push(`${where}: weekdayBefore "${spec.weekdayBefore}" is not a weekday`);
        if (!isValidTime(spec.time)) errors.push(`${where}: time "${spec.time}" is not HH:MM`);
        if (spec.weekStart !== undefined && !WEEKDAYS.includes(spec.weekStart)) errors.push(`${where}: weekStart "${spec.weekStart}" is not a weekday`);
        if (spec.weeksEarlier !== undefined && !(Number.isInteger(spec.weeksEarlier) && spec.weeksEarlier >= 0)) errors.push(`${where}: weeksEarlier must be a whole number >= 0`);
    } else {
        if (!Number.isInteger(spec.dayOffset)) errors.push(`${where}: dayOffset must be a whole number`);
        if (!isValidTime(spec.time)) errors.push(`${where}: time "${spec.time}" is not HH:MM`);
    }
    if (spec.byWeekday) {
        Object.keys(spec.byWeekday).forEach(day => {
            if (!WEEKDAYS.includes(day)) errors.push(`${where}.byWeekday: "${day}" is not a weekday`);
            else checkTimeSpec(spec.byWeekday[day], `${where}.byWeekday.${day}`, errors);
        });
    }
}

function checkShow(show, errors) {
    const w = `show "${show.id}"`;
    ['title', 'theatre', 'address'].forEach(k => { if (!show[k] || typeof show[k] !== 'string') errors.push(`${w}: missing ${k}`); });
    if (!CATEGORIES.includes(show.category)) errors.push(`${w}: category must be one of ${CATEGORIES.join(', ')}`);
    if (!isHttpsUrl(show.officialUrl)) errors.push(`${w}: officialUrl must be an https URL`);
    if (!isHttpsUrl(show.scheduleSourceUrl)) errors.push(`${w}: scheduleSourceUrl (source for the schedule) must be an https URL`);
    const hasScheduleData = (show.weeklySchedule && Object.keys(show.weeklySchedule).length > 0) || show.performancesCoverage;
    if (hasScheduleData && !isValidDate(show.scheduleLastVerified)) errors.push(`${w}: scheduleLastVerified must be a valid YYYY-MM-DD date when the show has schedule data`);
    if (!hasScheduleData && show.scheduleLastVerified !== null && show.scheduleLastVerified !== undefined) errors.push(`${w}: scheduleLastVerified must be null when the show has no schedule data`);
    if (show.opens !== null && !isValidDate(show.opens)) errors.push(`${w}: opens must be null (unknown) or a valid YYYY-MM-DD date`);
    if (show.closes !== null && !isValidDate(show.closes)) errors.push(`${w}: closes must be null or a valid date`);
    if (isValidDate(show.opens) && isValidDate(show.closes) && show.closes < show.opens) errors.push(`${w}: closes is before opens`);

    const weekly = show.weeklySchedule;
    if (weekly !== null && weekly !== undefined) {
        Object.keys(weekly).forEach(day => {
            if (!WEEKDAYS.includes(day)) errors.push(`${w}: weeklySchedule day "${day}" is not a weekday`);
            (weekly[day] || []).forEach(t => { if (!isValidTime(t)) errors.push(`${w}: weeklySchedule ${day} time "${t}" is not HH:MM`); });
        });
    }
    const cov = show.performancesCoverage;
    if (cov) {
        if (!isValidDate(cov.from) || !isValidDate(cov.to)) errors.push(`${w}: performancesCoverage needs valid from and to dates`);
        else if (cov.to < cov.from) errors.push(`${w}: performancesCoverage ends before it starts`);
        if (!isValidDate(cov.lastVerified)) errors.push(`${w}: performancesCoverage.lastVerified must be a valid date`);
        const seen = new Set();
        (show.performances || []).forEach((e, i) => {
            if (!isValidDate(e.date)) errors.push(`${w}: performances[${i}].date is not a valid date`);
            else if (isValidDate(cov.from) && isValidDate(cov.to) && (e.date < cov.from || e.date > cov.to)) errors.push(`${w}: performances[${i}] (${e.date}) is outside performancesCoverage`);
            if (seen.has(e.date)) errors.push(`${w}: performances lists ${e.date} twice`);
            seen.add(e.date);
            if (!Array.isArray(e.times)) errors.push(`${w}: performances[${i}].times must be an array`);
            else e.times.forEach(t => { if (!isValidTime(t)) errors.push(`${w}: performances[${i}] time "${t}" is not HH:MM`); });
        });
    }
    (show.scheduleExceptions || []).forEach((e, i) => {
        if (!isValidDate(e.date)) errors.push(`${w}: scheduleExceptions[${i}].date is not a valid date`);
        if (!Array.isArray(e.times)) errors.push(`${w}: scheduleExceptions[${i}].times must be an array`);
        else e.times.forEach(t => { if (!isValidTime(t)) errors.push(`${w}: scheduleExceptions[${i}] time "${t}" is not HH:MM`); });
    });

    (show.policies || []).forEach((p, i) => {
        const pw = `${w} policy ${i} (${p.type})`;
        if (!TYPES.includes(p.type)) errors.push(`${pw}: unknown type`);
        if (!isHttpsUrl(p.sourceUrl)) errors.push(`${pw}: sourceUrl must be an https URL`);
        if (p.url !== null && p.url !== undefined && !isHttpsUrl(p.url)) errors.push(`${pw}: url must be an https URL`);
        (p.alsoConfirmedBy || []).forEach(u => { if (!isHttpsUrl(u)) errors.push(`${pw}: alsoConfirmedBy has a non-https URL`); });
        if (!isValidDate(p.lastVerified)) errors.push(`${pw}: lastVerified must be a valid YYYY-MM-DD date`);
        if (!CONFIDENCE.includes(p.confidence)) errors.push(`${pw}: confidence must be one of ${CONFIDENCE.join(', ')}`);
        if (!APPLIES.includes(p.appliesTo)) errors.push(`${pw}: appliesTo must be one of ${APPLIES.join(', ')}`);
        if (p.price !== null && !(typeof p.price === 'number' && p.price >= 0)) errors.push(`${pw}: price must be a number or null`);
        if (p.ticketLimit !== null && !Number.isInteger(p.ticketLimit)) errors.push(`${pw}: ticketLimit must be a whole number or null`);
        if (p.claimMinutes !== null && !Number.isInteger(p.claimMinutes)) errors.push(`${pw}: claimMinutes must be a whole number or null`);
        checkTimeSpec(p.opens, `${pw}.opens`, errors);
        checkTimeSpec(p.closes, `${pw}.closes`, errors);
        (p.drawings || []).forEach((d, j) => checkTimeSpec(d, `${pw}.drawings[${j}]`, errors));
        if (p.confidence === 'conflicting') {
            const urls = p.conflictingSourceUrls || [];
            if (urls.length < 2 || !urls.every(isHttpsUrl)) errors.push(`${pw}: a conflicting policy needs at least two https conflictingSourceUrls`);
            if (p.price !== null) errors.push(`${pw}: when sources disagree the price must stay null (note the disagreement in priceNote)`);
        }
    });
}

for (const [label, data] of [['real data', real], ['sample fixture', sample]]) {
    test(`${label}: top-level fields are valid`, () => {
        assert.ok(isValidDate(data.lastFullReview), `lastFullReview "${data.lastFullReview}" is not a valid date`);
        assert.ok(Array.isArray(data.shows) && data.shows.length > 0, 'shows must be a non-empty array');
    });

    test(`${label}: show ids are unique and well formed`, () => {
        const ids = data.shows.map(s => s.id);
        const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
        assert.deepEqual(dupes, [], `duplicate show ids: ${dupes.join(', ')}`);
        ids.forEach(id => assert.match(id, /^[a-z0-9-]+$/, `show id "${id}" should be lowercase letters, numbers and hyphens`));
    });

    test(`${label}: every show and policy has sources, valid dates and valid times`, () => {
        const errors = [];
        data.shows.forEach(show => checkShow(show, errors));
        assert.deepEqual(errors, []);
    });
}

test('real data contains no sample shows', () => {
    assert.ok(!real.isSampleData, 'isSampleData must not be true in data/broadway-shows.json');
    assert.deepEqual(real.shows.filter(s => s.fake).map(s => s.id), [], 'fake shows belong in tests/fixtures, not the published data');
});

test('the sample fixture is flagged as sample data', () => {
    assert.equal(sample.isSampleData, true);
    assert.ok(sample.shows.every(s => s.fake === true));
});

test('policies from secondary sources are never labelled official', () => {
    // A policy whose only source is a news or aggregator page cannot be "official".
    const secondaryHosts = ['playbill.com', 'broadwaycheapseats.com', 'newyorktheatreguide.com', 'broadwayworld.com'];
    const errors = [];
    real.shows.forEach(show => show.policies.forEach((p, i) => {
        const host = new URL(p.sourceUrl).hostname.replace(/^www\./, '');
        if (p.confidence === 'official' && secondaryHosts.includes(host)) errors.push(`show "${show.id}" policy ${i}: official but sourced only to ${host}`);
    }));
    assert.deepEqual(errors, []);
});
