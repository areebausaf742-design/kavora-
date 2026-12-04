import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource/instrument-serif/400.css';

import { TooltipProvider } from '@/components/ui/tooltip';
import { ThemeProvider } from '@/components/layout/theme-provider';
import { MobileViewportController } from '@/components/layout/MobileViewportController';
import { Toaster } from '@/components/ui/sonner';
import { UXFrictionTelemetry } from '@/components/telemetry/UXFrictionTelemetry';
import { resolveSiteUrl } from '@/lib/site';

import './globals.css';

// A nonce-based CSP (see src/proxy.ts) can only be applied while a document is
// rendered per request; a prerendered document is written at build time, when
// no nonce exists.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  // Absolute metadata needs a stable origin; see src/lib/site.ts.
  metadataBase: new URL(resolveSiteUrl()),
  title: {
    default: 'Kavora',
    template: '%s | Kavora',
  },
  description: 'A focused workspace for live chat and web search with your choice of provider.',
  applicationName: 'Kavora',
  manifest: '/manifest.webmanifest',
  openGraph: {
    type: 'website',
    siteName: 'Kavora',
    title: 'Kavora',
    description: 'A focused workspace for live chat and web search with your choice of provider.',
    url: '/',
  },
  twitter: {
    card: 'summary',
    title: 'Kavora',
    description: 'A focused workspace for live chat and web search with your choice of provider.',
  },
  alternates: { canonical: '/' },
  appleWebApp: {
    capable: true,
    title: 'Kavora',
    statusBarStyle: 'default',
  },
  formatDetection: {
    telephone: false,
  },
};

/**
 * Native-feeling mobile viewport configuration:
 *
 * - `viewportFit: "cover"` lets the app paint underneath the notch / home indicator on iOS
 *   (pairs with `env(safe-area-inset-*)` padding in globals.css).
 * - `interactiveWidget: "resizes-content"` makes the virtual keyboard shrink the layout
 *   viewport instead of overlaying it, so the chatbar stays reachable on Android Chrome.
 * - `maximumScale: 5` keeps pinch-zoom available for accessibility while preventing the
 *   accidental focus-zoom that iOS applies to `<input>`s under 16px.
 */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#111111' },
    { media: '(prefers-color-scheme: light)', color: '#f7f7f7' },
  ],
  colorScheme: 'light dark',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Read by the nonce-based CSP in src/proxy.ts; absent when the document is
  // served outside the proxy's matcher (e.g. a prefetch), in which case the
  // theme script simply renders without a nonce.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" className="bg-background" suppressHydrationWarning>
      <body>
        <MobileViewportController />
        <UXFrictionTelemetry />
        <ThemeProvider {...(nonce ? { nonce } : {})}>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
