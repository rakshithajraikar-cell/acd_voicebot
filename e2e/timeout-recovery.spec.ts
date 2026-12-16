import { expect, test } from '@playwright/test';

test('recovers from an approval timeout with one same-key execution', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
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

  await page.goto('/');
  await expect(page.getByLabel('Application mode')).toContainText(
    'DEMO MODE: simulated data, not real backend enforcement',
  );
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('timeout-recovery');
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByRole('button', { name: 'Start session' }).click();

  const requestText = 'Summarize project risks and save a recovery note.';
  await page.getByRole('textbox', { name: 'Text request input' }).fill(requestText);
  await page.getByRole('button', { name: 'Send request' }).click();

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const workflow = page.getByRole('region', { name: 'Progress' });
  const approval = page.getByRole('region', { name: 'Tool approval' });
  const executionLog = page.getByRole('region', { name: 'Mock execution log' });
  await expect(transcript).toContainText(requestText);
  await expect(transcript).toContainText('Transcript received');
  await expect(workflow).toContainText('Plan ready');
  await expect(workflow).toContainText('Prepare recovery summary note');
  await expect(approval).toContainText('Approval requested');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'save_note: Awaiting approval',
  );

  await page.getByRole('button', { name: /Approve action/ }).click();
  const timeoutAlert = approval.locator('.approval-backend-error');
  await expect(timeoutAlert).toBeVisible();
  await expect(timeoutAlert).toContainText('Mock request timed out. No response was received.');
  await expect(page.getByRole('alert', { name: 'Application errors' })).toContainText(
    'Approval decision timed out',
  );

  const retryButton = timeoutAlert.getByRole('button', { name: 'Retry' });
  await expect(retryButton).toBeEnabled();
  const timeoutHeading = timeoutAlert.getByText('Decision request timed out');
  await expect(timeoutHeading).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(retryButton).toBeFocused();

  await expect(transcript).toContainText(requestText);
  await expect(workflow).toContainText('Plan ready');
  await expect(workflow).toContainText('Prepare recovery summary note');
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(0);

  await retryButton.dblclick();
  await expect(page.getByText('Retrying…')).toBeVisible();
  const retryWhileInFlight = page.getByRole('button', { name: 'Retry' });
  await expect(retryWhileInFlight).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await expect(workflow).toContainText('Action completed');
  await expect(transcript).toContainText(
    'Recovery summary note completed in demo mode after retry. Simulated, not real backend enforcement.',
  );

  await expect(executionLog.getByText('Executions: 1')).toBeVisible();
  await expect(executionLog.getByRole('listitem')).toHaveCount(1);
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(traceResponses).toEqual([204]);
  expect(traceResponses).not.toContain(404);
  expect(executionCalls).toHaveLength(1);
  expect(executionCalls[0]).toMatchObject({
    callCount: 1,
    actionId: expect.any(String),
    idempotencyKey: expect.stringMatching(/^req-approval-/),
  });

  await page.reload();
  await expect(page.getByLabel('Application mode')).toContainText(
    'DEMO MODE: simulated data, not real backend enforcement',
  );
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(executionCalls).toHaveLength(1);
});
