/**
 * Workbench theme acceptance using the real navigation and scene-directory fixture.
 * Start an isolated Vite candidate first, then set BASE_URL if it is not port 5290.
 * Optional: PLAYWRIGHT_MODULE, BROWSER_EXECUTABLE, WORKBENCH_THEME_OUT.
 * No production endpoints, data, browser profile, or Cesium rendering are exercised.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const base = (process.env.BASE_URL || 'http://127.0.0.1:5290').replace(/\/$/, '');
const output = resolve(process.env.WORKBENCH_THEME_OUT || 'output/workbench-continuity-20261202');
const report = {
  classification: 'isolated-real-navigation-and-directory-DOM-no-Cesium-rendering',
  startedAt: new Date().toISOString(), base,
  productionDataReadOrModified: false,
  limitations: ['Uses synthetic fixture objects; no real project, GPU, model editing, AR, or deployment acceptance.'],
  checks: [], screenshots: [], pageErrors: [], failedRequests: [], businessRequests: [],
};
const sizes = [
  { width: 3440, height: 1440 },
  { width: 1920, height: 1080 }, { width: 1366, height: 768 },
  { width: 1024, height: 768 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 844, height: 390 },
  { width: 360, height: 800 },
];
let browser, context, page;

async function loadPlaywright() {
  const candidates = process.env.PLAYWRIGHT_MODULE ? [process.env.PLAYWRIGHT_MODULE] : [
    'playwright',
    ...(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES ? [join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES, 'playwright')] : []),
    join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'),
  ];
  for (const candidate of candidates) {
    try { return require(candidate); }
    catch (error) {
      if (error.code === 'ERR_REQUIRE_ESM') return import(isAbsolute(candidate) ? pathToFileURL(candidate).href : candidate);
      if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
    }
  }
  throw new Error('Playwright is unavailable. Set PLAYWRIGHT_MODULE to an installed module; this check does not install packages.');
}

async function saveReport() {
  await writeFile(join(output, 'workbench-theme-report.json'), JSON.stringify(report, null, 2));
}

async function check(name, run) {
  const item = { name, status: 'running' }; report.checks.push(item);
  try { item.evidence = await run(); item.status = 'passed'; console.log('PASS', name); }
  catch (error) {
    item.status = 'failed'; item.error = String(error.stack || error); console.error('FAIL', name, error.message);
    if (page) await screenshot('failure-' + name.replace(/[^a-z0-9-]+/gi, '-')).catch(() => {});
  }
  await saveReport();
}

async function settle() {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

async function screenshot(name) {
  const path = join(output, name + '.png');
  await page.screenshot({ path, animations: 'disabled' });
  report.screenshots.push(path);
}

async function fresh(size) {
  await page.setViewportSize(size);
  await page.goto(base + '/tools/fixtures/function-centers-ui.html', { waitUntil: 'domcontentloaded' });
  await page.locator('.scene-display-panel [data-role="display-count"]').waitFor();
  await settle();
}

async function assertReachable(locator, label) {
  await locator.scrollIntoViewIfNeeded();
  const state = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      rect: r.toJSON(),
      inViewport: r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      receivesPointer: hit === element || element.contains(hit),
      obscuredBy: hit?.tagName + '.' + hit?.className,
    };
  });
  assert(state.inViewport && state.receivesPointer, `${label} is clipped or covered: ${JSON.stringify(state)}`);
  return state;
}

async function openNavigation() {
  if (!(await page.locator('.function-centers').isVisible())) await page.locator('.function-centers-toggle').click();
  await page.locator('.function-centers-search input').waitFor({ state: 'visible' });
}

async function closeDrawer() {
  const toggle = page.locator('.function-centers-toggle');
  if (await toggle.isVisible() && await page.locator('.function-centers').isVisible()) {
    const search = page.locator('.function-centers-search input');
    await search.fill(''); await search.press('Escape');
  }
}

async function runSize(size) {
  const key = `${size.width}x${size.height}`;
  await fresh(size);
  await check(key + ' layout, scene space and dock reachability', async () => {
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      const nav = document.querySelector('.function-centers');
      return {
        viewport: { width: innerWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        header: rect('.app-header'), scene: rect('.viewport'), dock: rect('.sidebar'),
        navigation: rect('.function-centers'), navigationVisible: getComputedStyle(nav).display !== 'none',
        list: rect('.sdp-scroll'),
      };
    });
    const within = r => r.x >= -1 && r.y >= -1 && r.right <= size.width + 1 && r.bottom <= size.height + 1 && r.width > 0 && r.height > 0;
    const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    assert(layout.documentWidth <= size.width && layout.bodyWidth <= size.width, 'Page has horizontal overflow');
    for (const name of ['header', 'scene', 'dock']) assert(within(layout[name]), `${name} lies outside the viewport: ${JSON.stringify(layout[name])}`);
    assert(!overlaps(layout.scene, layout.dock) && !overlaps(layout.header, layout.dock), 'Scene or header is covered by the dock');
    assert(layout.scene.width >= Math.min(240, size.width * .3) && layout.scene.height >= 100, 'The remaining scene cannot support basic interaction');
    if (layout.navigationVisible) {
      assert(within(layout.navigation), 'Desktop navigation is clipped');
      assert(!overlaps(layout.navigation, layout.scene) && !overlaps(layout.navigation, layout.dock), 'Desktop navigation overlaps another workspace');
    }
    await assertReachable(page.locator('[data-fixture-dock="display"]'), 'Scene display tab');
    await assertReachable(page.locator('[data-fixture-dock="editor"]'), 'Parameter editor tab');
    await assertReachable(page.locator('#returnScenePresentation'), 'Prominent presentation return button');
    await page.locator('#returnScenePresentation').click();
    assert((await page.locator('#fixtureStatus').textContent()).includes('展示入口可达'));
    assert.equal(await page.locator('#openSafetyWorkspace,#fixtureField,[data-center-action="field"],[data-center-action="management"]').count(),0,'Removed standalone field workspace entry is present');
    await screenshot('workbench-' + key);
    return layout;
  });

  await check(key + ' navigation search and selection', async () => {
    await openNavigation();
    const search = page.locator('.function-centers-search input');
    await assertReachable(search, 'Navigation search');
    await search.fill('不存在的功能987654');
    assert(await page.locator('.function-centers-empty').isVisible(), 'No-result feedback is missing');
    await search.fill('DWG');
    assert.equal(await page.locator('.function-center-entry:visible').count(), 1, 'Search must leave the matching CAD entry');
    await assertReachable(page.locator('.tab[data-tab="cad"]'), 'Matching navigation result');
    await search.press('Enter');
    await page.waitForFunction(() => document.querySelector('#fixtureEditor h2')?.textContent === 'CAD 图纸');
    assert.equal(await page.locator('.tab[data-tab="cad"]').getAttribute('aria-current'), 'page');
    assert(await page.locator('#workbenchEditorHost').isVisible());
    const toggle = page.locator('.function-centers-toggle');
    if (await toggle.isVisible()) assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'Selecting a function must close the drawer');
    await page.locator('[data-fixture-dock="display"]').click();
    return { matchedEntry: 'cad', originalEditorReached: true };
  });

  await check(key + ' cancelled navigation preserves current selection', async () => {
    await closeDrawer();
    await page.locator('#fixtureBlockNavigation').check();
    const before = await page.locator('.function-centers-current').textContent();
    await openNavigation();
    await page.locator('.function-centers-search input').fill('吊机');
    await page.locator('.tab[data-tab="machinery"]').click();
    assert.equal(await page.locator('.function-centers-current').textContent(), before);
    assert.equal(await page.locator('.tab[data-tab="cad"]').getAttribute('aria-current'), 'page');
    assert((await page.locator('#fixtureStatus').textContent()).includes('阻止'));
    await closeDrawer();
    await page.locator('#fixtureBlockNavigation').uncheck();
    return { retainedSelection: before };
  });

  await check(key + ' navigation keyboard focus and drawer escape', async () => {
    await openNavigation();
    const search = page.locator('.function-centers-search input');
    await search.fill(''); await search.focus(); await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const el = document.activeElement, style = getComputedStyle(el);
      return { tag: el.tagName, inNavigation: !!el.closest('.function-centers'), outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle, outlineColor: style.outlineColor, focusVisible: el.matches(':focus-visible') };
    });
    assert(focus.inNavigation && focus.focusVisible, 'Keyboard focus did not enter the navigation');
    assert(parseFloat(focus.outlineWidth) > 0 && focus.outlineStyle !== 'none' && focus.outlineColor !== 'transparent', 'Focused navigation control lacks a visible outline');
    await assertReachable(page.locator(':focus'), 'Focused navigation control');
    const toggle = page.locator('.function-centers-toggle');
    const drawer = await toggle.isVisible();
    if (drawer) {
      await screenshot('navigation-drawer-' + key);
      await search.fill('吊机'); await search.press('Escape');
      assert.equal(await search.inputValue(), '', 'First Escape must clear the search');
      assert(await page.locator('.function-centers').isVisible(), 'Clearing a query must retain the drawer');
      await search.press('Escape');
      assert(!(await page.locator('.function-centers').isVisible()), 'Second Escape must close the drawer');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert(await toggle.evaluate(el => el === document.activeElement), 'Closing the drawer must restore focus to its toggle');
    }
    return { drawer, focus };
  });

  await check(key + ' directory category controls and visibility', async () => {
    await closeDrawer();
    await page.locator('[data-fixture-dock="display"]').click();
    const directory = page.locator('.scene-display-panel');
    await directory.locator('[data-action="view-categories"]').click();
    const search = directory.locator('[data-role="search"]');
    await assertReachable(search, 'Scene directory search');
    await search.fill('工程模型');
    assert.equal(await directory.locator('.sdp-category').count(), 1);
    const hide = directory.locator('[data-action="category-hide"]');
    await assertReachable(hide, 'Category visibility action'); await hide.click();
    const visibility = directory.locator('[data-action="item-visibility"]');
    assert.equal(await visibility.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.fixture-card').filter({ hasText: '虚构样例 · 工程模型' }).getAttribute('data-visible'), 'false');
    await assertReachable(visibility, 'Object visibility action'); await visibility.click();
    assert.equal(await visibility.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.fixture-card').filter({ hasText: '虚构样例 · 工程模型' }).getAttribute('data-visible'), 'true');
    await search.fill('');
    assert.equal(await directory.locator('.sdp-category').count(), 3);
    const lastCategory = directory.locator('.sdp-category').last();
    if (await lastCategory.getAttribute('open') === null) await lastCategory.locator('summary').click();
    await assertReachable(lastCategory.locator('[data-action="item-edit"]'), 'Last directory object action');
    return { categories: 3, categoryHideAndItemRestore: true, finalObjectReachable: true };
  });
}

await mkdir(output, { recursive: true });
try {
  const { chromium } = await loadPlaywright();
  const knownBrowsers = [
    process.env.BROWSER_EXECUTABLE,
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  ].filter(Boolean);
  if (process.env.BROWSER_EXECUTABLE) assert(existsSync(process.env.BROWSER_EXECUTABLE), 'BROWSER_EXECUTABLE does not exist');
  const executablePath = knownBrowsers.find(existsSync);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  report.browserVersion = browser.version();
  context = await browser.newContext();
  await context.route(/\/__(management|safety|library|project-library|basemap)(?:\/|\?|$)/, async route => {
    report.businessRequests.push(route.request().url()); await route.abort('blockedbyclient');
  });
  page = await context.newPage(); page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(45000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('requestfailed', request => report.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  for (const size of sizes) await runSize(size);
  await check('reduced motion retains usable navigation and suppresses decoration', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await fresh({ width: 1366, height: 768 });
    await openNavigation();
    const motion = await page.evaluate(() => {
      const entries = ['.function-center > summary', '.function-centers .tab', '.workbench-dock-tabs button'];
      return { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, controls: entries.map(selector => {
        const node = document.querySelector(selector), style = getComputedStyle(node), before = getComputedStyle(node, '::before');
        return { selector, duration: style.transitionDuration, animation: style.animationDuration, beforeDuration: before.transitionDuration, beforeAnimation: before.animationDuration };
      }) };
    });
    assert(motion.reduced);
    for (const item of motion.controls) for (const key of ['duration', 'animation', 'beforeDuration', 'beforeAnimation']) {
      for (const value of item[key].split(',')) assert(parseFloat(value) <= .01, `${item.selector} ${key} remains animated: ${value}`);
    }
    const search = page.locator('.function-centers-search input');
    await search.fill('吊机'); await search.press('Enter');
    await page.waitForFunction(() => document.querySelector('#fixtureEditor h2')?.textContent === '施工机械');
    await screenshot('workbench-reduced-motion');
    return motion;
  });
  await check('fixture isolation and uncaught errors', async () => {
    assert.deepEqual(report.businessRequests, [], 'Fixture attempted to access a business endpoint');
    assert.deepEqual(report.pageErrors, [], 'Uncaught browser errors');
    assert.deepEqual(report.failedRequests, [], 'Fixture resources failed to load');
    return { businessRequests: 0, pageErrors: 0, failedRequests: 0 };
  });
} catch (error) {
  report.failure = String(error.stack || error); console.error(error);
  if (page) await screenshot('workbench-unexpected-failure').catch(() => {});
} finally {
  report.finishedAt = new Date().toISOString();
  report.passed = report.checks.filter(item => item.status === 'passed').length;
  report.failed = report.checks.filter(item => item.status === 'failed').length;
  report.result = !report.failure && !report.failed && report.checks.length ? 'passed' : 'failed';
  await saveReport(); await context?.close(); await browser?.close();
  console.log(JSON.stringify({ result: report.result, passed: report.passed, failed: report.failed, report: join(output, 'workbench-theme-report.json') }));
  if (report.result !== 'passed') process.exitCode = 1;
}
