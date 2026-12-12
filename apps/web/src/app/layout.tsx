import type { Metadata } from "next";
import type { ReactNode } from "react";
import { GeistSans } from "geist/font/sans";
import { GeistSerif } from "geist/font/serif/variable";
import "./globals.css";

export const metadata: Metadata = {
  title: "Axiom",
  description: "Chat with your documents. Every answer cites its source, or Axiom abstains.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistSerif.variable}`}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
