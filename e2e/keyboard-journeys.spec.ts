import { expect, test, type Locator, type Page } from '@playwright/test';

async function observeExecutionCalls(page: Page, appOrigin: string) {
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

async function focusWithTab(page: Page, target: Locator) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Target was not reachable by keyboard Tab navigation.');
}

async function expectVisibleKeyboardFocus(target: Locator) {
  await expect(target).toBeVisible();
  await expect(target).toBeFocused();
  await expect
    .poll(() => target.evaluate((element) => element.matches(':focus-visible')))
    .toBe(true);
  await expect
    .poll(() => target.evaluate((element) => getComputedStyle(element).outlineStyle))
    .toBe('solid');
  await expect
    .poll(() => target.evaluate((element) => getComputedStyle(element).outlineWidth))
    .toBe('3px');
  await expect
    .poll(() => target.evaluate((element) => getComputedStyle(element).boxShadow))
    .toContain('rgb(81, 71, 184)');
}

function contrastRatio(foreground: string, background: string) {
  const luminance = (color: string) => {
    const values = color.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number);
    if (!values || values.length !== 3) throw new Error(`Unexpected computed color: ${color}`);
    const [red, green, blue] = values.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (first, second) => second - first,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

test('skip link and screen-context switch have visible keyboard focus', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  await observeExecutionCalls(page, appOrigin);
  await page.goto(appOrigin);

  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  await focusWithTab(page, skipLink);
  await expectVisibleKeyboardFocus(skipLink);
  await page.keyboard.press('Enter');

  const main = page.getByRole('main');
  await expect(main).toBeFocused();
  await expect
    .poll(() => main.evaluate((element) => getComputedStyle(element).outlineStyle))
    .toBe('solid');
  await expect
    .poll(() => main.evaluate((element) => getComputedStyle(element).outlineWidth))
    .toBe('3px');

  const newSessionButton = page.getByRole('button', { name: 'New session' }).first();
  await focusWithTab(page, newSessionButton);
  await expectVisibleKeyboardFocus(newSessionButton);
  await page.keyboard.press('Enter');

  const startSessionButton = page.getByRole('button', { name: 'Start session' });
  await expect(startSessionButton).toBeEnabled();
  await focusWithTab(page, startSessionButton);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Session status')).toContainText('Active');

  const screenSwitch = page.getByRole('switch', { name: 'Screen context (simulated)' });
  await expect(screenSwitch).toBeVisible();
  await focusWithTab(page, screenSwitch);
  await expect(screenSwitch).toBeFocused();
  const switchTrack = screenSwitch.locator('xpath=following-sibling::span[1]');
  await expect
    .poll(() => switchTrack.evaluate((element) => getComputedStyle(element).outlineStyle))
    .toBe('solid');
  await expect
    .poll(() => switchTrack.evaluate((element) => getComputedStyle(element).boxShadow))
    .toContain('rgb(81, 71, 184)');
  await page.keyboard.press('Space');
  await expect(screenSwitch).toBeChecked();
  await page.keyboard.press('Space');
  await expect(screenSwitch).not.toBeChecked();
});

async function startDemoScenario(page: Page) {
  const runScenario = page.getByRole('button', { name: 'Run demo scenario' });
  await focusWithTab(page, runScenario);
  await expectVisibleKeyboardFocus(runScenario);
  await page.keyboard.press('Enter');

  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const workflow = page.getByRole('region', { name: 'Progress' });
  await expect(transcript).toContainText('Transcript received');
  await expect(workflow).toContainText('Plan ready');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'Awaiting approval',
  );
  return { transcript, workflow };
}

test('Tab leaves the selected demo scenario unchanged and advances focus', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  await page.goto(appOrigin);

  const scenarioSelect = page.getByRole('combobox', { name: 'Demo scenario' });
  const runScenario = page.getByRole('button', { name: 'Run demo scenario' });
  await expect(scenarioSelect).toHaveValue('completion');

  await focusWithTab(page, scenarioSelect);
  await page.keyboard.press('Tab');

  await expect(runScenario).toBeFocused();
  await expect(scenarioSelect).toHaveValue('completion');
});

