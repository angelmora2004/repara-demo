import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "REPARA — Tu taller, en orden",
  description: "Espacio de trabajo para gestionar reparaciones de dispositivos electrónicos.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es" className="dark"><body>{children}</body></html>;
}
