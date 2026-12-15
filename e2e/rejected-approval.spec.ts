import { expect, test } from '@playwright/test';

test('rejects a request without executing it and offers a new request', async ({ page }) => {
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
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('rejection');
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByRole('button', { name: 'Start session' }).click();

  const requestText = 'Review archived notes and prepare cleanup.';
  await page.getByRole('textbox', { name: 'Text request input' }).fill(requestText);
  await page.getByRole('button', { name: 'Send request' }).click();

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  await expect(transcript).toContainText(requestText);
  await expect(transcript).toContainText('Transcript received');

  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(workflow).toContainText('Plan ready');
  await expect(workflow).toContainText('Propose cleanup step');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'delete_archived_notes: Awaiting approval',
  );

  const approval = page.getByRole('region', { name: 'Tool approval' });
  await expect(approval).toContainText('Approval requested');
  await expect(approval).toContainText('delete_archived_notes');
  await page.getByRole('button', { name: /Review .* request/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toHaveAttribute('aria-labelledby', 'approval-dialog-title');
  await expect(dialog).toHaveAttribute(
    'aria-describedby',
    'approval-dialog-description approval-dialog-warning',
  );
  await expect(dialog.getByRole('heading', { name: 'Review tool approval' })).toBeFocused();

  const reject = dialog.getByRole('button', { name: /Reject action/ });
  const approve = dialog.getByRole('button', { name: /Approve action/ });
  await expect(reject).toBeEnabled();
  await expect(approve).toBeEnabled();
  const [rejectStyle, approveStyle] = await Promise.all(
    [reject, approve].map((button) =>
      button.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          height: element.getBoundingClientRect().height,
          backgroundColor: style.backgroundColor,
          color: style.color,
        };
      }),
    ),
  );
  expect(rejectStyle.height).toBe(approveStyle.height);
  expect(rejectStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(approveStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(rejectStyle.color).toBe(approveStyle.color);

  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Close review' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(reject).toBeFocused();
  await reject.click();

  await expect(approval).toContainText('Rejected. No action was taken.');
  await expect(workflow).toContainText('Rejected');

  const startNewRequest = page.getByRole('button', { name: 'Start a new request' });
  await expect(startNewRequest).toBeEnabled();
  await expect(approval.getByRole('button', { name: /Approve action/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Execute\b/i })).toHaveCount(0);

  const executionLog = page.getByRole('region', { name: 'Mock execution log' });
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(0);
  expect(traceResponses).not.toContain(404);
  expect(traceResponses).toEqual([]);
});
