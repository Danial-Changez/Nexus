// Single source for navigation: sidebar, phone tab bar, command palette, number-key shortcuts.
export const PAGES = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'metrics', label: 'Metrics', icon: 'chart' },
  { id: 'services', label: 'Services', icon: 'link' },
  { id: 'containers', label: 'Containers', icon: 'container' },
  { id: 'network', label: 'Network', icon: 'global' },
  { id: 'media', label: 'Media', icon: 'clapperboard' },
  { id: 'models', label: 'Models', icon: 'box' },
]

export const PAGE_IDS = PAGES.map(p => p.id)
