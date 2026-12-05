import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://cogitate.iwonderdesigns.com"),
  title: "Cogitate · Clear context, shared understanding",
  description: "Cogitate is Markdown with a few conventions for clear AI context. Learn why it exists, how to use it, and what every section means.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "Cogitate · Clear context, shared understanding",
    description: "Plain text. Human-friendly. AI-readable. Learn the Cogitate context format.",
    url: "/",
    type: "website",
  },
};

export const viewport: Viewport = { themeColor: "#214b3c" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
