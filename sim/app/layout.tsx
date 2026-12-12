import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Miami Ready · MIA 3D", description: "MIA airport simulation and crisis office" };
export const viewport: Viewport = { themeColor: "#07090d", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav className="mr-nav" aria-label="Miami Ready">
          <a href="/" className="mr-brand">MIAMI READY</a>
          <a href="/sim/aeropuerto/">MIA 3D</a>
          <a href="/sim/oficina/">Crisis office</a>
        </nav>
        <main className="mr-main">{children}</main>
      </body>
    </html>
  );
}
