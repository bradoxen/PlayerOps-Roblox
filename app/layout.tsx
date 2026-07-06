import type { ReactNode } from "react";
import { Montserrat, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const montserrat = Montserrat({
  subsets: ["latin"],
  variable: "--montserrat",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--jetbrains",
  display: "swap",
});

export const metadata = {
  title: "PlayerOps",
  description: "Safe player data restores for Roblox games",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${montserrat.variable} ${jetbrains.variable}`}>
      <body>{children}</body>
    </html>
  );
}
