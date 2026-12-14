import type { Metadata } from "next";
import "./globals.css";
import "@/styles/hypercord-template.css";
import { LocalizationRuntimeProvider } from "@/lib/localization/LocalizationRuntimeProvider";

export const metadata: Metadata = {
  title: "HyperCord",
  description: "Private E2EE messenger",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/favicon.svg",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" className="dark" data-layout="team" data-compact="false" data-smooth-scroll="true" data-season="off">
      <body className="antialiased selection:bg-indigo-500/40">
        <LocalizationRuntimeProvider>{children}</LocalizationRuntimeProvider>
      </body>
    </html>
  );
}
