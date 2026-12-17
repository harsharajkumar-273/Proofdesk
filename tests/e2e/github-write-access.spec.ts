import { expect, test, type Page } from '@playwright/test';

// Read-only-first permissions, in a real browser against the production build.
//
// Sign-in asks GitHub for no scopes at all. Everything except pushing happens in
// the workspace clone, so the editor has to stay fully usable in that state and
// the one action that cannot work has to explain itself instead of failing with
// GitHub's error message.

const backendUrl = process.env.PLAYWRIGHT_BACKEND_URL || 'http://127.0.0.1:4002';

const demoRepo = {
  owner: 'demo',
  name: 'course-demo',
  fullName: 'demo/course-demo',
  defaultBranch: 'main',
};

const fakePyodide = `
window.loadPyodide = async () => ({
  runPython: (code) => (code.includes('pretext_to_html(') ? '<h1>Draft preview works</h1>' : ''),
  globals: { get: () => undefined, set: () => undefined },
});
`;

/**
 * Opens the editor on a *read-only* GitHub grant. Local test sessions are
 * forced to write-capable, so the access level is served by a stub instead.
 */
const openReadOnlyEditor = async (page: Page) => {
  await page.route('**/pyodide.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: fakePyodide }),
  );
  await page.route(`${backendUrl}/auth/session`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      // The app talks to the backend cross-origin with credentials, so a mocked
      // response has to carry the CORS headers the real server would send —
      // otherwise the browser blocks it and the app reports a connection error.
      headers: {
        'access-control-allow-origin': route.request().headers()['origin'] || '*',
        'access-control-allow-credentials': 'true',
      },
      body: JSON.stringify({
        authenticated: true,
        mode: 'local-test',
        user: { login: 'local-tester', name: 'Local Test User' },
        scopes: [],
        canWriteToRepos: false,
      }),
    }),
  );

  await page.addInitScript((repo) => {
    (window as Window & { __MRA_TEST__?: boolean }).__MRA_TEST__ = true;
    window.localStorage.setItem('proofdesk_tour_v1', '1');
    window.sessionStorage.setItem('selectedRepo', JSON.stringify(repo));
  }, demoRepo);

  const response = await page.context().request.post(`${backendUrl}/auth/test-session`, {
    data: {
      accessToken: 'local-test',
      mode: 'local-test',
      user: { login: 'local-tester', name: 'Local Test User' },
    },
  });
  expect(response.ok()).toBeTruthy();

  await page.goto('/editor');
};

test.describe('read-only GitHub grants', () => {
  test('Push asks for write access instead of failing, and returns to the editor', async ({ page }) => {
    test.setTimeout(90_000);
    await openReadOnlyEditor(page);

    // The repository still opens: reading is all a read-only grant needs.
    await expect(page.locator('[data-file-path="course.xml"]')).toBeVisible({ timeout: 45_000 });

    await page.getByTitle('Save to GitHub').click();

    const push = page.getByRole('button', { name: /asks github for write access first/i });
    await expect(push).toBeVisible({ timeout: 20_000 });
    await push.click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Pushing needs write access');
    // The trade has to be stated, not just consented to.
    await expect(dialog).toContainText('read-only');

    // Anything but Cancel leaves the app; keep the author here instead.
    await dialog.getByRole('button', { name: 'Keep working offline' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/editor/);

    // Accepting sends them to GitHub with the *upgrade* tier and a way back.
    let authorizeUrl = '';
    await page.route('**/auth/github**', (route) => {
      authorizeUrl = route.request().url();
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>GitHub</p>' });
    });

    await push.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Ask GitHub for write access' }).click();

    await expect.poll(() => authorizeUrl).toContain('/auth/github');
    expect(authorizeUrl).toContain('access=public');
    expect(decodeURIComponent(authorizeUrl)).toContain('returnTo=/editor');
  });

  test('pane text is large enough to read', async ({ page }) => {
    test.setTimeout(90_000);
    await openReadOnlyEditor(page);
    await expect(page.locator('[data-file-path="course.xml"]')).toBeVisible({ timeout: 45_000 });

    await page.getByTitle('Problems').click();

    const pane = page.getByTestId('problems-pane');
    await expect(pane).toBeVisible({ timeout: 20_000 });

    // 10px labels and 11px explanations were the smallest text in the app, in a
    // tool whose audit pane reports exactly that class of defect. Reading text
    // now starts at 12px and labels at 11px.
    const sizes = await pane.evaluate((element) =>
      Array.from(element.querySelectorAll('*'))
        .filter((node) => node.textContent?.trim().length)
        .map((node) => parseFloat(getComputedStyle(node).fontSize)),
    );
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11);
  });
});
