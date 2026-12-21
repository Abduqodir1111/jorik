/** Keep map-center and selected-point coordinates in Yandex's longitude,latitude order. */
export function yandexLocationUrl(latitude: unknown, longitude: unknown) {
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return null;
  const point = `${longitude},${latitude}`;
  const url = new URL("https://yandex.ru/maps/");
  url.search = new URLSearchParams({
    ll: point,
    z: "17",
    mode: "whatshere",
    "whatshere[point]": point,
    "whatshere[zoom]": "17",
  }).toString();
  return url.href;
}

const VALID_COORD = (lat: number, lon: number) =>
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180;

function yandexPointUrl(lat: number, lon: number) {
  return `https://yandex.uz/maps/?pt=${lon},${lat}&z=16&l=map`;
}

function parseLatLonPair(text: string): [number, number] | null {
  const m = text
    .trim()
    .match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return VALID_COORD(lat, lon) ? [lat, lon] : null;
}

function extractCoordsFromMapUrl(url: URL): [number, number] | null {
  // 2GIS uses m=lon,lat
  if (/(^|\.)2gis\./i.test(url.hostname)) {
    const mParam = url.searchParams.get("m");
    if (mParam) {
      const m = mParam.match(/^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,2}(?:\.\d+)?)/);
      if (m) {
        const lon = Number(m[1]);
        const lat = Number(m[2]);
        if (VALID_COORD(lat, lon)) return [lat, lon];
      }
    }
  }
  // Google Maps & generic query params: q=, query=, ll=, destination=, center=
  for (const key of ["q", "query", "ll", "destination", "center"]) {
    const val = url.searchParams.get(key);
    if (!val) continue;
    const cleaned = val.replace(/^loc:/i, "").trim();
    const pair = parseLatLonPair(cleaned);
    if (pair) return pair;
  }
  // Google Maps !3d<lat>!4d<lon>
  const bang = url.href.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (bang) {
    const lat = Number(bang[1]);
    const lon = Number(bang[2]);
    if (VALID_COORD(lat, lon)) return [lat, lon];
  }
  // Google Maps /@lat,lon,zoom
  const at = url.pathname.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  if (at) {
    const lat = Number(at[1]);
    const lon = Number(at[2]);
    if (VALID_COORD(lat, lon)) return [lat, lon];
  }
  return null;
}

/** Build a Yandex Maps (yandex.uz) link for an order card's location pin. */
export function orderYandexMapUrl(
  coordinates?: string | null,
  address?: string | null,
): string | null {
  const raw = (coordinates ?? "").trim();
  if (raw) {
    const direct = parseLatLonPair(raw);
    if (direct) return yandexPointUrl(direct[0], direct[1]);

    if (/^https?:\/\//i.test(raw)) {
      try {
        const parsed = new URL(raw);
        const isYandexMaps =
          /(^|\.)yandex\.(uz|ru|com)$/i.test(parsed.hostname) &&
          parsed.pathname.startsWith("/maps");
        if (isYandexMaps) return parsed.href;
        const extracted = extractCoordsFromMapUrl(parsed);
        if (extracted) return yandexPointUrl(extracted[0], extracted[1]);
        return parsed.href;
      } catch {
        // Fall through to text search
      }
    }
    return `https://yandex.uz/maps/?text=${encodeURIComponent(raw)}`;
  }

  const addr = (address ?? "").trim();
  if (addr) return `https://yandex.uz/maps/?text=${encodeURIComponent(addr)}`;
  return null;
}
