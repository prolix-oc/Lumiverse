type JsonRecord = Record<string, unknown>

const CHUB_HOSTS = new Set([
  'chub.ai',
  'www.chub.ai',
  'characterhub.org',
  'www.characterhub.org',
])

const LEGACY_SOURCE_HOSTS = new Set([
  ...CHUB_HOSTS,
  'lumi.spot',
  'www.lumi.spot',
  'illarin.com',
  'www.illarin.com',
])

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const HTTP_URL = /^https?:\/\/[^/?#]/i
const INVALID_URL_CHAR = /[\\\p{Cc}]/u
const CHUB_CARD_PATH = /^\/characters\/[^/]+\/[^/]+\/?$/i

export interface CharacterSource {
  url: string
  chubFullPath?: string
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeSourceUrlInput(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  const host = trimmed.split(/[/?#]/, 1)[0].toLowerCase()
  return LEGACY_SOURCE_HOSTS.has(host) ? `https://${trimmed}` : trimmed
}

function parseWebSourceUrl(value: string): URL | null {
  // Require an authority so the URL parser cannot turn forms like https:/path into a host.
  if (!HTTP_URL.test(value) || INVALID_URL_CHAR.test(value)) return null

  try {
    const parsed = new URL(value)
    return parsed.hostname && !parsed.username && !parsed.password ? parsed : null
  } catch {
    return null
  }
}

function decodeSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value).trim()
    if (decoded === '.' || decoded === '..' || /[\\/?#%\p{Cc}]/u.test(decoded)) return null
    return decoded || null
  } catch {
    return null
  }
}

function pathFromSegments(segments: string[]): string | null {
  let start = 0
  if (CHUB_HOSTS.has(segments[0]?.toLowerCase())) start += 1
  if (segments[start]?.toLowerCase() === 'characters') start += 1

  const creator = decodeSegment(segments[start] ?? '')
  const character = decodeSegment(segments[start + 1] ?? '')
  return creator && character ? `${creator}/${character}` : null
}

/** Read the portable Chub attribution path used by existing character cards. */
export function readChubFullPath(extensions: unknown): string | null {
  if (!isRecord(extensions)) return null

  const chub = isRecord(extensions.chub) ? extensions.chub : null
  const value =
    typeof chub?.full_path === 'string' ? chub.full_path
      : typeof chub?.fullPath === 'string' ? chub.fullPath
        : typeof extensions._lumiverse_chub_slug === 'string' ? extensions._lumiverse_chub_slug
          : ''

  const trimmed = value.trim()
  if (!trimmed) return null

  if (/^https?:\/\//i.test(trimmed)) return parseChubSourceInput(trimmed)
  return trimmed.replace(/^\/+|\/+$/g, '') || null
}

/** Accept a Chub/CharacterHub URL or a portable creator/character path. */
export function parseChubSourceInput(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return null
    try {
      const parsed = new URL(trimmed)
      if (!CHUB_HOSTS.has(parsed.hostname.toLowerCase())) return null
      return pathFromSegments(parsed.pathname.split('/').filter(Boolean))
    } catch {
      return null
    }
  }

  const withoutQuery = trimmed.split(/[?#]/, 1)[0]
  return pathFromSegments(withoutQuery.split('/').filter(Boolean))
}

export function chubSourceUrl(fullPath: string | null): string | null {
  if (!fullPath) return null
  const encodedPath = fullPath.split('/').map(encodeURIComponent).join('/')
  return `https://chub.ai/characters/${encodedPath}`
}

/** Accept web attribution URLs and the legacy Chub path shorthand. */
export function parseCharacterSourceInput(value: string): CharacterSource | null {
  const input = normalizeSourceUrlInput(value)
  if (URL_SCHEME.test(input)) {
    const parsed = parseWebSourceUrl(input)
    if (!parsed) return null

    const chubFullPath = CHUB_HOSTS.has(parsed.hostname) && CHUB_CARD_PATH.test(parsed.pathname)
      ? pathFromSegments(parsed.pathname.split('/').filter(Boolean))
      : null
    return chubFullPath ? { url: parsed.href, chubFullPath } : { url: parsed.href }
  }

  const chubFullPath = parseChubSourceInput(input)
  const url = chubSourceUrl(chubFullPath)
  return chubFullPath && url ? { url, chubFullPath } : null
}

/** Prefer an explicit source URL, falling back to legacy Chub card metadata. */
export function readCharacterSourceUrl(extensions: unknown): string | null {
  if (!isRecord(extensions)) return null
  if (typeof extensions._lumiverse_source_url === 'string') {
    const url = parseWebSourceUrl(normalizeSourceUrlInput(extensions._lumiverse_source_url))
    if (url) return url.href
  }
  return chubSourceUrl(readChubFullPath(extensions))
}

/** Keep the Chub path for card links and save other URLs as explicit attribution. */
export function setCharacterSource(
  extensions: Record<string, any>,
  source: CharacterSource | null,
): Record<string, any> {
  const chubFullPath = source?.chubFullPath ?? null
  const next = setChubFullPath(extensions, chubFullPath)
  delete next._lumiverse_source_url
  if (source && source.url !== chubSourceUrl(chubFullPath)) next._lumiverse_source_url = source.url
  return next
}

/** Update only source attribution fields, preserving all unrelated metadata. */
export function setChubFullPath(
  extensions: Record<string, any>,
  fullPath: string | null,
): Record<string, any> {
  const normalized = fullPath?.trim().replace(/^\/+|\/+$/g, '') || null
  const next = { ...extensions }
  const existingChub = isRecord(next.chub) ? next.chub : null
  const chub = { ...(existingChub ?? {}) }

  delete chub.full_path
  delete chub.fullPath

  if (normalized) {
    chub.full_path = normalized
    next.chub = chub
    if (typeof next._lumiverse_chub_slug === 'string') {
      next._lumiverse_chub_slug = normalized
    }
  } else {
    if (Object.keys(chub).length > 0) next.chub = chub
    else delete next.chub
    delete next._lumiverse_chub_slug
  }

  return next
}
