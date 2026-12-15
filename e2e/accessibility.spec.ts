import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];
const appOrigin = 'http://127.0.0.1:4173';

type AccessibilityTestWindow = Window & {
  __a11yFreezeTimers: boolean;
  __a11yRunNextTimer: () => boolean;
};

async function preparePage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const testWindow = window as AccessibilityTestWindow;
    const originalSetTimeout = window.setTimeout.bind(window);
    const originalClearTimeout = window.clearTimeout.bind(window);
    const pendingTimers = new Map<number, () => void>();
    let nextTimerId = 0;

    testWindow.__a11yFreezeTimers = false;
    testWindow.__a11yRunNextTimer = () => {
      const next = pendingTimers.entries().next().value as
        | [number, () => void]
        | undefined;
      if (!next) return false;
      pendingTimers.delete(next[0]);
      next[1]();
      return true;
    };

    window.setTimeout = ((handler, timeout, ...args) => {
      if (
        testWindow.__a11yFreezeTimers &&
        typeof handler === 'function' &&
        (timeout ?? 0) >= 50
      ) {
        const timerId = ++nextTimerId;
        pendingTimers.set(timerId, () => handler(...args));
        return timerId;
      }
      return originalSetTimeout(handler, timeout, ...args);
    }) as typeof window.setTimeout;

    window.clearTimeout = ((timerId) => {
      if (!pendingTimers.delete(timerId ?? 0)) {
        originalClearTimeout(timerId);
      }
    }) as typeof window.clearTimeout;
  });

  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== appOrigin) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto('/');
}

async function scanStage(page: Page, stage: string): Promise<void> {
  await expect
    .poll(() =>
      page.getByRole('main').evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === 'running' &&
              animation.constructor.name === 'CSSTransition',
          ),
      ),
    )
    .toBe(false);
  const results = await new AxeBuilder({ page }).withTags(wcagTags).analyze();
  const violations = results.violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help}\n` +
        `Target: ${node.target.join(', ')}\n${node.failureSummary ?? ''}`,
    ),
  );
  expect(violations, `axe violations at ${stage}`).toEqual([]);
}

async function advanceUntilVisible(page: Page, locator: Locator): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await locator.isVisible()) return;
    const advanced = await page.evaluate(() =>
      (window as AccessibilityTestWindow).__a11yRunNextTimer(),
    );
    expect(advanced, 'expected a pending deterministic demo timer').toBe(true);
  }
  await expect(locator).toBeVisible();
}

async function startTypedRequest(page: Page, scenario: string): Promise<Locator> {
  await page.evaluate(() => {
    (window as AccessibilityTestWindow).__a11yFreezeTimers = false;
  });
  await page.getByRole('combobox', { name: 'Demo scenario' }).selectOption(scenario);
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByRole('button', { name: 'Start session' }).click();
  await page.evaluate(() => {
    (window as AccessibilityTestWindow).__a11yFreezeTimers = true;
  });
  const request = page.getByRole('textbox', { name: 'Text request input' });
  await request.fill('Summarize the planning document and prepare a note.');
  await expect(page.locator('[data-input-stage="typing"]')).toBeVisible();
  await page.evaluate(() => {
    (window as AccessibilityTestWindow).__a11yFreezeTimers = true;
  });
  return request;
}

async function submitRequest(page: Page, request: Locator): Promise<void> {
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(request).toBeEmpty();
}

async function advanceToApproval(page: Page): Promise<void> {
  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const workflow = page.getByRole('region', { name: 'Progress' });
  const approval = page.getByRole('region', { name: 'Tool approval' });

  await advanceUntilVisible(page, transcript.getByText('Transcript received'));
  await expect(transcript).toContainText('Transcript received');
  await advanceUntilVisible(page, workflow.getByText('Processing'));
  await expect(workflow.getByText('Processing…')).toBeVisible();
  await advanceUntilVisible(page, workflow.getByText('Plan ready'));
  await expect(workflow).toContainText('Plan ready');
  await advanceUntilVisible(page, approval.getByText('Approval requested'));
  await expect(approval).toContainText('Approval requested');
}

test('passes axe on each normal journey stage', async ({ page }) => {
  await preparePage(page);
  await scanStage(page, 'idle');

  const request = await startTypedRequest(page, 'completion');
  await scanStage(page, 'typing');
  await submitRequest(page, request);

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const workflow = page.getByRole('region', { name: 'Progress' });
  const approval = page.getByRole('region', { name: 'Tool approval' });

  await advanceUntilVisible(page, transcript.getByText('Transcript received'));
  await scanStage(page, 'transcript received');

  await advanceUntilVisible(page, workflow.getByText('Processing'));
  await scanStage(page, 'processing');

  await advanceUntilVisible(page, workflow.getByText('Plan ready'));
  await scanStage(page, 'plan ready');

  await advanceUntilVisible(page, approval.getByText('Approval requested'));
  await page.getByRole('button', { name: /Review .* request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
  await expect(dialog).toBeVisible();
  await scanStage(page, 'approval open');

  await page.evaluate(() => {
    (window as AccessibilityTestWindow).__a11yFreezeTimers = false;
  });
  await dialog.getByRole('button', { name: /Approve action/ }).click();
  await expect(workflow).toContainText('Action completed');
  await scanStage(page, 'completed');
});

test('passes axe on the rejected journey stage', async ({ page }) => {
  await preparePage(page);
  const request = await startTypedRequest(page, 'rejection');
  await submitRequest(page, request);
  await advanceToApproval(page);

  await page.getByRole('button', { name: /Review .* request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Reject action/ }).click();

  await expect(page.getByRole('region', { name: 'Tool approval' })).toContainText(
    'Rejected. No action was taken.',
  );
  await scanStage(page, 'rejected');
});

test('passes axe on the failed journey stage', async ({ page }) => {
  await preparePage(page);
  const request = await startTypedRequest(page, 'timeout-recovery');
  await submitRequest(page, request);
  await advanceToApproval(page);

  await page.getByRole('button', { name: /Review .* request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Review tool approval' });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    (window as AccessibilityTestWindow).__a11yFreezeTimers = false;
  });
  await dialog.getByRole('button', { name: /Approve action/ }).click();
  await expect(page.getByRole('alert', { name: 'Application errors' })).toContainText(
    'Approval decision timed out',
  );
  await expect(page.getByRole('button', { name: 'Retry' })).toBeEnabled();
  await scanStage(page, 'failed');
});
