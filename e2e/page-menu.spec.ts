import { expect, test, type Worker } from '@playwright/test';
import { BASE_URL, launchWithExtension, seedSettings } from './support';

const MENU_PAGE = 'llmt-translate-page';

/**
 * Chrome has no getter for context-menu titles and Playwright cannot open the
 * native menu, so wrap contextMenus.update in the service worker and record the
 * last title written to the page item.
 */
async function recordPageMenuTitle(worker: Worker): Promise<void> {
  await worker.evaluate((id) => {
    const g = globalThis as unknown as { __pageMenuTitles?: string[] };
    g.__pageMenuTitles = [];
    const original = chrome.contextMenus.update.bind(chrome.contextMenus);
    chrome.contextMenus.update = ((menuId: string | number, props: { title?: string }) => {
      if (menuId === id && props.title !== undefined) g.__pageMenuTitles?.push(props.title);
      return original(menuId, props);
    }) as typeof chrome.contextMenus.update;
  }, MENU_PAGE);
}

/** Every title written to the page item so far, oldest first. */
function pageMenuTitles(worker: Worker): Promise<string[]> {
  return worker.evaluate(
    () => (globalThis as unknown as { __pageMenuTitles?: string[] }).__pageMenuTitles ?? [],
  );
}

async function pageMenuTitle(worker: Worker): Promise<string | undefined> {
  return (await pageMenuTitles(worker)).at(-1);
}

async function translateFocusedTab(worker: Worker): Promise<void> {
  // Same message the context-menu click handler sends to the tab.
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id != null) await chrome.tabs.sendMessage(tab.id, { type: 'translate-page' });
  });
}

test('page context-menu label resets to "Translate this page" after a reload', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const [worker] = ext.context.serviceWorkers();
    await recordPageMenuTitle(worker);

    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/article.html`);
    await page.bringToFront();

    await translateFocusedTab(worker);
    await expect(page.locator('[data-llmt]').first()).toContainText('[[MT]]');
    await expect.poll(() => pageMenuTitle(worker)).toBe('Restore original');

    await page.reload();
    await expect(page.locator('#p1')).toBeVisible();
    await expect(page.locator('[data-llmt]')).toHaveCount(0);
    await expect.poll(() => pageMenuTitle(worker)).toBe('Translate this page');
  } finally {
    await ext.context.close();
  }
});

test('a load in a background window leaves the focused page menu alone', async () => {
  const ext = await launchWithExtension();
  try {
    await seedSettings(ext);
    const [worker] = ext.context.serviceWorkers();
    await recordPageMenuTitle(worker);

    const page = await ext.context.newPage();
    await page.goto(`${BASE_URL}/fixtures/article.html`);
    await page.bringToFront();
    await translateFocusedTab(worker);
    await expect(page.locator('[data-llmt]').first()).toContainText('[[MT]]');
    await expect.poll(() => pageMenuTitle(worker)).toBe('Restore original');
    const before = (await pageMenuTitles(worker)).length;

    // Its active tab is active in its own window but that window is not focused.
    const background = ext.context.waitForEvent('page');
    await worker.evaluate(async (url) => {
      await chrome.windows.create({ url, focused: false });
    }, `${BASE_URL}/fixtures/article.html?bg`);
    await (await background).waitForLoadState('load');

    const after = (await pageMenuTitles(worker)).slice(before);
    expect(after).not.toContain('Translate this page');
    expect(await pageMenuTitle(worker)).toBe('Restore original');
  } finally {
    await ext.context.close();
  }
});
