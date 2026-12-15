import { expect, test, type Locator, type Page } from '@playwright/test';

const viewports = [
  { width: 375, label: 'mobile' },
  { width: 1280, label: 'desktop' },
];

async function observeExecutionCalls(
  page: Page,
  appOrigin: string,
): Promise<{ executionCalls: unknown[]; traceResponses: number[] }> {
  const executionCalls: unknown[] = [];
  const traceResponses: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === appOrigin && url.pathname === '/__test__/mock-executions') {
      expect(request.method()).toBe('POST');
      executionCalls.push(request.postDataJSON());
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === appOrigin && url.pathname === '/__test__/mock-executions') {
      traceResponses.push(response.status());
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      await route.abort();
      return;
    }

    await route.continue();
  });
  return { executionCalls, traceResponses };
}

async function focusWithTab(page: Page, target: Locator): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Target was not reachable by keyboard Tab navigation.');
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.getByRole('main').evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(dimensions.document, 'document horizontal overflow').toBeLessThanOrEqual(
    dimensions.viewport,
  );
  expect(dimensions.body, 'body horizontal overflow').toBeLessThanOrEqual(dimensions.viewport);
}

async function startScenarioByKeyboard(
  page: Page,
  scenario: 'completion' | 'rejection' | 'timeout-recovery',
): Promise<void> {
  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  await page.keyboard.press('Tab');
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();

  const scenarioSelect = page.getByRole('combobox', { name: 'Demo scenario' });
  await focusWithTab(page, scenarioSelect);
  if (scenario === 'rejection') {
    await page.keyboard.press('ArrowDown');
  }
  await expect(scenarioSelect).toHaveValue(scenario);

  await page.keyboard.press('Tab');
  const runScenario = page.getByRole('button', { name: 'Run demo scenario' });
  await expect(runScenario).toBeFocused();
  await page.keyboard.press('Enter');

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(transcript).toContainText('Transcript received');
  await expect(workflow).toContainText('Plan ready');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'Awaiting approval',
  );
  await assertNoHorizontalOverflow(page);
}

async function openApprovalDialogByKeyboard(page: Page): Promise<{
  dialog: Locator;
  reviewButton: Locator;
  rejectButton: Locator;
  approveButton: Locator;
  closeButton: Locator;
}> {
  const approval = page.getByRole('region', { name: 'Tool approval' });
  const rejectButton = approval.getByRole('button', { name: /Reject action/ });
  const approveButton = approval.getByRole('button', { name: /Approve action/ });
  const reviewButton = approval.getByRole('button', { name: /Review .* request/ });

  await focusWithTab(page, reviewButton);
  await expect(reviewButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rejectButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(approveButton).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(reviewButton).toBeFocused();
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
  const closeButton = dialog.getByRole('button', { name: 'Close review' });
  await expect(dialog.getByRole('heading', { name: 'Review tool approval' })).toBeFocused();
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'Approval review opened',
  );
  await assertNoHorizontalOverflow(page);

  await page.keyboard.press('Shift+Tab');
  await expect(closeButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rejectButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(approveButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closeButton).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rejectButton).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(closeButton).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(reviewButton).toBeFocused();

  return { dialog, reviewButton, rejectButton, approveButton, closeButton };
}

async function reopenDialog(page: Page, reviewButton: Locator, dialog: Locator): Promise<void> {
  await expect(reviewButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Review tool approval' })).toBeFocused();
  await page.keyboard.press('Tab');
}

for (const viewport of viewports) {
  test(`completes the normal journey by keyboard at ${viewport.width}px`, async ({ page }) => {
    const appOrigin = 'http://127.0.0.1:4173';
    const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
    await page.setViewportSize({ width: viewport.width, height: 1000 });
    await page.goto(appOrigin);

    await startScenarioByKeyboard(page, 'completion');
    const { dialog, reviewButton, approveButton } = await openApprovalDialogByKeyboard(page);

    await reopenDialog(page, reviewButton, dialog);
    await page.keyboard.press('Tab');
    await expect(approveButton).toBeFocused();
    await page.keyboard.press('Space');

    const workflow = page.getByRole('region', { name: 'Progress' });
    const transcript = page.getByRole('region', { name: 'Conversation transcript' });
    await expect(workflow).toContainText('Action completed');
    await expect(transcript).toContainText('Summary note completed in demo mode.');
    await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
      'execution',
    );
    await expect.poll(() => executionCalls.length).toBe(1);
    expect(traceResponses).toEqual([204]);
    await expect(dialog).toBeVisible();
    await page.getByRole('main').focus();
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(reviewButton).toBeFocused();
    await assertNoHorizontalOverflow(page);
  });

  test(`rejects the request by keyboard at ${viewport.width}px`, async ({ page }) => {
    const appOrigin = 'http://127.0.0.1:4173';
    const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
    await page.setViewportSize({ width: viewport.width, height: 1000 });
    await page.goto(appOrigin);

    await startScenarioByKeyboard(page, 'rejection');
    const { dialog, reviewButton, rejectButton } = await openApprovalDialogByKeyboard(page);

    await reopenDialog(page, reviewButton, dialog);
    await expect(rejectButton).toBeFocused();
    await page.keyboard.press('Enter');

    const approval = page.getByRole('region', { name: 'Tool approval' });
    await expect(approval).toContainText('Rejected. No action was taken.');
    await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
      'Rejected',
    );
    await expect(page.getByRole('region', { name: 'Progress' })).toContainText('Rejected');
    await expect(page.getByRole('region', { name: 'Mock execution log' })).toContainText(
      'Executions: 0',
    );
    await expect.poll(() => executionCalls.length).toBe(0);
    expect(traceResponses).toEqual([]);
    await assertNoHorizontalOverflow(page);
  });

  test(`recovers from timeout by keyboard at ${viewport.width}px`, async ({ page }) => {
    const appOrigin = 'http://127.0.0.1:4175';
    const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
    await page.setViewportSize({ width: viewport.width, height: 1000 });
    await page.goto(appOrigin);

    await startScenarioByKeyboard(page, 'timeout-recovery');
    const { dialog, reviewButton, approveButton } = await openApprovalDialogByKeyboard(page);

    await reopenDialog(page, reviewButton, dialog);
    await page.keyboard.press('Tab');
    await expect(approveButton).toBeFocused();
    await page.keyboard.press('Space');

    const alert = page.getByRole('alert', { name: 'Application errors' });
    await expect(alert).toContainText('Approval decision timed out');
    const retryButton = dialog.getByRole('button', { name: 'Retry' });
    await expect(retryButton).toBeEnabled();
    await focusWithTab(page, retryButton);
    await expect(retryButton).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('region', { name: 'Progress' })).toContainText(
      'Action completed',
    );
    await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
      'execution',
    );
    await expect.poll(() => executionCalls.length).toBe(1);
    expect(traceResponses).toEqual([204]);
    await assertNoHorizontalOverflow(page);
  });
}
