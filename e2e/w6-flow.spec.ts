import { expect, test } from '@playwright/test';

test('backend mock completes the W6 stream, approval preview, and privacy flow', async ({
  page,
}) => {
  const appOrigin = 'http://127.0.0.1:4173';
  const externalRequests: string[] = [];
  const apiRequests: string[] = [];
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

  await expect(page.getByLabel('Application mode')).toContainText(
    'DEMO MODE: simulated data, not real backend enforcement',
  );

  await page.getByRole('button', { name: 'New session' }).first().click();
  const screenContext = page.getByRole('switch', { name: 'Screen context (simulated)' });
  await expect(page.getByRole('region', { name: 'Context & Sources' })).toContainText(
    'Simulated, not real backend enforcement',
  );
  await expect(screenContext).not.toBeChecked();

  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('region', { name: 'Demo API' })).toContainText('Success');

  const connectionStatus = page.getByLabel('Session connection status');
  await expect(connectionStatus).toContainText('Reconnected');

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  await expect(transcript).toContainText('Help me plan a focused product design review.');
  await expect(transcript).toContainText('Workflow complete. Agenda ready to review.');

  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(workflow.getByRole('listitem')).toHaveCount(3);
  for (const step of await workflow.getByRole('listitem').all()) {
    await expect(step).toHaveClass(/workflow-step-succeeded/);
  }
  await expect(workflow.getByText('Understand request')).toHaveCount(1);

  // Run rejection scenario via the visible demo selector using the unified ApprovalDecisionDialog
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('rejection');
  const executionLog = page.getByRole('region', { name: 'Mock execution log' });
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await page.getByRole('button', { name: 'Run demo scenario' }).click();
  const approvalPanel = page.getByRole('region', { name: 'Tool approval' });
  await expect(approvalPanel).toContainText('Approval requested');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'delete_archived_notes: Awaiting approval',
  );
  await expect(approvalPanel).toContainText(
    'DEMO MODE: simulated data, not real backend enforcement',
  );
  await page.getByRole('button', { name: /Reject action/ }).click();
  await expect(approvalPanel).toContainText('Rejected. No action was taken.');
  await expect(workflow).toContainText('Rejected');
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(0);
  await page.getByRole('button', { name: 'Start a new request' }).click();

  // Run completion scenario via the unified mock adapter and verify Approve -> Action completed
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('completion');
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await page.getByRole('button', { name: 'Run demo scenario' }).click();
  await expect(approvalPanel).toContainText('Approval requested');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'save_note: Awaiting approval',
  );
  await page.getByRole('button', { name: /Approve action/ }).click();
  await expect(workflow).toContainText('Action completed');
  await expect(transcript).toContainText('Summary note completed in demo mode.');
  await expect(executionLog.getByText('Executions: 1')).toBeVisible();
  await expect(executionLog.getByRole('listitem')).toContainText(
    'Action ID: mock-action-demo-session-completion-2',
  );
  await expect(executionLog.getByRole('listitem')).toContainText('Request key: req-approval-');
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(executionCalls[0]).toMatchObject({
    callCount: 1,
    actionId: 'mock-action-demo-session-completion-2',
    idempotencyKey: expect.stringMatching(/^req-approval-/),
  });

  // Timeout occurs after approval; explicit same-key Retry completes the action.
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption('timeout-recovery');
  await expect(executionLog.getByText('Executions: 0')).toBeVisible();
  await page.getByRole('button', { name: 'Run demo scenario' }).click();
  await expect(approvalPanel).toContainText('Approval requested');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'save_note: Awaiting approval',
  );
  await page.getByRole('button', { name: /Approve action/ }).click();
  const timeoutAlert = approvalPanel.locator('.approval-backend-error');
  await expect(timeoutAlert).toBeVisible();
  await expect(timeoutAlert.getByRole('button', { name: 'Retry' })).toBeEnabled();
  await expect(page.getByRole('alert', { name: 'Application errors' })).toContainText(
    'Approval decision timed out',
  );
  await expect.poll(() => executionCalls.length).toBe(1);
  await timeoutAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Retrying…')).toBeVisible();
  await expect(workflow).toContainText('Action completed');
  await expect(transcript).toContainText(
    'Recovery summary note completed in demo mode after retry.',
  );
  await expect(executionLog.getByText('Executions: 1')).toBeVisible();
  await expect(executionLog.getByRole('listitem')).toContainText(
    'Action ID: mock-action-demo-session-timeout-recovery-2',
  );
  await expect(executionLog.getByRole('listitem')).toContainText('Request key: req-approval-');
  await expect.poll(() => executionCalls.length).toBe(2);
  expect(executionCalls[1]).toMatchObject({
    callCount: 1,
    actionId: 'mock-action-demo-session-timeout-recovery-2',
    idempotencyKey: expect.stringMatching(/^req-approval-/),
  });
  expect(traceResponses).toEqual([204, 204]);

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

