const path = require('node:path');
const { test, expect } = require('@playwright/test');

const SAMPLE = path.join(__dirname, '..', 'fixtures', 'broadway-sample.json');

// Wednesday far enough ahead that every sample show is running; statuses
// (open/upcoming/closed) depend on the clock, so tests only rely on structure.
const DATE = '2027-06-02';

// The fake shows live in a test fixture, so most tests swap them in for the real data.
async function useSample(page) {
    await page.route('**/data/broadway-shows.json', route => route.fulfill({ path: SAMPLE, contentType: 'application/json' }));
}

async function openPlanner(page) {
    await useSample(page);
    await page.goto('/pages/broadway.html');
    await page.locator('#bw-date').fill(DATE);
    await expect(page.locator('.bw-card').first()).toBeVisible();
}

test.describe('broadway planner', () => {
    test('shows the sample-data banner and a game plan in the right order', async ({ page }) => {
        await openPlanner(page);
        await expect(page.locator('#bw-banner')).toContainText('Sample data');
        const headings = await page.locator('.bw-group > h2').allTextContents();
        expect(headings.slice(0, 3)).toEqual([
            'Before the day: lotteries to enter',
            'Morning of: rush',
            'Before curtain: standing room and last-minute'
        ]);
    });

    test('every card shows its source, last-checked date and a status', async ({ page }) => {
        await openPlanner(page);
        const cards = page.locator('.bw-card');
        const count = await cards.count();
        expect(count).toBeGreaterThan(0);
        for (let i = 0; i < count; i++) {
            const card = cards.nth(i);
            await expect(card.getByRole('link', { name: 'Source', exact: true })).toHaveCount(1);
            await expect(card.locator('.bw-checked')).toContainText('Checked 20');
            await expect(card.locator('.bw-status')).toBeVisible();
        }
    });

    test('unknown values read "Not confirmed" and conflicting sources are flagged and linked', async ({ page }) => {
        await openPlanner(page);
        const conflict = page.locator('.bw-card', { has: page.locator('.bw-conflict') }).first();
        await expect(conflict).toContainText('Not confirmed');
        await expect(conflict.locator('.bw-conflict a')).toHaveCount(2);
        await expect(conflict.locator('.bw-conf-conflicting')).toHaveText('Sources disagree');
    });

    test('the venue-type filter narrows the list', async ({ page }) => {
        await openPlanner(page);
        await page.locator('.bw-filters > summary').click();
        await page.locator('#bw-category').selectOption('off-broadway');
        const titles = await page.locator('.bw-card h3').allTextContents();
        expect(titles.length).toBeGreaterThan(0);
        expect(titles.every(t => t.includes('Sample Show C'))).toBe(true);
    });

    test('a day with no performances says so instead of showing nothing', async ({ page }) => {
        await useSample(page);
        await page.goto('/pages/broadway.html');
        await page.locator('#bw-date').fill('2027-06-07'); // Monday: everything is dark
        await expect(page.locator('.bw-empty')).toContainText('No shows are performing');
    });

    test('starred shows and ticked steps are remembered after a reload', async ({ page }) => {
        await openPlanner(page);
        const star = page.locator('.bw-star').first();
        await star.click();
        await page.locator('.bw-done input').first().check();
        await page.reload();
        await page.locator('#bw-date').fill(DATE);
        await expect(page.locator('.bw-star[aria-pressed="true"]').first()).toBeVisible();
        await expect(page.locator('.bw-done input:checked').first()).toBeVisible();
    });

    test('works at phone width without sideways scrolling, in both themes', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 800 });
        await openPlanner(page);
        const overflows = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        expect(await overflows()).toBe(false);
        await page.evaluate(() => document.documentElement.classList.add('dark-mode'));
        expect(await overflows()).toBe(false);
    });

    test('links back to Jobs & Community', async ({ page }) => {
        await useSample(page);
        await page.goto('/pages/broadway.html');
        await page.locator('.bw-back a').click();
        await expect(page).toHaveURL(/personal\.html#jobs-community$/);
    });

    test('the hide-closed box removes closed options and says so when nothing is left', async ({ page }) => {
        await useSample(page);
        await page.goto('/pages/broadway.html');
        await page.locator('#bw-date').fill('2026-03-04'); // already past, so everything has closed
        await expect(page.locator('.bw-card').first()).toBeVisible();
        await expect(page.locator('#bw-hide-closed')).not.toBeChecked();
        await page.locator('#bw-hide-closed').check();
        await expect(page.locator('.bw-card')).toHaveCount(0);
        await expect(page.locator('.bw-empty')).toContainText('has closed');
        await page.locator('#bw-hide-closed').uncheck();
        await expect(page.locator('.bw-card').first()).toBeVisible();
    });

    test('several dates can be compared at once, each under its own heading', async ({ page }) => {
        await openPlanner(page);
        await expect(page.locator('.bw-day-title')).toHaveCount(0);
        await page.locator('#bw-date').fill(DATE); // the same date again: no duplicate
        await expect(page.locator('.bw-chip')).toHaveCount(1);
        await page.locator('#bw-date').fill('2027-06-03');
        await expect(page.locator('.bw-chip')).toHaveCount(2);
        await expect(page.locator('.bw-day-title')).toHaveText(['Wednesday, June 2, 2027', 'Thursday, June 3, 2027']);
        await page.getByRole('button', { name: /Remove Wednesday, June 2/ }).click();
        await expect(page.locator('.bw-chip')).toHaveCount(1);
        await expect(page.locator('.bw-day-title')).toHaveCount(0);
        await expect(page.locator('.bw-card').first()).toBeVisible();
    });

    test('shows can be unticked, searched for and remembered after a reload', async ({ page }) => {
        await openPlanner(page);
        const title = await page.locator('.bw-card h3').first().innerText();
        await page.locator('.bw-shows > summary').click();
        await expect(page.locator('#bw-shows-summary')).toContainText('3 of 3 selected');
        await page.locator('#bw-show-list label', { hasText: title }).locator('input').uncheck();
        await expect(page.locator('#bw-shows-summary')).toContainText('2 of 3 selected');
        await expect(page.locator('.bw-card h3', { hasText: title })).toHaveCount(0);
        await page.reload();
        await page.locator('#bw-date').fill(DATE);
        await expect(page.locator('#bw-shows-summary')).toContainText('2 of 3 selected');
        await expect(page.locator('.bw-card h3', { hasText: title })).toHaveCount(0);
        await page.locator('.bw-shows > summary').click();
        await page.locator('#bw-show-search').fill('zzzz');
        await expect(page.locator('#bw-show-list label:visible')).toHaveCount(0);
        await page.locator('#bw-show-search').fill('');
        await page.locator('#bw-shows-none').click();
        await expect(page.locator('.bw-empty')).toContainText('No shows are selected');
        await page.locator('#bw-shows-all').click();
        await expect(page.locator('#bw-shows-summary')).toContainText('3 of 3 selected');
        await expect(page.locator('.bw-card').first()).toBeVisible();
    });

    test('the picker can select just the starred shows', async ({ page }) => {
        await openPlanner(page);
        await page.locator('.bw-shows > summary').click();
        await page.locator('#bw-shows-starred').click();
        await expect(page.locator('#bw-starred-note')).toContainText('not starred any shows');
        await expect(page.locator('#bw-shows-summary')).toContainText('3 of 3 selected');
        const title = await page.locator('.bw-card h3').first().innerText();
        await page.locator('.bw-card', { has: page.locator('h3', { hasText: title }) }).first().getByRole('button', { name: /star/i }).first().click();
        await page.locator('#bw-shows-starred').click();
        await expect(page.locator('#bw-shows-summary')).toContainText('1 of 3 selected');
        const titles = await page.locator('.bw-card h3').allInnerTexts();
        expect(titles.length).toBeGreaterThan(0);
        expect(titles.every(x => x.includes(title))).toBe(true);
    });

    test('the summary at the bottom lists what to do, with links, and Done can be ticked', async ({ page }) => {
        await openPlanner(page);
        await expect(page.locator('#bw-summary h2')).toHaveText('Your schedule');
        const items = page.locator('#bw-summary .bw-sum-item');
        expect(await items.count()).toBeGreaterThan(0);
        await expect(page.locator('#bw-summary .bw-sum-do').first()).toContainText(/Enter|Go to|Opens/);
        await expect(page.locator('#bw-summary .bw-sum-day h3').first()).toBeVisible();
        await items.first().getByLabel('Done').check();
        await expect(page.locator('#bw-summary .bw-sum-item.is-done')).toHaveCount(1);
        await page.reload();
        await page.locator('#bw-date').fill(DATE);
        await expect(page.locator('#bw-summary .bw-sum-item.is-done')).toHaveCount(1);
    });

    test.describe('real data', () => {
        test('the banner says which dates the schedules cover', async ({ page }) => {
            await page.goto('/pages/broadway.html');
            await expect(page.locator('#bw-banner')).toContainText('2026-12-28 and 2027-01-17');
            await expect(page.locator('#bw-banner')).not.toContainText('Sample data');
        });

        test('a covered Wednesday lists Hamilton and Wicked with their sources', async ({ page }) => {
            await page.goto('/pages/broadway.html');
            await page.locator('#bw-date').fill('2026-12-30');
            const hamilton = page.locator('.bw-card', { hasText: 'Hamilton' }).first();
            await expect(hamilton).toContainText('$10');
            await expect(hamilton).toContainText('Official source');
            await expect(hamilton.getByRole('link', { name: 'Source', exact: true })).toHaveAttribute('href', 'https://hamiltonmusical.com/new-york/tickets/');
            await expect(page.locator('.bw-card', { hasText: 'Wicked' }).first()).toContainText('$55');
        });

        test('disagreeing sources are flagged and linked, with no price shown', async ({ page }) => {
            await page.goto('/pages/broadway.html');
            await page.locator('#bw-date').fill('2026-12-30');
            const lion = page.locator('.bw-card', { hasText: 'The Lion King' }).first();
            await expect(lion.locator('.bw-conf-conflicting')).toHaveText('Sources disagree');
            await expect(lion.locator('.bw-conflict a')).toHaveCount(2);
            await expect(lion).toContainText('Not confirmed (Playbill says $60, Broadway Cheap Seats says $35)');
        });

        test('a date outside the confirmed schedule says so instead of guessing', async ({ page }) => {
            await page.goto('/pages/broadway.html');
            await page.locator('#bw-date').fill('2027-01-20');
            await expect(page.locator('.bw-group > h2', { hasText: 'Schedule not confirmed for this date' })).toBeVisible();
            await expect(page.locator('.bw-card h3')).toHaveCount(39);
            await expect(page.locator('.bw-offers').first()).toBeVisible();
            await expect(page.locator('.bw-card .bw-status')).toHaveCount(0);
        });

        test('New Year\'s Eve is dark on Broadway but Seven Guitars still plays a matinee', async ({ page }) => {
            await page.goto('/pages/broadway.html');
            await page.locator('#bw-date').fill('2026-12-31');
            await expect(page.locator('.bw-card h3', { hasText: 'Seven Guitars' }).first()).toBeVisible();
            await expect(page.locator('.bw-card h3', { hasText: 'Wicked' })).toHaveCount(0);
        });
    });
});
