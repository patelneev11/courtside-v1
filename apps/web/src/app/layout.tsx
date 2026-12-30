import { toCssVariables } from "@courtside/ui/tokens";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/inter/800.css";
import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { Providers } from "./providers";

export const metadata: Metadata = { title: "Courtside" };

function variables(mode: "light" | "dark") {
  return Object.entries(toCssVariables(mode)).map(([name, value]) => `${name}:${value}`).join(";");
}

const css = `
:root{color-scheme:light dark;${variables("light")}}
@media (prefers-color-scheme:dark){:root{${variables("dark")}}}
body{margin:0;min-height:100dvh;background:var(--cs-color-background)}
`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body>
        <style>{css}</style>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
