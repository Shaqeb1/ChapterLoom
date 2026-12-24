import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "./desk.css";
import "./home.css";
import "./story.css";
import "./plan.css";
import "./notebook.css";
import "./publish.css";

export const metadata: Metadata = {
  title: "Novel Studio",
  description: "A local workspace for writing novels.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="paper" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
