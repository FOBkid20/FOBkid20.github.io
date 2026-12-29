const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers');
const { isValidDate, isValidTime } = require(path.join(ROOT, 'broadway.js'));

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'broadway-shows.json'), 'utf8'));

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
    const hasMinutes = Object.prototype.hasOwnProperty.call(spec, 'minutesBeforeCurtain');
    if (hasMinutes) {
        if (!Number.isInteger(spec.minutesBeforeCurtain) || spec.minutesBeforeCurtain < 0) errors.push(`${where}: minutesBeforeCurtain must be a whole number >= 0`);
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

test('top-level fields are valid', () => {
    assert.ok(isValidDate(data.lastFullReview), `lastFullReview "${data.lastFullReview}" is not a valid date`);
    assert.ok(Array.isArray(data.shows) && data.shows.length > 0, 'shows must be a non-empty array');
});

test('show ids are unique', () => {
    const ids = data.shows.map(s => s.id);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    assert.deepEqual(dupes, [], `duplicate show ids: ${dupes.join(', ')}`);
    ids.forEach(id => assert.match(id, /^[a-z0-9-]+$/, `show id "${id}" should be lowercase letters, numbers and hyphens`));
});

test('every show has the required fields, sources and valid dates and times', () => {
    const errors = [];
    data.shows.forEach(show => {
        const w = `show "${show.id}"`;
        ['title', 'theatre', 'address'].forEach(k => { if (!show[k] || typeof show[k] !== 'string') errors.push(`${w}: missing ${k}`); });
        if (!CATEGORIES.includes(show.category)) errors.push(`${w}: category must be one of ${CATEGORIES.join(', ')}`);
        if (!isHttpsUrl(show.officialUrl)) errors.push(`${w}: officialUrl must be an https URL`);
        if (!isHttpsUrl(show.scheduleSourceUrl)) errors.push(`${w}: scheduleSourceUrl (source for the schedule) must be an https URL`);
        if (!isValidDate(show.scheduleLastVerified)) errors.push(`${w}: scheduleLastVerified must be a valid YYYY-MM-DD date`);
        if (!isValidDate(show.opens)) errors.push(`${w}: opens must be a valid YYYY-MM-DD date`);
        if (show.closes !== null && !isValidDate(show.closes)) errors.push(`${w}: closes must be null or a valid date`);
        if (isValidDate(show.opens) && isValidDate(show.closes) && show.closes < show.opens) errors.push(`${w}: closes is before opens`);

        Object.keys(show.weeklySchedule || {}).forEach(day => {
            if (!WEEKDAYS.includes(day)) errors.push(`${w}: weeklySchedule day "${day}" is not a weekday`);
            (show.weeklySchedule[day] || []).forEach(t => { if (!isValidTime(t)) errors.push(`${w}: weeklySchedule ${day} time "${t}" is not HH:MM`); });
        });
        if (!show.weeklySchedule || !Object.keys(show.weeklySchedule).length) errors.push(`${w}: weeklySchedule is empty`);
        (show.scheduleExceptions || []).forEach((e, i) => {
            if (!isValidDate(e.date)) errors.push(`${w}: scheduleExceptions[${i}].date is not a valid date`);
            if (!Array.isArray(e.times)) errors.push(`${w}: scheduleExceptions[${i}].times must be an array`);
            else e.times.forEach(t => { if (!isValidTime(t)) errors.push(`${w}: scheduleExceptions[${i}] time "${t}" is not HH:MM`); });
        });
    });
    assert.deepEqual(errors, []);
});

test('every policy has a source, a verified date and valid values', () => {
    const errors = [];
    data.shows.forEach(show => {
        (show.policies || []).forEach((p, i) => {
            const w = `show "${show.id}" policy ${i} (${p.type})`;
            if (!TYPES.includes(p.type)) errors.push(`${w}: unknown type`);
            if (!isHttpsUrl(p.sourceUrl)) errors.push(`${w}: sourceUrl must be an https URL`);
            if (p.url !== null && p.url !== undefined && !isHttpsUrl(p.url)) errors.push(`${w}: url must be an https URL`);
            if (!isValidDate(p.lastVerified)) errors.push(`${w}: lastVerified must be a valid YYYY-MM-DD date`);
            if (!CONFIDENCE.includes(p.confidence)) errors.push(`${w}: confidence must be one of ${CONFIDENCE.join(', ')}`);
            if (!APPLIES.includes(p.appliesTo)) errors.push(`${w}: appliesTo must be one of ${APPLIES.join(', ')}`);
            if (p.price !== null && !(typeof p.price === 'number' && p.price >= 0)) errors.push(`${w}: price must be a number or null`);
            if (p.ticketLimit !== null && !Number.isInteger(p.ticketLimit)) errors.push(`${w}: ticketLimit must be a whole number or null`);
            if (p.claimMinutes !== null && !Number.isInteger(p.claimMinutes)) errors.push(`${w}: claimMinutes must be a whole number or null`);
            checkTimeSpec(p.opens, `${w}.opens`, errors);
            checkTimeSpec(p.closes, `${w}.closes`, errors);
            (p.drawings || []).forEach((d, j) => checkTimeSpec(d, `${w}.drawings[${j}]`, errors));
            if (p.confidence === 'conflicting') {
                const urls = p.conflictingSourceUrls || [];
                if (urls.length < 2 || !urls.every(isHttpsUrl)) errors.push(`${w}: a conflicting policy needs at least two https conflictingSourceUrls`);
            }
        });
    });
    assert.deepEqual(errors, []);
});

test('the sample-data flag matches whether any fake shows remain', () => {
    const hasFake = data.shows.some(s => s.fake);
    assert.equal(data.isSampleData === true, hasFake,
        'isSampleData must be true exactly while fake shows are present (remove both before publishing)');
});
