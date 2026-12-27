export function normalizeHandle(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase();
}

export function validateAccount(evidence, expectedHandle) {
  const handle = normalizeHandle(evidence.profileHandle);
  const switcherHandles = (evidence.switcherHandles || []).map(normalizeHandle);
  if (!handle || !switcherHandles.includes(handle)) throw new Error('Signed-in X account could not be verified from profile navigation and account switcher; bookmarks blocked.');
  if (expectedHandle && handle !== normalizeHandle(expectedHandle)) throw new Error(`X account mismatch: expected @${normalizeHandle(expectedHandle)}, observed @${handle}; bookmarks blocked.`);
  return { handle, verifiedAt: new Date().toISOString(), evidence: 'own_profile_navigation_and_account_switcher' };
}

export async function verifySignedInAccount(page, expectedHandle) {
  const evidence = await page.evaluate(() => {
    const href = document.querySelector('[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href') || '';
    const profileHandle = /^\/([A-Za-z0-9_]{1,15})\/?$/.exec(href)?.[1] || '';
    const text = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')?.innerText || '';
    return { profileHandle, switcherHandles: [...text.matchAll(/@([A-Za-z0-9_]{1,15})/g)].map(m => m[1]) };
  });
  return validateAccount(evidence, expectedHandle);
}

export async function selectBookmarksTab(page) {
  const url = new URL(page.url());
  if (url.origin !== 'https://x.com') throw new Error('Unexpected bookmarks origin; read blocked.');
  if (/^\/i\/bookmarks\/?$/.test(url.pathname)) return;
  if (!/^\/i\/history(?:\/|$)/.test(url.pathname)) throw new Error('Unexpected bookmarks redirect; read blocked.');
  const tab = page.getByRole('tab', { name: /^Bookmarks$/i });
  if (await tab.count() !== 1) throw new Error('X History redirected target requires an unambiguous Bookmarks tab; read blocked.');
  await tab.click();
  await page.waitForTimeout(2000);
  if (await tab.getAttribute('aria-selected') !== 'true') throw new Error('Bookmarks tab selection could not be verified; read blocked.');
}
