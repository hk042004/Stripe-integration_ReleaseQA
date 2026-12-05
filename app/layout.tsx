import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Release QA", description: "Measure and review multilingual workflows." };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
