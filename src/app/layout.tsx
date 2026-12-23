import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import { TRPCReactProvider } from "@/trpc/client";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jakarta",
  display: "swap",
});

export function generateMetadata(): Metadata {
  const brand = process.env.APP_NAME || process.env.NEXT_PUBLIC_APP_NAME || "Bio Studio";
  return {
    title: {
      default: `${brand} — A calm, fast home for every link you share`,
      template: `%s | ${brand}`,
    },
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
