// Server-only helper: fetch the PDF bytes of an already-issued Morning
// (Green Invoice) document so it can be attached to an email.
//
// The CRM stores a *viewer* URL on the invoice row (קישור_חשבונית), e.g.
//   https://app.greeninvoice.co.il/ext/d/{docId}
// which is NOT a direct PDF. To get the actual PDF we:
//   1. extract the Morning document id from the stored URL,
//   2. authenticate against the Morning API,
//   3. GET /documents/{id} to obtain a fresh signed download URL (url.origin),
//   4. fetch that URL (Bearer) to receive the PDF bytes.
//
// Secrets (MORNING_API_ID / MORNING_API_SECRET) are read from env on the
// server only and never logged.

const MORNING_API_BASE = 'https://api.greeninvoice.co.il/api/v1';
// Morning retired /account/token (Oct 2026) — tokens now come from its OAuth endpoint.
const MORNING_TOKEN_URL = 'https://api.morning.co/idp/v1/oauth/token';

export async function getMorningToken(): Promise<string> {
  const apiId = process.env.MORNING_API_ID ?? '';
  const apiSecret = process.env.MORNING_API_SECRET ?? '';
  if (!apiId || !apiSecret) throw new Error('שירות מורנינג אינו מוגדר (MORNING_API_ID / MORNING_API_SECRET)');

  const res = await fetch(MORNING_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: apiId, client_secret: apiSecret }),
  });
  if (!res.ok) throw new Error(`Morning auth failed: ${res.status}`);
  const data = await res.json();
  if (!data.accessToken) throw new Error('No token in Morning auth response');
  return data.accessToken as string;
}

// Pull the Morning document id out of whatever URL form is stored:
//   - viewer URL .../ext/d/{docId}
//   - download URL ...?d={docId}
//   - API URL .../documents/{docId}
export function extractMorningDocId(raw: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;

  // Stored value may be a JSON blob {he, origin} (legacy) — unwrap first.
  let urlStr = trimmed;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, string>;
      urlStr = parsed.he ?? parsed.origin ?? Object.values(parsed)[0] ?? '';
    } catch { /* fall through and try as a plain URL */ }
  }

  try {
    const u = new URL(urlStr);
    const d = u.searchParams.get('d');
    if (d) return d;
    const segs = u.pathname.split('/').filter(Boolean);
    const dIdx = segs.lastIndexOf('d');
    if (dIdx >= 0 && segs[dIdx + 1]) return segs[dIdx + 1];
    const docIdx = segs.lastIndexOf('documents');
    if (docIdx >= 0 && segs[docIdx + 1]) return segs[docIdx + 1];
    return segs[segs.length - 1] || null;
  } catch {
    return null;
  }
}

// Only ever fetch PDFs from the Morning/GreenInvoice domain over HTTPS — guards
// against a tampered stored URL causing the Bearer token to leak to an
// arbitrary host (SSRF).
function assertMorningHost(downloadUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    throw new Error('Invalid Morning download URL');
  }
  // Exact domain or a real subdomain — a bare endsWith() would also accept
  // look-alike hosts such as "evilgreeninvoice.co.il".
  const host = parsed.hostname.toLowerCase();
  const isMorningHost = host === 'greeninvoice.co.il' || host.endsWith('.greeninvoice.co.il');
  if (parsed.protocol !== 'https:' || !isMorningHost) {
    throw new Error(`Refusing non-Morning host: ${parsed.hostname}`);
  }
  return parsed;
}

export interface MorningPdf {
  buffer: Buffer;
  filename: string;
}

// Fetches the PDF bytes for an already-issued document. `storedUrl` is the
// value of חשבוניות.קישור_חשבונית. `invoiceNumber` is used only for the
// suggested filename. Throws (Hebrew/English) on any failure — the caller
// decides how to surface it.
export async function fetchMorningInvoicePdf(
  storedUrl: string,
  invoiceNumber?: string | null,
): Promise<MorningPdf> {
  const docId = extractMorningDocId(storedUrl);
  if (!docId) throw new Error('לא ניתן לחלץ מזהה מסמך מהקישור');

  const token = await getMorningToken();

  // Ask Morning for the document → fresh signed download URL (url.origin).
  const docRes = await fetch(`${MORNING_API_BASE}/documents/${encodeURIComponent(docId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!docRes.ok) {
    const body = await docRes.text().catch(() => '');
    throw new Error(`Morning document lookup failed ${docRes.status}: ${body.slice(0, 200)}`);
  }
  const doc = await docRes.json();
  const downloadUrl: string | undefined = doc?.url?.origin ?? doc?.url?.he;
  // Safe diagnostic (no secrets/signed URLs/query params) — pinpoints why the
  // download URL is missing/rejected before the PDF fetch. Attached to any
  // error thrown below so the route can surface it in the JSON response.
  const chosenField = doc?.url?.origin ? 'url.origin' : doc?.url?.he ? 'url.he' : 'none';
  let host = 'none';
  if (downloadUrl) { try { host = new URL(downloadUrl).hostname; } catch { host = 'unparseable'; } }
  const diag = {
    status: docRes.status,
    docKeys: Object.keys(doc ?? {}),
    urlKeys: Object.keys(doc?.url ?? {}),
    chosenField,
    host,
  };
  console.error('[invoice-pdf] doc lookup', JSON.stringify(diag));

  if (!downloadUrl) {
    const e = new Error('תגובת מורנינג אינה כוללת קישור הורדה למסמך') as Error & { diag?: unknown };
    e.diag = diag;
    throw e;
  }

  let parsed: URL;
  try {
    parsed = assertMorningHost(downloadUrl);
  } catch (err) {
    const e = (err instanceof Error ? err : new Error(String(err))) as Error & { diag?: unknown };
    e.diag = diag;
    throw e;
  }

  // The url.origin/he link from GET /documents/{id} is a *signed* download URL
  // — auth is carried in its query token. Sending an extra Authorization header
  // makes Morning serve an HTML viewer page instead of the PDF bytes, so we
  // fetch it WITHOUT the Bearer header.
  const pdfRes = await fetch(parsed.toString());

  // Safe diagnostic on the actual PDF fetch (no signed URLs / query params).
  const contentType = pdfRes.headers.get('content-type') ?? 'none';
  let redirectedHost = 'none';
  try { redirectedHost = new URL(pdfRes.url).hostname; } catch { /* ignore */ }
  const fetchDiag = {
    ...diag,
    pdfStatus: pdfRes.status,
    contentType,
    redirected: pdfRes.redirected,
    redirectedHost,
  };
  console.error('[invoice-pdf] pdf fetch', JSON.stringify(fetchDiag));

  if (!pdfRes.ok) {
    const e = new Error(`Morning PDF download failed ${pdfRes.status}`) as Error & { diag?: unknown };
    e.diag = fetchDiag;
    throw e;
  }
  // Morning's url.origin/he may resolve to an HTML viewer page rather than the
  // PDF bytes. Treat a non-PDF content-type as a failure so it surfaces in the
  // diagnostic instead of streaming an HTML "PDF" the browser can't open.
  if (!contentType.toLowerCase().includes('pdf')) {
    const e = new Error(`Morning download returned non-PDF content-type: ${contentType}`) as Error & { diag?: unknown };
    e.diag = fetchDiag;
    throw e;
  }

  const buffer = Buffer.from(await pdfRes.arrayBuffer());
  const safeNumber = (invoiceNumber ?? docId).toString().replace(/[^\w.-]+/g, '_');
  return { buffer, filename: `invoice-${safeNumber}.pdf` };
}