test('keeps transcript and approval usable at narrow widths and 200% zoom', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== appOrigin) {
      await route.abort();
      return;
    }
    await route.continue();
  });

  const widths = [
    { width: 320, label: '320px mobile' },
    { width: 375, label: '375px mobile' },
    { width: 768, label: '768px tablet' },
    { width: 1280, label: '1280px desktop' },
    { width: 640, label: '200% zoom equivalent' },
  ];

  for (const { width, label } of widths) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    await expect(page.getByLabel('Application mode')).toContainText(
      'DEMO MODE: simulated data, not real backend enforcement',
    );
    await page.getByRole('button', { name: 'Run demo scenario' }).click();

    const transcript = page.getByRole('region', { name: 'Conversation transcript' });
    const workflow = page.getByRole('region', { name: 'Progress' });
    const approval = page.getByRole('region', { name: 'Tool approval' });
    await expect(transcript).toContainText('Transcript received');
    await expect(workflow).toBeVisible();
    await expect(approval).toContainText('Risk level:');

    const longTranscript = `Transcript-${'unbroken-word-'.repeat(30)}`;
    const transcriptParagraph = transcript.locator('.transcript-content p').first();
    await transcriptParagraph.evaluate((element, text) => {
      element.textContent = text;
    }, longTranscript);
    await expect(transcriptParagraph).toContainText(longTranscript);
    const transcriptMetrics = await transcriptParagraph.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        height: element.clientHeight,
        scrollHeight: element.scrollHeight,
        lineHeight: Number.parseFloat(style.lineHeight),
      };
    });
    expect(transcriptMetrics.scrollWidth, `${label} transcript overflow`).toBeLessThanOrEqual(
      transcriptMetrics.clientWidth + 1,
    );
    expect(transcriptMetrics.height, `${label} transcript wraps`).toBeGreaterThan(
      transcriptMetrics.lineHeight,
    );
    expect(transcriptMetrics.scrollHeight, `${label} transcript is not clipped`).toBeLessThanOrEqual(
      transcriptMetrics.height + 1,
    );

    const operationDetails = approval.locator('.approval-dialog-details p').first();
    const longOperationName = `Operation-${'long_name_without_spaces_'.repeat(12)}`;
    await operationDetails.evaluate((element, text) => {
      element.textContent = `Operation summary: ${text}`;
    }, longOperationName);
    await expect(operationDetails).toContainText(longOperationName);
    await page.getByRole('button', { name: /Review .* request/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
    await expect(dialog).toBeVisible();
    const dialogOperation = dialog.locator('.approval-dialog-details p').first();
    await dialogOperation.evaluate((element, text) => {
      element.textContent = `Action: ${text}`;
    }, longOperationName);
    const dialogMetrics = await dialogOperation.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
    expect(dialogMetrics.scrollWidth, `${label} operation overflow`).toBeLessThanOrEqual(
      dialogMetrics.clientWidth + 1,
    );
    expect(dialogMetrics.height, `${label} operation wraps`).toBeGreaterThan(20);
    expect(dialogMetrics.scrollHeight, `${label} operation is not clipped`).toBeLessThanOrEqual(
      dialogMetrics.height + 1,
    );
    await expect(dialog.getByRole('button', { name: /Approve action/ })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: /Reject action/ })).toBeEnabled();

    const targetSizes = await page
      .locator(
        'button, a[href], input:not([type="checkbox"]), select, textarea, summary, .context-switch',
      )
      .evaluateAll((elements) =>
        elements
          .map((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
              name:
                element.getAttribute('aria-label') ||
                element.textContent?.trim() ||
                element.tagName.toLowerCase(),
              width: rect.width,
              height: rect.height,
              visible:
                rect.width > 0 &&
                rect.height > 0 &&
                style.visibility !== 'hidden' &&
                style.display !== 'none',
            };
          })
          .filter((target) => target.visible),
      );
    for (const target of targetSizes) {
      expect(target.width, `${label} target width: ${target.name}`).toBeGreaterThanOrEqual(24);
      expect(target.height, `${label} target height: ${target.name}`).toBeGreaterThanOrEqual(24);
    }

    if (width <= 640) {
      for (const target of [
        dialog.getByRole('button', { name: /Approve action/ }),
        dialog.getByRole('button', { name: /Reject action/ }),
      ]) {
        const bounds = await target.boundingBox();
        if (!bounds) throw new Error(`${label} approval control is not measurable.`);
        expect(bounds.width, `${label} preferred target width`).toBeGreaterThanOrEqual(44);
        expect(bounds.height, `${label} preferred target height`).toBeGreaterThanOrEqual(44);
      }
    }

    const dimensions = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }));
    expect(dimensions.documentWidth, `${label} document width`).toBeLessThanOrEqual(
      dimensions.viewportWidth,
    );
    expect(dimensions.bodyWidth, `${label} body width`).toBeLessThanOrEqual(
      dimensions.viewportWidth,
    );

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  }
});

