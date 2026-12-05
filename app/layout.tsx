import type { Metadata, Viewport } from "next";
import { pwaColors } from "@/lib/pwa";
import localFont from "next/font/local";
import { getSiteSettings } from "@/lib/data/site";
import { ThemeScript } from "@/components/theme";
import { colorThemeOf } from "@/lib/color-themes";
import "./globals.css";

// Self-hosted (app/fonts, latin subsets of the variable fonts, OFL licences beside them):
// no request to Google Fonts in dev, builds or the image, so an unreachable
// fonts.googleapis.com can't stall compiles or loop dev reloads.
const geistSans = localFont({
  src: "./fonts/Geist-Variable.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
  display: "swap",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
  adjustFontFallback: false,
});

const sourceSerif = localFont({
  src: "./fonts/SourceSerif4-Variable.woff2",
  variable: "--font-source-serif",
  weight: "200 900",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteSettings();
  return {
    // Needed for absolute social-preview URLs, e.g. images under /media.
    metadataBase: process.env.SITE_URL ? new URL(process.env.SITE_URL) : undefined,
    title: { default: `${site.name} Docs`, template: `%s · ${site.name} Docs` },
    description: site.description,
    openGraph: { siteName: `${site.name} Docs` },
    // Installable (app/manifest.ts); iOS uses these instead of the manifest.
    appleWebApp: { capable: true, title: site.name, statusBarStyle: "default" },
    icons: { apple: "/pwa-icon/192" },
    // Lets browsers and feed readers find "Apa yang baru" from any page.
    alternates: { types: { "application/rss+xml": [{ url: "/rss.xml", title: `${site.name} Docs` }] } },
  };
}

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: pwaColors(await getSiteSettings()).accent };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Cached ("settings" tag), so it stays part of the static shell; Tema → Warna updates it.
  const site = await getSiteSettings();
  return (
    <html
      lang="id"
      data-color={colorThemeOf(site.colorTheme)}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${sourceSerif.variable} h-full antialiased`}
    >
      <head>
        <ThemeScript />
      </head>
      <body className="min-h-full bg-page font-sans text-fg">{children}</body>
    </html>
  );
}
