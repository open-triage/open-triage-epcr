import { AndroidRuntimeGate } from "../components/android-runtime-gate";
import type { Metadata, Viewport } from "next";
import { ServiceWorkerRegistration } from "../components/service-worker-registration";
import "./styles.css";
import "./session-layout.css";
import "./review-workspace.css";
import "./analytics-workspace.css";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH?.replace(/\/$/, "") ?? "";

export const metadata: Metadata = {
  title: "OpenTriage synthetic encounter",
  description: "Synthetic-data-only mobile ePCR documentation",
  manifest: `${basePath}/manifest.webmanifest`,
  icons: {
    icon: [
      { url: `${basePath}/favicon.ico`, sizes: "16x16 32x32 48x48" },
      { url: `${basePath}/favicon.svg`, type: "image/svg+xml", sizes: "any" }
    ],
    apple: { url: `${basePath}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" }
  }
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content", themeColor: "#00783a" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <AndroidRuntimeGate>{children}</AndroidRuntimeGate>
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
