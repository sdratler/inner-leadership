import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { parseEnvironment } from "./lib/env/schema.ts";
import { securityHeaders } from "./lib/security/headers.ts";
import { parseIdentityConfig } from "./features/identity/config.ts";
import { runtimePublicConsent } from "./features/forms/pre-enrollment/consent.ts";
import { ownerPreviewConfig } from "./features/forms/pre-enrollment/owner-preview.ts";
import { intakeStaffEntry } from "./features/forms/pre-enrollment/public-origin.ts";
import { clientReturnPath, parentReturnPath, practitionerDetailReturnPath, practitionerReturnPath } from "./features/identity/login-return.ts";
import { groupInterestCandidateEnabled } from "./features/group-interest/candidate.ts";
import { trip390SkillFiles } from "./features/group-application/academy-trip390-learning-assets.ts";
import { publicGroupApplicationEnvironmentEnabled } from "./features/group-application/candidate.ts";
import { canonicalForwardedRequest } from "./features/integration/canonical-forwarded-request.ts";
import { seminarPublicPath } from "./features/seminar/config.ts";
import { individualTripReleasePath,individualTripPublicAsset } from './features/individual-trips/route-admission.ts';
import { currentTripPublicConfig } from './features/individual-trips/public-photo.ts';
import { tripPortalUrl } from './features/individual-trips/metadata.ts';

