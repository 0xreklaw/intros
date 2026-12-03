"use client"

import { useState } from "react"
import { Check, Copy } from "lucide-react"

import { Button } from "@/components/ui/button"

/** Copies the text of another element on the page. */
export function CopyButton({
  targetId,
  label = "Copy prompt",
}: {
  targetId: string
  label?: string
}) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    const node = document.getElementById(targetId)
    const text = node?.textContent ?? ""
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={copy}
      className="shrink-0"
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : label}
    </Button>
  )
}
