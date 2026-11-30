import { expect, test } from '@playwright/test';

test('backend mock completes the W6 stream, approval preview, and privacy flow', async ({
  page,
}) => {
  const appOrigin = 'http://127.0.0.1:4173';
  const externalRequests: string[] = [];
  const apiRequests: string[] = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      externalRequests.push(url.origin);
      await route.abort();
      return;
    }
    await route.continue();
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) {
      apiRequests.push(`${request.method()} ${url.pathname}`);
    }
  });

  await page.goto('/');

  await expect(page.getByRole('status', { name: 'Application mode' })).toContainText(
    'BACKEND MOCK',
  );
  await expect(page.getByRole('status', { name: 'Application mode' })).toContainText(
    'Simulated, not real backend enforcement.',
  );
  await page.evaluate(() => {
    const status = document.querySelector('[aria-label="Session connection status"]');
    if (!status) throw new Error('Session connection status is not rendered.');
    const history = [status.getAttribute('data-stream-status')];
    sessionStorage.setItem('session-stream-status-history', JSON.stringify(history));
    new MutationObserver(() => {
      history.push(status.getAttribute('data-stream-status'));
      sessionStorage.setItem('session-stream-status-history', JSON.stringify(history));
    }).observe(status, { attributes: true, attributeFilter: ['data-stream-status'] });
  });
  const screenContext = page.getByRole('switch', { name: 'Screen context (simulated)' });
  await expect(page.getByRole('region', { name: 'Context & Sources' })).toContainText(
    'Simulated, not real backend enforcement',
  );
  await expect(screenContext).not.toBeChecked();

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('region', { name: 'Demo API' })).toContainText('Success');

  const connectionStatus = page.getByRole('status', { name: 'Session connection status' });
  await expect(connectionStatus).toContainText('Reconnected');

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  await expect(transcript).toContainText('Session "Product design review" started.');
  await expect(transcript).toContainText('Help me plan a focused product design review.');
  await expect(transcript).toContainText('Workflow complete. Agenda ready to review.');

  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(workflow.getByRole('listitem')).toHaveCount(3);
  for (const step of await workflow.getByRole('listitem').all()) {
    await expect(step).toHaveClass(/workflow-step-succeeded/);
  }
  await expect(workflow.getByText('Understand request')).toHaveCount(1);
  const streamStatusHistory = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('session-stream-status-history') ?? '[]'),
  );
  expect(streamStatusHistory).toEqual(
    expect.arrayContaining(['offline', 'reconnecting', 'reconnected']),
  );

  const triggerPreview = page.getByRole('button', { name: 'Open mock approval preview' });
  await triggerPreview.click();
  await page.getByRole('button', { name: 'Simulate reject' }).click();
  const approvalResult = page.getByRole('group', { name: 'Mock approval result' });
  await expect(approvalResult).toContainText('Rejection simulated, not real backend enforcement.');
  await expect(approvalResult).toContainText(/no tool was executed/i);
  await expect(approvalResult).toContainText(/no decision was sent/i);
  await expect(triggerPreview).toBeFocused();
  await triggerPreview.click();
  await page.getByRole('button', { name: 'Simulate approve' }).click();
  await expect(approvalResult).toContainText('Approval simulated, not real backend enforcement.');
  await expect(approvalResult).toContainText('No decision was sent; no tool was executed.');
  await expect(triggerPreview).toBeFocused();

  await screenContext.focus();
  await page.keyboard.press('Space');
  await expect(screenContext).toBeChecked();
  await page.keyboard.press('Space');
  await expect(screenContext).not.toBeChecked();
  await expect(page.getByText('Not shared')).toBeVisible();
  await expect(transcript).not.toContainText(/screen context|screen capture|screen contents/i);
  expect(apiRequests).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('keeps the active session layout within phone and desktop viewports', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      await route.abort();
      return;
    }
    await route.continue();
  });

  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    await expect(page.getByRole('status', { name: 'Application mode' })).toContainText(
      'BACKEND MOCK',
    );
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('region', { name: 'Conversation transcript' })).toContainText(
      'Help me plan a focused product design review.',
    );
    await expect(page.getByRole('region', { name: 'Progress' })).toBeVisible();

    const dimensions = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      sessionRight: document
        .querySelector('[aria-label="Co-Pilot session"]')
        ?.getBoundingClientRect().right,
    }));
    expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewportWidth);
    expect(dimensions.sessionRight).toBeLessThanOrEqual(width);
  }
});
