import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PO Trader Pro — Signal Analyzer",
  description:
    "Auto-trading bot for Pocket Option: live SSID connection, multi-indicator confluence signals with CALL/PUT direction and precise timing, demo & real account automation, balance tracking, backtesting and AI market analysis.",
  keywords: [
    "Pocket Option", "binary options", "auto trading bot", "trading signals",
    "CALL PUT signals", "SSID", "OTC pairs", "binary bot",
  ],
  authors: [{ name: "PO Trader Pro" }],
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body
        className="antialiased bg-zinc-950 text-zinc-100"
      >
        {children}
      </body>
    </html>
  );
}