const intakeIdentityRoutes = new Set([
  "/api/identity/csrf", "/api/identity/login", "/api/identity/session",
  "/api/identity/logout", "/api/identity/logout-all", "/api/identity/invites/accept",
  "/api/identity/reset/request", "/api/identity/reset/complete",
]);
const publicBrandAndFontAssets = new Set([
  // Exact approved Academy login/PWA logo; no private media path is opened.
  "/groups/brand/jlfa-logo-locked-v1.png",
  "/intake-brand/life-skills-logo.png", "/intake-brand/bna-logo.png",
  "/intake-brand/Heebo-wght.ttf", "/intake-brand/FrankRuhlLibre-wght.ttf",
  "/fonts/Heebo-wght.ttf", "/fonts/FrankRuhlLibre-wght.ttf",
]);
const pwaPublicAssets = new Set(["/life-skills-sw.js","/pwa/icon-192.png","/pwa/icon-512.png"]);
export function publicStaticAsset(pathname: string, method: string): boolean {
  return (method === "GET" || method === "HEAD") &&
    (publicBrandAndFontAssets.has(pathname) || pwaPublicAssets.has(pathname) ||
      /^\/(he|en)\/pwa\/(parent|client|practitioner)\/manifest\.webmanifest$/.test(pathname));
}
/** This gate does not replace token, identity, role or CSRF checks in each route. */
export function intakeReleasePath(pathname: string, input: Record<string,string|undefined>): boolean {
  const allowed = /^\/(he|en)\/intake(?:\/staff)?\/?$/.test(pathname) ||
    pathname === "/auth/invite" || pathname === "/auth/reset" ||
    pathname === "/api/intake" || pathname === "/api/intake/staff" || intakeIdentityRoutes.has(pathname);
  if (!allowed) return false;
  try {
    const origin = new URL(input.LS_APP_ORIGIN ?? "");
    const synthetic = input.NODE_ENV === "development" && input.LS_INTAKE_SYNTHETIC_LOOPBACK === "true" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
    if (input.LS_INTAKE_REAL_DATA_RELEASE !== "true" && !synthetic) return false;
    parseIdentityConfig(input);
    runtimePublicConsent(input.LS_INTAKE_PUBLIC_CONSENT_JSON);
    return true;
  } catch { return false; }
}
export function groupApplicationReleasePath(pathname:string,input:Record<string,string|undefined>):boolean{
 // Inquiry-mailbox confirmation shares only the historical public transport.
 // Its strict purpose/action and old founder permission remain in the handler;
 // neither this path admission nor a mailbox token grants account access.
 const founderPath=(input.LS_ACADEMY_FREE_REGISTRATION_ENABLED==='true'||input.LS_ACADEMY_INQUIRY_EMAIL_CONTROL_ENABLED==='true')&&(pathname==='/api/public/academy-founder'||/^\/(he|en)\/florida\/confirm-interest\/?$/.test(pathname));
 const allowed=founderPath||pathname==="/api/public/group-applications"||
  (input.LS_BNA_INQUIRY_ENABLED==='true'&&(pathname==='/api/public/bna-inquiries'||input.LS_BNA_COOP_INQUIRY_ENABLED==='true'&&pathname==='/api/public/bna-coop-inquiries'||input.LS_BNA_SUPPORT_INQUIRY_ENABLED==='true'&&pathname==='/api/public/bna-support-inquiries'||input.LS_BNA_PREFERENCES_ENABLED==='true'&&pathname==='/api/public/bna-preferences'))||
  /^\/(he|en)\/florida(?:\/(?:torah-mornings|private-fishing|apply|pricing))?\/?$/.test(pathname)||
  /^\/(he|en)\/florida\/stages\/(?:foundation|independent|advanced|leadership)\/?$/.test(pathname);
 if(!allowed||!publicGroupApplicationEnvironmentEnabled(input))return false;
 try{parseIdentityConfig(input);return true;}catch{return false;}
}
export function groupApplicationPublicAsset(pathname:string,method:string,input:Record<string,string|undefined>):boolean{
 if(method!=="GET"&&method!=="HEAD")return false;
 const allowed=trip390SkillFiles.some(asset=>asset.filePath===pathname)||pathname==="/groups/academy/prereg-approved-square-20261023.png"||/^\/groups\/academy\/hero-owner03-(?:desktop|mobile)-(?:en|he)\.png$/.test(pathname)||/^\/groups\/academy\/scenes\/(?:foundation|habitat|advanced|advanced-mobile|leadership|locations|form|freshwater|freshwater-mobile|independent|independent-mobile)\.webp$/.test(pathname)||pathname==="/groups/academy/hero-desktop-wide-20261019.png"||pathname==="/groups/academy/hero-desktop-selected-20261018.png"||pathname==="/groups/academy/hero-mobile-selected-20261018.png"||pathname==="/groups/academy/hero-desktop-20261018.png"||pathname==="/groups/academy/hero-mobile-20261018.png"||pathname==="/groups/brand/life-skills-logo.png"||pathname==="/groups/brand/jlfa-logo-locked-v1.png"||/^\/groups\/private\/(?:skill-(?:0[1-9]|1[0-2])\.webp|founder-boy-hero-(?:en|he)-(?:desktop|mobile)\.png|private-hero-text-free-(?:desktop|mobile)\.webp)$/.test(pathname)||pathname==="/groups/people/founder-grass-group.webp"||pathname==="/groups/people/founder-head.jpg"||pathname==="/groups/testimonials/l-bars-2024.png"||pathname==="/groups/sponsor/meir-bunny.png"||
  /^\/groups\/projects\/LS-PROJECT-(?:01-group\.jpg|02-making\.png|03-3d-printer\.png|04-working-together\.png|05-woodwork\.png|06-guided-conversation\.png|07-music\.png|08-electronics\.png|09-wood-art\.png)$/.test(pathname);
 if(!allowed||!publicGroupApplicationEnvironmentEnabled(input))return false;
 try{parseIdentityConfig(input);return true;}catch{return false;}
}
function decorate(response: NextResponse, headers: Record<string,string>): NextResponse {
  for (const [key,value] of Object.entries(headers)) response.headers.set(key,value);
  return response;
}
function constantTimeEqual(left: string, right: string): boolean {
  let mismatch = left.length ^ right.length;
  const length = Math.max(left.length,right.length);
  for (let index=0;index<length;index++) mismatch |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  return mismatch === 0;
}
function isolatedPreviewAuthorized(request: NextRequest, expected: string | undefined): boolean {
  const header=request.headers.get("authorization");
  if (!expected || !header?.startsWith("Basic ")) return false;
  try {
    const decoded=atob(header.slice(6)); const separator=decoded.indexOf(":");
    return separator>0 && constantTimeEqual(decoded.slice(0,separator),"preview") && constantTimeEqual(decoded.slice(separator+1),expected);
  } catch { return false; }
}
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  let env: ReturnType<typeof parseEnvironment>;
  try { env = parseEnvironment(process.env); } catch {
    return decorate(NextResponse.json({ ok:false, error:{ code:"UNAVAILABLE" }, requestId:crypto.randomUUID() },{status:503}), securityHeaders(nonce,false,false));
  }
  const pathname = request.nextUrl.pathname;
  const publicGallery = process.env.LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED === 'true' &&
    /^\/(en|he)\/florida(?:\/trips)?\/?$/.test(pathname);
  const gallery = publicGallery ? (request.headers.get('x-jlfa-public-site') === 'bna-v1' ? 'gateway' : 'native') : undefined;
  const headers = securityHeaders(nonce, env.NODE_ENV === "development", env.LS_APP_ORIGIN.startsWith("https:"), gallery);
  const tripsPath=individualTripReleasePath(pathname,process.env);
  const sundayInquiryPage=/^\/(en|he)\/florida\/trips\/keys\/?$/.test(pathname);
  if((sundayInquiryPage||/^\/(en|he)\/trips(?:\/|$)/.test(pathname)||/^\/api\/individual-trips(?:\/|$)/.test(pathname)||/^\/(en|he)\/florida\/trips\/?$/.test(pathname))&&!tripsPath)return decorate(new NextResponse(null,{status:404}),headers);
  if (pathname === "/fish" || pathname === "/fish/") {
    if (!["GET", "HEAD"].includes(request.method)) return decorate(new NextResponse(null, { status:405 }),headers);
    return decorate(NextResponse.redirect(new URL("/en/florida/seminar",env.LS_APP_ORIGIN)),headers);
  }
  // Retire this public form before React streaming can commit a 200 response.
  // Release flags, query strings and HTTP methods cannot reopen the old route.
  if (/^\/(he|en)\/groups\/apply(?:\/|$)/.test(pathname)) {
    return decorate(new NextResponse(null, { status: 404 }), headers);
  }
  const canonicalOrigin = new URL(env.LS_APP_ORIGIN);
  const requestHost = (request.headers.get("host") ?? request.nextUrl.host).trim().toLowerCase();
  // Private rendered data needs the same transport fence as its APIs. Keep
  // public intake/login and foundation preview outside this data-page selector.
  // The explicitly synthetic sample retains its separate preview perimeter and
  // ordinary role gate; it cannot load operational aggregates or real records.
  const privateDataPage = sundayInquiryPage||/^\/(he|en)\/(?:trips|app|family|workspace|parent|client|practitioner|attendance|calendar|checkins|commitments|forms|goals|home-practice|payments|progress|resources|updates)(?:\/|$)/.test(pathname)||/^\/api\/individual-trips(?:\/|$)/.test(pathname);
  // These data pages/APIs depend on strict canonical HTTPS forwarding. Validate the original
  // transport before the request-header rewrite below can hide an invalid chain.
  // Forwarding never grants a session, role, case or audience permission.
  if (privateDataPage || ["/api/goals", "/api/commitments", "/api/home-practice", "/api/checkins", "/api/updates", "/api/owner-digest", "/api/community-threads", "/api/provider-index", "/api/provider-referrals", "/api/private/contact-acquisition", "/api/private/acquisition/call-events", "/api/private/group-interest", "/api/private/group-placement", "/api/private/group-applications", "/api/private/group-applications/founder", "/api/private/bna-inquiries", "/api/private/bna-preferences", "/api/private/bna-optional-calendar", "/api/private/bna-mailbox-replies", "/api/private/owner-305-conversations"].includes(pathname)||/^\/api\/(?:notifications|marketing)(?:\/|$)/.test(pathname)) {
    try {
      if (request.nextUrl.hash || requestHost !== canonicalOrigin.host.toLowerCase()) throw new Error("invalid transport");
      if (request.headers.has("x-forwarded-proto") || request.headers.has("x-forwarded-host")) {
        canonicalForwardedRequest(request.clone(), env.LS_APP_ORIGIN);
      } else if (request.nextUrl.protocol !== canonicalOrigin.protocol) throw new Error("invalid transport");
    } catch {
      return decorate(NextResponse.json({ ok: false, error: { code: "UNAVAILABLE" }, requestId: crypto.randomUUID() }, { status: 503 }), headers);
    }
  }
  if (process.env.LS_PRIVATE_APP_ENABLED !== "true" && intakeReleasePath("/en/intake/staff", process.env)) {
    try {
      const entry = intakeStaffEntry(request, process.env);
      if (entry) return decorate(NextResponse.redirect(entry), headers);
    } catch { return decorate(new NextResponse(null, { status: 503 }), headers); }
  }
  // Only named public assets bypass app gates. No wildcard, directory listing,
  // private record, image proxy or remote image fetch is opened.
  if (publicStaticAsset(pathname, request.method) || groupApplicationPublicAsset(pathname,request.method,process.env)) {
    return decorate(NextResponse.next(), headers);
  }
  const intakePath = intakeReleasePath(pathname, process.env);
  const groupApplicationPath=groupApplicationReleasePath(pathname,process.env) || seminarPublicPath(pathname,request.method)||tripsPath||individualTripPublicAsset(pathname,request.method,process.env);
  const ownerPreviewPath = /^\/(he|en)\/preview\/intake\/?$/.test(pathname) || pathname === "/api/intake-preview";
  if (ownerPreviewPath && !ownerPreviewConfig(process.env)) return decorate(new NextResponse(null,{status:404}),headers);
  if (intakePath && ["/auth/invite", "/auth/reset"].includes(pathname)) {
    if (request.nextUrl.search) return decorate(new NextResponse(null,{status:404}),headers);
    // A fragment is retained by the browser during this redirect; it never reaches the server.
    const destination = new URL("/he/login", env.LS_APP_ORIGIN);
    destination.searchParams.set("mode", pathname.endsWith("invite") ? "invite" : "reset");
    return decorate(NextResponse.redirect(destination),headers);
  }
  // Respondent credentials belong only in fragments, not query strings.
  if (/^\/(he|en)\/intake\/?$/.test(pathname) && request.nextUrl.search) {
    return decorate(new NextResponse(null,{status:404}),headers);
  }
  // The synthetic gallery is a development-only review surface. Deny it before
  // React streaming begins so production returns an actual 404 status.
  const developmentGallery = /^\/(he|en)\/dev\/ui(?:\/|$)/.test(pathname);
  if (developmentGallery && env.NODE_ENV !== "development") {
    return decorate(new NextResponse(null,{status:404}),headers);
  }
  // The private application has its own explicit server-side gate. Foundation
  // preview never opens authenticated application or domain API routes.
  const privatePath = pathname === "/api/private-notes" || /^\/api\/(?:private|identity|calendar|attendance|checkins|commitments|community-posts|community-reply|community-drafts|community-settings|community-threads|content-voice|forms|goals|home-practice|marketing|notifications|owner-digest|payments|progress|prospects|provider-index|provider-referrals|resources|sessions|updates)(?:\/|$)/.test(pathname) ||
    /^\/(he|en)(?:\/?$|\/(?:login|app|family|workspace|parent|client|practitioner|attendance|calendar|checkins|commitments|forms|goals|home-practice|payments|progress|resources|sample|updates)(?:\/|$))/.test(pathname);
  const privateMode = process.env.LS_PRIVATE_APP_ENABLED === "true";
  // Preserve the accepted standalone identity preview independently of the full
  // portal flag. Identity runtime configuration and all auth checks still apply.
  const identityPreview = /^\/api\/identity(?:\/|$)/.test(pathname) && env.LS_APP_MODE === "foundation_preview";
  const health = pathname === "/api/health";
  const robots = pathname === "/robots.txt";
  const isolatedPreview = env.LS_APP_MODE === "isolated_preview";
  const isolatedPreviewPage = pathname === "/" || /^\/(he|en)\/preview(?:\/|$)/.test(pathname);
  // Railway may retain its internal service hostname in nextUrl even when the
  // edge-routed Host is the registered custom domain. Host/proto select the
  // perimeter only; identity, role and case authorization still gate data.
  const requestProtocol = (request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.slice(0, -1)).split(",", 1)[0]!.trim().toLowerCase();
  const canonicalPrivateOrigin = requestProtocol === canonicalOrigin.protocol.slice(0, -1) &&
    requestHost === canonicalOrigin.host.toLowerCase();
  // Preserve the owner-review perimeter on the Railway/service hostname while
  // allowing the registered custom origin to use the real identity + role gate.
  const isolatedPreviewPerimeter = isolatedPreview && !canonicalPrivateOrigin;
  if (isolatedPreviewPerimeter && !intakePath && !groupApplicationPath && !ownerPreviewPath && !health && !robots && !isolatedPreviewAuthorized(request,env.LS_PREVIEW_ACCESS_KEY)) {
    const response=NextResponse.json({ok:false,error:{code:"UNAUTHENTICATED"},requestId:crypto.randomUUID()},{status:401});
    response.headers.set("WWW-Authenticate",'Basic realm="Life Skills private preview", charset="UTF-8"');
    return decorate(response,headers);
  }
  if (isolatedPreviewPerimeter && !intakePath && !groupApplicationPath && !ownerPreviewPath && !health && !robots && !privatePath && !isolatedPreviewPage) {
    return decorate(new NextResponse(null,{status:404}),headers);
  }
  if (isolatedPreview && canonicalPrivateOrigin && !ownerPreviewPath && /^\/(he|en)\/preview(?:\/|$)/.test(pathname)) {
    return decorate(new NextResponse(null,{status:404}),headers);
  }
  if (!intakePath && !groupApplicationPath && !ownerPreviewPath && ((privatePath && !privateMode && !identityPreview) || (!privatePath && pathname !== "/" && !health && !robots && env.LS_APP_MODE !== "foundation_preview" && !isolatedPreviewPerimeter))) {
    return decorate(NextResponse.json({ ok:false, error:{code:"UNAVAILABLE"}, requestId:crypto.randomUUID() }, {status:503}),headers);
  }
  // The public gateway forwards exact landing/apply requests and their query.
  // Resolve the two named representations to local files without an image proxy.
  if (/^\/(en|he)\/florida(?:\/apply)?\/?$/.test(pathname) && request.nextUrl.searchParams.has("academy-image")) {
    const asset = trip390SkillFiles.find(item => item.src === request.nextUrl.search);
    if (!asset || !canonicalPrivateOrigin || !groupApplicationPath || (request.method !== "GET" && request.method !== "HEAD")) {
      return decorate(new NextResponse(null, {status:404}), headers);
    }
    // A rewrite can turn an internal image into a second TLS request when
    // Next normalizes a loopback hostname. Read only the matched catalog file.
    try {
      const bytes = readFileSync(join(process.cwd(), "public", asset.filePath));
      return decorate(new NextResponse(request.method === "HEAD" ? null : bytes, {
        headers: {"Content-Type": "image/png", "Content-Length": String(bytes.length)},
      }), headers);
    } catch {
      return decorate(new NextResponse(null, {status: 503}), headers);
    }
  }
  if (pathname === "/") return decorate(NextResponse.redirect(new URL(isolatedPreviewPerimeter ? "/he/preview" : privateMode ? "/he/login" : "/he/foundation", request.url)),headers);
  const apply = /^\/(en|he)\/florida\/apply\/?$/.exec(pathname);
  if (apply && groupApplicationPath && process.env.LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED === 'true') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return decorate(new NextResponse(null,{status:405}),headers);
    const locale = apply[1] === 'he' ? 'he' : 'en';
    if (!currentTripPublicConfig(locale)) return decorate(new NextResponse(null,{status:404}),headers);
    return decorate(NextResponse.redirect(tripPortalUrl(locale)),headers);
  }
  const inbound = new Headers(request.headers);
  // Never forward a caller-supplied return path into the private layout.
  inbound.delete("x-ls-practitioner-return");
  inbound.delete("x-ls-parent-return");
  inbound.delete("x-ls-client-return");
  const practitionerPage = /^\/(he|en)\/app\/(calendar|clients|practice)\/?$/.exec(pathname);
  if (practitionerPage) {
    const locale = practitionerPage[1] as "he" | "en";
    const page = practitionerPage[2] as "calendar" | "clients" | "practice";
    const query: Record<string, string | undefined> = {};
    for (const key of page === "calendar" ? ["date", "view", "caseId", "context", "mode", "taskId"] : page === "practice" ? ["caseId", "audienceId", "assignmentId", "section"] : ["section", "filter", "leadId", "personId", "mode", "page", "search", "stage", "language", "due"]) {
      const values = request.nextUrl.searchParams.getAll(key);
      query[key] = values.length === 1 ? values[0] : undefined;
    }
    inbound.set("x-ls-practitioner-return", practitionerReturnPath(locale, page, query));
  }
  const practitionerDetail=/^\/(he|en)\/app\/(?:marketing|feedback|reports|forms|resources|group-applications(?:\/journey-preview)?|settings(?:\/[^/]+)?|cases\/[^/]+\/sessions(?:\/[^/]+)?)$/.exec(pathname)
    ??(groupInterestCandidateEnabled()?/^\/(he|en)\/app\/group-interest$/.exec(pathname):null);
  if(practitionerDetail){
    const query:Record<string,string|undefined>={};
      for(const key of ['mode','date','view','caseId','audienceId','appointmentId','context','section','filter','month','layout','channel','state','from','to','publication','language','placement','approval','search','page','threadId','communityView','collection','concept','cycle','program','inquiryId']){const values=request.nextUrl.searchParams.getAll(key);query[key]=values.length===1?values[0]:undefined;}
    inbound.set('x-ls-practitioner-return',practitionerDetailReturnPath(practitionerDetail[1] as 'en'|'he',pathname,query));
  }
  const parentPage = /^\/(he|en)\/family(?:\/|$)/.exec(pathname);
  if (parentPage) {
    const query: Record<string, string | undefined> = {};
    for (const key of ["caseId", "date", "view", "audienceId", "assignmentId", "practiceVersionId", "section"]) {
      const values = request.nextUrl.searchParams.getAll(key);
      query[key] = values.length === 1 ? values[0] : undefined;
    }
    inbound.set("x-ls-parent-return", parentReturnPath(parentPage[1] as "he" | "en", pathname, query));
  }
  const clientPage = /^\/(he|en)\/client(?:\/|$)/.exec(pathname);
  if (clientPage) {
    const query: Record<string, string | undefined> = {};
    for (const key of ["caseId", "date", "view", "audienceId", "assignmentId", "section"]) {
      const values = request.nextUrl.searchParams.getAll(key);
      query[key] = values.length === 1 ? values[0] : undefined;
    }
    inbound.set("x-ls-client-return", clientReturnPath(clientPage[1] as "he" | "en", pathname, query));
  }
  // Do not trust caller-supplied nonce or request identifiers.
  inbound.set("x-nonce",nonce); inbound.set("Content-Security-Policy",headers["Content-Security-Policy"] ?? "default-src 'none'");
  inbound.set("x-request-id",crypto.randomUUID());
  const configuredOrigin = new URL(env.LS_APP_ORIGIN);
  inbound.set("x-forwarded-proto",configuredOrigin.protocol.slice(0,-1));
  inbound.set("x-forwarded-host",request.headers.get("host") ?? configuredOrigin.host);
  return decorate(NextResponse.next({ request: { headers: inbound } }),headers);
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
