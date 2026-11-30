import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/newsreader';

import { TooltipProvider } from '@/components/ui/tooltip';
import { ThemeProvider } from '@/components/layout/theme-provider';
import { MobileViewportController } from '@/components/layout/MobileViewportController';
import { Toaster } from '@/components/ui/sonner';
import { UXFrictionTelemetry } from '@/components/telemetry/UXFrictionTelemetry';

import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Kavora',
    template: '%s | Kavora',
  },
  description:
    'A focused workspace for live chat and web search with your choice of provider.',
  applicationName: 'Kavora',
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
    { media: '(prefers-color-scheme: dark)', color: '#0E0E0D' },
    { media: '(prefers-color-scheme: light)', color: '#F6F6F3' },
  ],
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <MobileViewportController />
        <UXFrictionTelemetry />
        <ThemeProvider>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
