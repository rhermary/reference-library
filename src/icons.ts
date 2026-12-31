// Line icons of the main navigation.

const PATHS = {
  today: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  library: '<path d="M5 4v16M10 4v16M14 5l5 15"/>',
  inbox: '<path d="M9.5 3.5l10 2.6-3.2 12.2M4 7.5h9.5v13H4zM7 11.5h3.5M7 15h3.5"/>',
  reviews: '<path d="M6 3h9l4 4v14H6zM9 12l2 2 4-4M9 18h6"/>',
  dailies: '<path d="M5 5h14v15H5zM5 10h14M9 3v4M15 3v4M9 15h6"/>',
  notes: '<path d="M4 20l1-5L16 4l4 4L9 19zM14 6l4 4"/>',
  paper: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  project: '<path d="M3.5 6.5h6l2 2.5h9v10h-17z"/>',
  map: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 11l7.4-4M8.3 13l7.4 4"/>',
};

export type IconName = keyof typeof PATHS;

export const icon = (name: IconName): string =>
  `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`;
