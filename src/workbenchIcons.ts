/** Static decorative icons for the workbench chrome. No external assets or runtime requests. */
const paths = {
  cube: '<path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z"/><path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="11" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="18" width="7" height="3" rx="1"/>',
  sandtable: '<path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 18l9 5 9-5"/>',
  cad: '<path d="M4 3h11l5 5v13H4V3Zm11 0v5h5M8 16l3-5 5 6H8Z"/>',
  construction: '<path d="M3 21h18M5 21V7h8v14M13 12h6v9M8 10h2M8 14h2M8 18h2M16 15v3M4 7l5-4 5 4"/>',
  machinery: '<path d="M3 17h11l3 4H3v-4Zm4 0v-6h6v6M13 11l4-7 3 1-2 8 3 2-2 3-4-4M5 21v-4"/>',
  pipeline: '<path d="M3 7h7a5 5 0 0 1 5 5v5h6M3 11h7a1 1 0 0 1 1 1v5a4 4 0 0 0 4 4h6M3 5v8m18 2v8"/>',
  safety: '<path d="M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7l-9-4Z"/><path d="m8 12 3 3 5-6"/>',
  tiles: '<path d="m3 7 6-3 6 3 6-3v16l-6 3-6-3-6 3V7Zm6-3v16M15 7v16"/>',
  splats: '<circle cx="8" cy="9" r="3"/><circle cx="16" cy="8" r="2.2"/><circle cx="14.5" cy="15.5" r="3.2"/><circle cx="7.5" cy="16.5" r="1.8"/>',
  gis: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  markup: '<path d="m4 16-1 5 5-1L20 8l-4-4L4 16Zm9-9 4 4M4 16l4 4"/>',
  report: '<path d="M4 3h16v13H4V3Zm8 13v5m-5 0 5-3 5 3M8 12V9m4 3V6m4 6V8"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  home: '<path d="m3 11 9-8 9 8M5 9v12h14V9M9 21v-8h6v8"/>',
  display: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
} as const;

export function workbenchIcon(name: keyof typeof paths): string {
  return `<svg class="workbench-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name]}</svg>`;
}
