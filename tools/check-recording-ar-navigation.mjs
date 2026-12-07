import assert from 'node:assert/strict';

/** Run inside the isolated presentation fixture with a real current-tab capture already active. */
export async function checkRecordingArNavigation(page) {
  const api = 'http://127.0.0.1:5199/**';
  const stubArService = route => route.fulfill({ json: {
    input_names: { video_path: '合成视频' }, products: {}, jobs: [], poses: [],
  }, headers: { 'Access-Control-Allow-Origin': '*' } });
  await page.route(api, stubArService);
  try {
    await page.evaluate(async () => {
      const { bindRecordingArNavigation } = await import('/src/recordingArNavigation.ts');
      const shell = document.createElement('div');
      shell.className = 'shell';
      shell.style.cssText = 'position:fixed;top:6px;left:130px;z-index:1';
      shell.innerHTML = '<a href="/ar-v2.html">AR V2</a>';
      document.querySelector('#fixturePresentation').append(shell);
      const controller = new AbortController();
      bindRecordingArNavigation(shell.firstChild, () => window.spFixture.presentation.hasActiveScreenCapture, controller.signal);
      window.cleanupRecordingArFixture = () => { controller.abort(); shell.remove(); };
    });
    const link = page.getByRole('link', { name: 'AR V2', exact: true });
    const frameSelector = 'iframe[title="无人机视频 AR · V2"]';
    const back = page.frameLocator(frameSelector).getByRole('link', { name: '返回工程平台' });
    const captureUrl = page.url();
    await link.click();
    await back.waitFor();
    assert.equal(new URL(page.url()).hash, '#ar-v2');
    // The floating recorder must be above the full-viewport AR surface.
    assert(await page.locator('[data-sp-record]:visible').evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
    await page.goBack();
    await link.waitFor();
    assert.equal(page.url(), captureUrl);
    assert(await link.evaluate(element => element === document.activeElement));
    await page.goForward();
    await back.waitFor();
    await back.click();
    await link.waitFor();
    assert.equal(page.url(), captureUrl);
    assert.equal(await page.locator(frameSelector).count(), 0);
    assert(await link.evaluate(element => element === document.activeElement));
    assert(await page.evaluate(() => window.spFixture.presentation.hasActiveScreenCapture));
  } finally {
    await page.evaluate(() => { window.cleanupRecordingArFixture?.(); delete window.cleanupRecordingArFixture; });
    await page.unroute(api, stubArService);
  }
}
