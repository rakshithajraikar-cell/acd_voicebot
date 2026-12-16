import { expect, test } from '@playwright/test';

test('completes a normal simulated request after explicit approval', async ({ page }) => {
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

  const requestText = 'Summarize the Q4 planning document and save a note.';
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('completion');
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByRole('button', { name: 'Start session' }).click();
  const requestInput = page.getByRole('textbox', { name: 'Text request input' });
  await expect(requestInput).toBeEnabled();
  await requestInput.fill(requestText);
  await page.getByRole('button', { name: 'Send request' }).click();

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  await expect(transcript).toContainText(requestText);
  await expect(transcript).toContainText('Transcript received');
  await expect(transcript.getByText('Simulated', { exact: true }).first()).toBeVisible();

  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(workflow).toContainText('Plan ready');
  await expect(workflow).toContainText('Prepare summary note');
  await expect(workflow).toContainText(
    'Draft structured summary ready for approval.',
  );

  const approval = page.getByRole('region', { name: 'Tool approval' });
  await expect(approval).toContainText('Approval requested');
  await expect(approval).toContainText(
    'Operation summary: Save generated summary to workspace notes',
  );
  await expect(approval).toContainText('Affected resource: workspace/summary-note.md');
  await expect(approval).toContainText('Risk level: B');
  await expect(approval.getByText('Simulated', { exact: true })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'save_note: Awaiting approval',
  );

  await page.getByRole('button', { name: /Approve action/ }).click();
  await expect(workflow).toContainText('save_note execution');
  await expect(workflow).toContainText('Action completed');
  await expect(transcript).toContainText(
    'Summary note completed in demo mode. Simulated, not real backend enforcement.',
  );

  const executionLog = page.getByRole('region', { name: 'Mock execution log' });
  await expect(executionLog.getByText('Executions: 1')).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(traceResponses).toEqual([204]);
  expect(traceResponses).not.toContain(404);
  expect(executionCalls).toHaveLength(1);
  expect(executionCalls[0]).toMatchObject({
    callCount: 1,
    actionId: expect.any(String),
    sessionId: expect.any(String),
    idempotencyKey: expect.stringMatching(/^req-approval-/),
  });
});

test('reports trace unavailable and does not complete when the trace endpoint returns 404', async ({
  page,
}) => {
  const appOrigin = 'http://127.0.0.1:4173';
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      await route.abort();
      return;
    }
    if (url.pathname === '/__test__/mock-executions') {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.continue();
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Run demo scenario' }).click();
  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(page.getByRole('region', { name: 'Tool approval' })).toContainText(
    'Approval requested',
  );
  await page.getByRole('button', { name: /Approve action/ }).click();

  await expect(page.getByRole('region', { name: 'Tool approval' })).toContainText(
    'Trace unavailable: the mock execution could not be recorded (HTTP 404). The action was not marked complete.',
  );
  await expect(workflow).toContainText('Failed');
  await expect(workflow).not.toContainText('Action completed');
  await expect(
    page.getByRole('region', { name: 'Conversation transcript' }),
  ).not.toContainText('Summary note completed');
});
