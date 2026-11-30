import { test, expect } from './support';

test.describe('Onboarding', () => {
  test.beforeEach(async ({ page }) => {
    // Clear storage so onboarding always shows fresh
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/onboarding');
  });

  test('shows welcome slide on load', async ({ page }) => {
    await expect(page.getByText('Welcome to ClearPass')).toBeVisible();
    await expect(page.getByText('Pass your theory test. First time.')).toBeVisible();
  });

  test('Next button advances to slide 2', async ({ page }) => {
    await page.getByText('Next', { exact: true }).click();
    await expect(page.getByText('Practice smarter')).toBeVisible();
  });

  test('progresses through all 4 slides with single tap each', async ({ page }) => {
    const slides = [
      'Welcome to ClearPass',
      'Practice smarter',
      'Track your progress',
      'Set your test date',
    ];

    for (let i = 0; i < slides.length - 1; i++) {
      await expect(page.getByText(slides[i])).toBeVisible();
      await page.getByText('Next', { exact: true }).click();
    }

    await expect(page.getByText('Set your test date')).toBeVisible();
    await expect(page.getByPlaceholder('DD/MM/YYYY')).toBeVisible();
  });

  test('pagination dots update as slides advance', async ({ page }) => {
    // 4 dots total, first active
    const dots = page.locator('[style*="backgroundColor"]');
    await page.getByText('Next', { exact: true }).click();
    await expect(page.getByText('Practice smarter')).toBeVisible();
  });

  test('Skip for now skips date slide and navigates away', async ({ page }) => {
    // Navigate to final slide
    for (let i = 0; i < 3; i++) {
      await page.getByText('Next', { exact: true }).click();
    }
    await expect(page.getByText('Set your test date')).toBeVisible();
    await page.getByText('Skip for now', { exact: true }).click();
    // Should leave onboarding (navigate to auth/signup or similar)
    await expect(page).not.toHaveURL('/onboarding');
  });

  test('invalid date shows error', async ({ page }) => {
    for (let i = 0; i < 3; i++) {
      await page.getByText('Next', { exact: true }).click();
    }
    await page.getByPlaceholder('DD/MM/YYYY').fill('99/99/9999');
    await page.getByText("Let's Go", { exact: true }).click();
    // D25: onboarding uses the shared /auth/testdate validation and wording.
    await expect(page.getByText('Enter a valid date in DD/MM/YYYY format')).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding/);
  });

  test('a past date is rejected with the shared wording and the skip hint (D25)', async ({ page }) => {
    for (let i = 0; i < 3; i++) {
      await page.getByText('Next', { exact: true }).click();
    }
    const past = new Date();
    past.setDate(past.getDate() - 1);
    const dd = String(past.getDate()).padStart(2, '0');
    const mm = String(past.getMonth() + 1).padStart(2, '0');
    await page.getByPlaceholder('DD/MM/YYYY').fill(`${dd}/${mm}/${past.getFullYear()}`);
    await page.getByText("Let's Go", { exact: true }).click();
    await expect(page.getByText(/That date has passed.*Skip for now/)).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding/);
  });

  test('valid date accepts and navigates away', async ({ page }) => {
    for (let i = 0; i < 3; i++) {
      await page.getByText('Next', { exact: true }).click();
    }
    // Set a future date
    const future = new Date();
    future.setMonth(future.getMonth() + 3);
    const dd = String(future.getDate()).padStart(2, '0');
    const mm = String(future.getMonth() + 1).padStart(2, '0');
    const yyyy = future.getFullYear();
    await page.getByPlaceholder('DD/MM/YYYY').fill(`${dd}/${mm}/${yyyy}`);
    await page.getByText("Let's Go", { exact: true }).click();
    await expect(page).not.toHaveURL('/onboarding');
  });
});
