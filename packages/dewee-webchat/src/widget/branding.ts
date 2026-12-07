// The "Powered by dewee" badge link. Pure functions with no DOM access: the values come from page
// attributes, which the embedding page (or anything that can write to its DOM) controls, so every
// one is validated here and nothing is ever taken as markup or as a free-form URL.

/** Where the badge points when no (valid) `brandingHref` is given. */
export const BRANDING_DEFAULT_HREF = "https://dewee.sh/";

/**
 * Hosts the badge may link to. An exact list on purpose: other `*.dewee.sh` hosts serve uploaded or
 * customer content, so a suffix match would let a page point the badge at arbitrary content.
 */
export const BRANDING_HOSTS: readonly string[] = ["dewee.sh", "www.dewee.sh"];

export const BRANDING_UTM_SOURCE = "webchat";
export const BRANDING_UTM_MEDIUM = "widget";

/** Contextual call to action shown after the badge on public demo embeds. */
export type BrandingCta = "remix" | "try";

export interface BrandingOptions {
  brandingHref?: unknown;
  blueprintSlug?: unknown;
  utmSource?: unknown;
  brandingCta?: unknown;
}

const TOKEN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/** A short lowercase identifier (letters, digits, `.`, `_`, `-`), or undefined when it is anything else. */
function token(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  return TOKEN.test(v) ? v : undefined;
}

/**
 * The badge target: an absolute `https:` URL on an allowlisted host, without credentials or a port.
 * Anything else (`javascript:`, `data:`, `http:`, relative or protocol-relative URLs, look-alike
 * hosts, non-strings) falls back to the default.
 */
export function sanitizeBrandingHref(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return BRANDING_DEFAULT_HREF;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return BRANDING_DEFAULT_HREF;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return BRANDING_DEFAULT_HREF;
  if (!BRANDING_HOSTS.includes(url.hostname.toLowerCase())) return BRANDING_DEFAULT_HREF;
  return url.href;
}

export const sanitizeUtmSource = (value: unknown): string => token(value) ?? BRANDING_UTM_SOURCE;
export const sanitizeBlueprintSlug = (value: unknown): string | undefined => token(value);
export const parseBrandingCta = (value: unknown): BrandingCta | undefined => {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return v === "remix" || v === "try" ? v : undefined;
};

/** The badge link with its attribution parameters. Parameters already on the target are replaced, not duplicated. */
export function buildBrandingHref(options: BrandingOptions = {}): string {
  const url = new URL(sanitizeBrandingHref(options.brandingHref));
  url.searchParams.set("utm_source", sanitizeUtmSource(options.utmSource));
  url.searchParams.set("utm_medium", BRANDING_UTM_MEDIUM);
  const blueprint = sanitizeBlueprintSlug(options.blueprintSlug);
  if (blueprint) url.searchParams.set("blueprint", blueprint);
  else url.searchParams.delete("blueprint");
  return url.href;
}
