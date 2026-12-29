const { test, expect } = require('@playwright/test');

// Wednesday far enough ahead that every sample show is running; statuses
// (open/upcoming/closed) depend on the clock, so tests only rely on structure.
const DATE = '2027-06-02';

async function openPlanner(page) {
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
            'Day before: enter these',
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
        await page.goto('/pages/broadway.html');
        await page.locator('.bw-back a').click();
        await expect(page).toHaveURL(/personal\.html#jobs-community$/);
    });
});
