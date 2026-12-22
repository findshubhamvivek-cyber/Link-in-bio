import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import { clientEnv } from "@/config/client-env";
import { TRPCReactProvider } from "@/trpc/client";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${clientEnv.appName} — A calm, fast home for every link you share`,
    template: `%s | ${clientEnv.appName}`,
  },
  description:
    "Create a fast, clean link-in-bio page built for creators and independent businesses.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={plusJakartaSans.variable}>
      <body className="min-h-screen antialiased">
        <TRPCReactProvider>{children}</TRPCReactProvider>
      </body>
    </html>
  );
}
