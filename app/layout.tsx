import type { Metadata, Viewport } from "next"
import { IBM_Plex_Mono, Inter, Plus_Jakarta_Sans } from "next/font/google"
import type { ReactNode } from "react"

import "./globals.css"
import { cn } from "@/lib/utils"

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" })
const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
})
const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
})

export const metadata: Metadata = {
  title: { default: "Intros", template: "%s · Intros" },
  description: "Who should your clients introduce you to?",
}
export const viewport: Viewport = { colorScheme: "light" }
export const dynamic = "force-dynamic"

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn(
        "antialiased",
        inter.variable,
        jakarta.variable,
        plexMono.variable
      )}
    >
      <body className="min-h-svh bg-background font-sans text-foreground">
        {children}
      </body>
    </html>
  )
}