test('live backend failure shows explicit choices without presenting mock success', async ({
  page,
}) => {
  const liveOrigin = 'http://127.0.0.1:4174';
  const apiRequests: string[] = [];
  const externalRequests: string[] = [];

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== liveOrigin) {
      externalRequests.push(url.origin);
      await route.abort();
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      apiRequests.push(`${route.request().method()} ${url.pathname}`);
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Backend failure fixture.',
            message_safe_for_user: 'The test backend is unavailable.',
          },
        }),
      });
      return;
    }

    await route.continue();
  });

  await page.goto(liveOrigin);
  await expect(page.getByLabel('Application mode')).toContainText('LIVE');
  await page.getByRole('button', { name: 'New session' }).first().click();

  const failureAlert = page.getByRole('region', { name: 'Demo API' }).locator(
    '.live-backend-failure-api',
  );
  await expect(failureAlert).toContainText('HTTP error');
  await expect(failureAlert).toContainText('The test backend is unavailable.');
  await expect(page.getByRole('alert', { name: 'Application errors' })).toContainText(
    'Couldn’t create session. HTTP 503 error.',
  );
  await expect(failureAlert.getByRole('button', { name: 'Retry live connection' })).toBeVisible();
  await expect(failureAlert.getByRole('button', { name: 'Switch to demo mode' })).toBeVisible();

  await expect(page.getByLabel('Application mode')).toContainText('LIVE');
  await expect(
    page.getByText('DEMO MODE: simulated data, not real backend enforcement'),
  ).toHaveCount(0);
  await expect(page.getByText('Success', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Plan ready', { exact: false })).toHaveCount(0);
  await expect(page.getByText('Approval requested', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Action completed', { exact: true })).toHaveCount(0);

  await failureAlert.getByRole('button', { name: 'Switch to demo mode' }).click();
  await expect(page.getByLabel('Application mode')).toContainText(
    'DEMO MODE: simulated data, not real backend enforcement',
  );
  expect(apiRequests).toEqual(['POST /api/v1/sessions']);
  expect(externalRequests).toEqual([]);
});
