import { expect, test, type Page } from '@playwright/test';

// Guards the promises the editor makes about the author's work, in a real
// browser against the production build:
//  - closing a tab with unsaved edits asks first, and Cancel keeps the work
//  - closing a clean tab does not nag
//  - Ctrl/Cmd+S reaches the save flow instead of the browser's save dialog
//  - the phone-width sidebar overlay can be dismissed by Escape and by a tap
//  - none of it throws: the page reports no uncaught errors

const backendUrl = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:4002';

const demoRepo = {
  owner: 'demo',
  name: 'course-demo',
  fullName: 'demo/course-demo',
  defaultBranch: 'main',
};

// Pyodide normally comes from a CDN; a stand-in keeps the draft preview working
// offline, the same way editor-layout.spec.ts does it.
const fakePyodide = `
window.loadPyodide = async () => ({
  runPython: (code) => (code.includes('pretext_to_html(') ? '<h1>Draft preview works</h1>' : ''),
  globals: { get: () => undefined, set: () => undefined },
});
`;

const prepareEditor = async (page: Page) => {
  await page.route('**/pyodide.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: fakePyodide }),
  );
  await page.addInitScript((repo) => {
    (window as Window & { __MRA_TEST__?: boolean }).__MRA_TEST__ = true;
    window.localStorage.setItem('proofdesk_tour_v1', '1');
    window.sessionStorage.setItem('selectedRepo', JSON.stringify(repo));
  }, demoRepo);

  const response = await page.context().request.post(`${backendUrl}/auth/test-session`, {
    data: { accessToken: 'local-test', mode: 'local-test', user: { login: 'local-tester', name: 'Local Test User' } },
  });
  expect(response.ok()).toBeTruthy();

  await page.goto('/editor');
};

const openCourseFile = async (page: Page) => {
  await prepareEditor(page);
  await expect(page.locator('[data-file-path="course.xml"]')).toBeVisible({ timeout: 45_000 });
  await page.locator('[data-file-path="course.xml"]').click();
  await expect(page.locator('[data-tab-path="course.xml"]')).toBeVisible();
  await expect(page.locator('.monaco-editor .view-lines')).toBeVisible({ timeout: 30_000 });
};

/** Types into Monaco and waits for the tab to report unsaved edits. */
const typeIntoEditor = async (page: Page) => {
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.type('x');
  await expect(
    page.locator('[data-tab-path="course.xml"] .bg-indigo-500, [data-tab-path="course.xml"] .bg-amber-500'),
  ).toBeVisible();
};

test.describe('unsaved work is protected', () => {
  test('closing a tab with unsaved edits asks first, and Cancel keeps the work', async ({ page }) => {
    test.setTimeout(90_000);
    await openCourseFile(page);
    await typeIntoEditor(page);

    await page.getByRole('button', { name: 'Close course.xml' }).click();

    // An in-app dialog, not a native confirm the browser can suppress.
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Discard changes to course.xml?');

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-tab-path="course.xml"]')).toBeVisible();

    // And when the author means it, the tab closes.
    await page.getByRole('button', { name: 'Close course.xml' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard and close' }).click();
    await expect(page.locator('[data-tab-path="course.xml"]')).toHaveCount(0);
  });

  test('closing a clean tab does not nag', async ({ page }) => {
    test.setTimeout(90_000);
    await openCourseFile(page);

    await page.getByRole('button', { name: 'Close course.xml' }).click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.locator('[data-tab-path="course.xml"]')).toHaveCount(0);
  });

  test('Ctrl/Cmd+S reaches the save flow instead of the browser save dialog', async ({ page }) => {
    test.setTimeout(90_000);
    await openCourseFile(page);
    await typeIntoEditor(page);

    await page.keyboard.press('ControlOrMeta+s');

    // Save All opens the review sheet rather than the browser's own Save Page.
    await expect(page.getByRole('dialog').first()).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('phone-width sidebar', () => {
  test('opens as an overlay that Escape and a tap both dismiss', async ({ page }) => {
    test.setTimeout(90_000);
    await prepareEditor(page);
    await page.setViewportSize({ width: 390, height: 844 });

    const sidebar = page.locator('aside');
    await expect(sidebar).toHaveCount(0);

    await page.getByRole('button', { name: 'Repository Explorer' }).click();
    await expect(sidebar).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Close sidebar' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(sidebar).toHaveCount(0);

    // The backdrop is a second way out, for a finger.
    await page.getByRole('button', { name: 'Repository Explorer' }).click();
    await expect(sidebar).toHaveCount(1);
    await page.mouse.click(380, 400);
    await expect(sidebar).toHaveCount(0);
  });
});

test.describe('the editor loads without throwing', () => {
  test('no uncaught page errors while opening a file and editing it', async ({ page }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await openCourseFile(page);
    await typeIntoEditor(page);

    expect(pageErrors).toEqual([]);
  });
});
