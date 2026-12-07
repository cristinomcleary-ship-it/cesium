/** Keep the document owning MediaRecorder alive when visiting the standalone AR viewer. */
export function bindRecordingArNavigation(link: HTMLAnchorElement, capturing: () => boolean, signal: AbortSignal): void {
  const shell = link.closest<HTMLElement>('.shell')!;
  let frame: HTMLIFrameElement | undefined;
  let previousInert = false;
  const plainClick = (event: MouseEvent) =>
    !event.defaultPrevented && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

  function show() {
    if (frame) return;
    const viewer = document.createElement('iframe');
    viewer.title = '无人机视频 AR · V2';
    viewer.src = link.href;
    viewer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:#08111f;z-index:1010';
    viewer.addEventListener('load', () => {
      const back = viewer.contentDocument?.querySelector<HTMLAnchorElement>('header a[href="/"]');
      back?.addEventListener('click', event => {
        if (!plainClick(event)) return;
        event.preventDefault();
        if (frame === viewer && history.state?.cesiumRecordingAr) history.back();
      });
    });
    frame = viewer;
    previousInert = shell.inert;
    shell.inert = true;
    shell.after(viewer);
    viewer.focus();
  }

  function hide() {
    if (!frame) return;
    frame.remove();
    frame = undefined;
    shell.inert = previousInert;
    link.focus({ preventScroll: true });
  }

  link.addEventListener('click', event => {
    if (!capturing() || !plainClick(event)) return;
    event.preventDefault();
    if (!frame) {
      history.pushState({ ...history.state, cesiumRecordingAr: true }, '', '#ar-v2');
      show();
    }
  }, { signal });
  window.addEventListener('popstate', () => history.state?.cesiumRecordingAr ? show() : hide(), { signal });
  signal.addEventListener('abort', hide, { once: true });
  if (history.state?.cesiumRecordingAr) show();
}