test('completes the normal journey using keyboard controls only', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
  await page.goto(appOrigin);

  const { transcript, workflow } = await startDemoScenario(page);
  const approveButton = page.getByRole('button', { name: /Approve action/ });
  await focusWithTab(page, approveButton);
  await expectVisibleKeyboardFocus(approveButton);
  await page.keyboard.press('Space');

  await expect(workflow).toContainText('Action completed');
  await expect(transcript).toContainText('Summary note completed in demo mode.');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'execution',
  );
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(executionCalls).toHaveLength(1);
  expect(traceResponses).toEqual([204]);
});

test('rejects a request using keyboard controls only', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4173';
  const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
  await page.goto(appOrigin);

  const { workflow } = await startDemoScenario(page);
  const approval = page.getByRole('region', { name: 'Tool approval' });
  const rejectButton = approval.getByRole('button', { name: /Reject action/ });
  await focusWithTab(page, rejectButton);
  await expectVisibleKeyboardFocus(rejectButton);
  await page.keyboard.press('Enter');

  await expect(approval).toContainText('Rejected. No action was taken.');
  await expect(page.getByRole('status', { name: 'Application updates' })).toContainText(
    'Rejected',
  );
  await expect(workflow).toContainText('Rejected');
  await expect(
    page.getByRole('region', { name: 'Mock execution log' }).getByText('Executions: 0'),
  ).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(0);
  expect(traceResponses).toEqual([]);
});

test('recovers from timeout using keyboard controls only', async ({ page }) => {
  const appOrigin = 'http://127.0.0.1:4175';
  const { executionCalls, traceResponses } = await observeExecutionCalls(page, appOrigin);
  await page.goto(appOrigin);

  const { workflow } = await startDemoScenario(page);
  const approveButton = page.getByRole('button', { name: /Approve action/ });
  await focusWithTab(page, approveButton);
  await expectVisibleKeyboardFocus(approveButton);
  await page.keyboard.press('Space');

  const approval = page.getByRole('region', { name: 'Tool approval' });
  const timeoutAlert = approval.locator('.approval-backend-error');
  await expect(timeoutAlert).toBeVisible();
  await expect(timeoutAlert).toContainText('Mock request timed out. No response was received.');
  await expect(page.getByRole('alert', { name: 'Application errors' })).toContainText(
    'Approval decision timed out',
  );
  await expect(
    page.getByRole('region', { name: 'Mock execution log' }).getByText('Executions: 0'),
  ).toBeVisible();
  await expect.poll(() => executionCalls.length).toBe(0);

  const retryButton = timeoutAlert.getByRole('button', { name: 'Retry' });
  await expect(retryButton).toBeEnabled();
  await focusWithTab(page, retryButton);
  await expectVisibleKeyboardFocus(retryButton);
  await page.keyboard.press('Enter');

  await expect(page.getByRole('button', { name: 'Retry' })).toBeDisabled();
  await expect(workflow).toContainText('Action completed');
  await expect.poll(() => executionCalls.length).toBe(1);
  expect(executionCalls).toHaveLength(1);
  expect(traceResponses).toEqual([204]);
});

