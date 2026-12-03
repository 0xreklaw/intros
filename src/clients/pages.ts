import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

/**
 * Read a public web page a prospect linked, so a short bio can become a picture of the
 * business. Only http(s) on a public host. A shortened link is followed to where it lands.
 */

const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/gi
const PAGE_CHARS = 4000
const MAX_BYTES = 500_000
const HOPS = 5

export interface ReadPage {
  /** The address we were asked for. */
  url: string
  /** Where it landed after shortened links. */
  finalUrl: string
  title: string | null
  text: string
}

/** Links written in a bio or an about section, without trailing punctuation. */
export function linksIn(value: string): string[] {
  const found = new Set<string>()
  for (const match of value.match(URL_IN_TEXT) ?? []) {
    const url = match.replace(/[.,;:!?]+$/, "")
    try {
      const parsed = new URL(url)
      if (parsed.protocol === "http:" || parsed.protocol === "https:")
        found.add(parsed.toString())
    } catch {
      // Not a link.
    }
  }
  return [...found]
}

/** Title and visible text of an HTML page. Scripts and styles are dropped. */
export function pageText(html: string): { title: string | null; text: string } {
  const rawTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""
  const title =
    decode(rawTitle).replace(/\s+/g, " ").trim().slice(0, 200) || null
  const text = decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim()
  return { title, text: text.slice(0, PAGE_CHARS) }
}

function decode(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&middot;/gi, "·")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) =>
      String.fromCharCode(Number.parseInt(n, 16))
    )
}

/** True for an address that is not a public website. */
export function isPrivateAddress(ip: string): boolean {
  if (!isIP(ip)) return true
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase()
    return (
      v === "::1" ||
      v.startsWith("fc") ||
      v.startsWith("fd") ||
      v.startsWith("fe80") ||
      v.startsWith("::ffff:127.") ||
      v.startsWith("::ffff:10.") ||
      v.startsWith("::ffff:192.168.") ||
      v.startsWith("::ffff:169.254.")
    )
  }
  const [a, b] = ip.split(".").map(Number)
  if (a === 10 || a === 127 || a === 0) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true
  return false
}

/** Refuse a URL that is not a public web page, including after DNS. */
export async function assertPublicPage(raw: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("That is not a web address.")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("Only a web page can be opened.")
  if (url.username || url.password)
    throw new Error("That address is not public.")
  if (url.port && url.port !== "80" && url.port !== "443")
    throw new Error("Only a normal web page can be opened.")
  const host = url.hostname.toLowerCase().replace(/\.$/, "")
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  )
    throw new Error("That address is not public.")
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true })).map((a) => a.address)
  if (!addresses.length || addresses.some(isPrivateAddress))
    throw new Error("That address is not public.")
  return url
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return null
  }
}

/**
 * The link is written on the person, or it is another page on a site already opened for them.
 * A different site is refused.
 */
export function pageAllowed(
  facts: string,
  openedHosts: string[],
  url: string
): boolean {
  const host = hostOf(url)
  if (!host) return false
  const wanted = new URL(url).toString()
  if (linksIn(facts).some((link) => link === wanted || hostOf(link) === host))
    return true
  return openedHosts.includes(host)
}

/** Open one public page and return its text. Follows a shortened link. */
export async function readPublicPage(raw: string): Promise<ReadPage> {
  let current = raw.trim()
  for (let hop = 0; hop < HOPS; hop++) {
    const url = await assertPublicPage(current)
    const res = await fetch(url, {
      redirect: "manual",
      headers: {
        accept: "text/html,text/plain;q=0.9",
        "user-agent": "Mozilla/5.0 (compatible; Intros/1.0)",
      },
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location")
      if (!next) throw new Error("The page did not say where it moved.")
      current = new URL(next, url).toString()
      continue
    }
    if (!res.ok) throw new Error(`The page returned ${res.status}.`)
    const type = res.headers.get("content-type") ?? ""
    if (!/text\/html|text\/plain|application\/xhtml/i.test(type))
      throw new Error("That address is not a web page.")
    const length = Number(res.headers.get("content-length"))
    if (Number.isFinite(length) && length > MAX_BYTES)
      throw new Error("That page is too large to read.")
    const html = (await res.text()).slice(0, MAX_BYTES)
    const page = pageText(html)
    if (!page.text) throw new Error("The page had no text.")
    return { url: raw.trim(), finalUrl: url.toString(), ...page }
  }
  throw new Error("The link redirected too many times.")
}
