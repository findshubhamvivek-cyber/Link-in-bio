import type { Metadata } from "next";
import localFont from "next/font/local";
import { TRPCReactProvider } from "@/trpc/client";
import "./globals.css";

const plusJakartaSans = localFont({
  src: [
    {
      path: "./fonts/plus-jakarta-sans-latin-wght-normal.woff2",
      weight: "400 700",
      style: "normal",
    },
    {
      path: "./fonts/plus-jakarta-sans-latin-ext-wght-normal.woff2",
      weight: "400 700",
      style: "normal",
    },
  ],
  variable: "--font-jakarta",
  display: "swap",
});

export function generateMetadata(): Metadata {
  const brand = (process.env.APP_NAME || process.env.NEXT_PUBLIC_APP_NAME || "").trim();
  return {
    title: brand
      ? {
          default: `${brand} — A calm, fast home for every link you share`,
          template: `%s | ${brand}`,
        }
      : "A calm, fast home for every link you share",
    description:
      "Create a fast, clean link-in-bio page built for creators and independent businesses.",
  };
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={plusJakartaSans.variable}>
      <body className="min-h-screen antialiased">
        <TRPCReactProvider>{children}</TRPCReactProvider>
      </body>
    </html>
  );
}
