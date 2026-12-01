import type { MetadataRoute } from 'next';

/**
 * Minimal installable metadata. Kavora is a web app, not an offline-first PWA:
 * no service worker is registered, and this manifest deliberately does not
 * claim offline behaviour the app does not have.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Kavora',
    short_name: 'Kavora',
    description:
      'A focused workspace for live chat and web search with your choice of provider.',
    start_url: '/',
    display: 'standalone',
    background_color: '#0E0E0D',
    theme_color: '#0E0E0D',
    orientation: 'portrait-primary',
  };
}