test('keeps status and risk contrast, and supports forced colors and reduced motion', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4173');

  const disabledStart = page.getByRole('button', { name: 'Start session' });
  await expect(disabledStart).toBeDisabled();
  const disabledColors = await disabledStart.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      background: style.backgroundColor,
      border: style.borderColor,
      opacity: style.opacity,
    };
  });
  expect(contrastRatio(disabledColors.color, disabledColors.background)).toBeGreaterThanOrEqual(
    4.5,
  );
  expect(contrastRatio(disabledColors.border, disabledColors.background)).toBeGreaterThanOrEqual(
    3,
  );
  expect(disabledColors.opacity).toBe('1');

  await page.getByRole('button', { name: 'Run demo scenario' }).click();
  await expect(page.getByRole('region', { name: 'Tool approval' })).toContainText('Risk level:');
  const contrastTargets = [
    '.mock-mode-banner',
    '.mode-indicator-demo',
    '.session-status',
    '.capture-status-indicator',
    '.live-indicator',
    '.live-voice-status',
    '.api-feedback',
    '.capability-badge',
    '.workflow-step-status',
    '.approval-stage-badge',
    '.approval-dialog-details',
  ];
  for (const selector of contrastTargets) {
    const target = page.locator(selector).first();
    await expect(target).toBeVisible();
    const colors = await target.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        color: style.color,
        background: style.backgroundColor,
        border: style.borderTopColor,
      };
    });
    expect(contrastRatio(colors.color, colors.background), `${selector} text contrast`).toBeGreaterThanOrEqual(
      4.5,
    );
    if (selector !== '.mock-mode-banner') {
      expect(
        contrastRatio(colors.border, colors.background),
        `${selector} component contrast`,
      ).toBeGreaterThanOrEqual(3);
    }
  }

  const riskText = page.locator('.approval-dialog-details p').first();
  const riskContrast = await riskText.evaluate((element) => ({
    color: getComputedStyle(element).color,
    background: getComputedStyle(element.parentElement!).backgroundColor,
  }));
  expect(contrastRatio(riskContrast.color, riskContrast.background)).toBeGreaterThanOrEqual(4.5);

  const screenSwitch = page.getByRole('switch', { name: 'Screen context (simulated)' });
  const switchContrast = await screenSwitch.evaluate((element) => {
    const track = element.nextElementSibling!;
    const row = element.closest('li')!;
    return {
      label: getComputedStyle(element.parentElement!).color,
      rowBackground: getComputedStyle(row).backgroundColor,
      border: getComputedStyle(track).borderTopColor,
      trackBackground: getComputedStyle(track).backgroundColor,
    };
  });
  expect(contrastRatio(switchContrast.label, switchContrast.rowBackground)).toBeGreaterThanOrEqual(
    4.5,
  );
  expect(
    contrastRatio(switchContrast.border, switchContrast.trackBackground),
  ).toBeGreaterThanOrEqual(3);
  await screenSwitch.focus();
  const focusRingColors = await screenSwitch.evaluate((element) => {
    const track = element.nextElementSibling!;
    const row = element.closest('li')!;
    const boxShadow = getComputedStyle(track).boxShadow;
    const ring = boxShadow.match(/rgb\([^)]+\)/)?.[0];
    if (!ring) throw new Error(`Focus ring color was not found: ${boxShadow}`);
    return { ring, background: getComputedStyle(row).backgroundColor };
  });
  expect(contrastRatio(focusRingColors.ring, focusRingColors.background)).toBeGreaterThanOrEqual(
    3,
  );

  await expect(page.locator('.capability-badge svg')).toHaveCount(8);
  await expect(page.locator('.live-voice-status svg')).toHaveCount(1);

  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.goto('http://127.0.0.1:4173');
  await page.keyboard.press('Tab');
  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skipLink).toBeFocused();
  await expect
    .poll(() => skipLink.evaluate((element) => getComputedStyle(element).outlineStyle))
    .toBe('solid');

  const motionStyle = await page.evaluate(() => {
    const spinner = document.createElement('span');
    spinner.className = 'loading-spinner';
    document.body.append(spinner);
    return getComputedStyle(spinner).animationName;
  });
  expect(motionStyle).toBe('none');
  await expect(
    page
      .locator('.mode-indicator-demo')
      .first()
      .evaluate((element) => getComputedStyle(element).forcedColorAdjust),
  ).resolves.toBe('auto');
});
