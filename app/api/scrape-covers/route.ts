import { NextRequest, NextResponse } from "next/server"
import { cached, TTL } from "@/lib/redis"

export const runtime = "nodejs"
export const revalidate = 0

const SITE_BASE = "https://komik7.my.id"

/**
 * Scrape thumbnail dari og:image satu slug.
 * Dipanggil hanya kalau cache miss.
 */
async function fetchCoverForSlug(slug: string): Promise<string> {
  try {
    const res = await fetch(`${SITE_BASE}/manga/${slug}/`, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return ""
    const html = await res.text()

    // og:image — dua urutan attribute
    const ogMatch =
      html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) ||
      html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/)
    if (ogMatch) {
      const url = ogMatch[1]
      // Tolak kalau logo situs
      if (!url.includes("cropped-KOMIK7") && !url.includes("/logo")) return url
    }

    // Fallback: img pertama di blok thumb/cover
    const thumbMatch =
      html.match(/<img[^>]+class="[^"]*(?:thumb|cover|wp-post-image)[^"]*"[^>]+src="([^"]+)"/) ||
      html.match(/<img[^>]+src="([^"]+)"[^>]+class="[^"]*(?:thumb|cover|wp-post-image)[^"]*"/)
    if (thumbMatch) return thumbMatch[1]

    return ""
  } catch {
    return ""
  }
}

/**
 * GET /api/scrape-covers?slugs=slug1,slug2,slug3
 *
 * Kembalikan: { covers: { [slug]: thumbnailUrl } }
 * - Slug yang sudah di-cache langsung diambil dari memory
 * - Slug baru di-fetch paralel (max 8 bersamaan)
 * - TTL sama dengan seriesDetail (1 jam)
 */
export async function GET(req: NextRequest) {
  const raw = new URL(req.url).searchParams.get("slugs") ?? ""
  const slugs = raw.split(",").map(s => s.trim()).filter(Boolean).slice(0, 30)

  if (slugs.length === 0) {
    return NextResponse.json({ covers: {} })
  }

  // Fetch semua secara paralel tapi pakai cache per slug
  const CONCURRENCY = 8
  const covers: Record<string, string> = {}

  for (let i = 0; i < slugs.length; i += CONCURRENCY) {
    const batch = slugs.slice(i, i + CONCURRENCY)
    await Promise.all(
      batch.map(async (slug) => {
        const url = await cached(
          `komiku:cover:${slug}`,
          TTL.seriesDetail,
          () => fetchCoverForSlug(slug)
        )
        if (url) covers[slug] = url
      })
    )
  }

  return NextResponse.json({ covers }, {
    headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=300" }
  })
}
