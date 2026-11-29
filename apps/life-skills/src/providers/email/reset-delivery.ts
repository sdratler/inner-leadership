import type { IdentityStore } from "../../features/identity/store.ts";
import type { IdentityConfig } from "../../features/identity/config.ts";
import type { IdentityClock } from "../../features/identity/types.ts";
import { processResetRequest, dispatchOneAuthMail } from "./dispatch.ts";
import { GmailAuthTransport, parseGmailAuthConfig } from "./gmail.ts";

interface ResetRuntime { store: IdentityStore; config: IdentityConfig; clock: IdentityClock; }
type Schedule = (callback: () => Promise<void>) => void;
/** Only an already accepted, CSRF/rate-limited reset request can schedule its own mail.
 * No queue-wide drain, scheduler, recipient override, account creation, or fallback provider.
 * The response stays uniform; account eligibility and provider work happen after it is sent.
 */
export async function scheduleResetDelivery(request: Request, response: Response, runtime: ResetRuntime,
  env: Record<string, string | undefined>, schedule: Schedule): Promise<void> {
  const url = new URL(request.url);
  const registration = url.pathname === '/api/individual-trips/register';
  const recovery = (registration || url.pathname === '/api/individual-trips/resend') && url.origin === runtime.config.origin &&
    env.LS_INDIVIDUAL_TRIPS_ENABLED === 'true' && env.LS_INDIVIDUAL_TRIPS_WORKSPACE_ID === runtime.config.workspaceId;
  if (env.LS_AUTH_EMAIL_ENABLED !== "true" || env.LS_AUTH_EMAIL_PROVIDER !== "gmail" ||
      request.method !== "POST" || (!recovery && url.pathname !== "/api/identity/reset/request") || response.status !== 202) return;
  const body = await response.clone().json();
  if (body?.ok !== true || body?.data?.accepted !== true || typeof body?.requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.requestId)) return;
  const requestId: string = body.requestId;
  // A bounded presentation preference, never used for identity, recipient or authorization.
  const locale = request.headers.get("x-ls-locale") === "he" ? "he" : "en";
  // A fixed presentation/return preference only. Eligibility, recipient and
  // reset-token authority stay with the existing native reset dispatcher.
  const entry=recovery?'fishing-trips':request.headers.get('x-ls-auth-context');
  const fishing=env.LS_INDIVIDUAL_TRIPS_ENABLED==='true'&&typeof runtime.config.workspaceId==='string'&&env.LS_INDIVIDUAL_TRIPS_WORKSPACE_ID===runtime.config.workspaceId&&(entry==='fishing-trips'||entry==='fishing-trips-owner');
  schedule(async () => {
    try {
      const config = parseGmailAuthConfig(env), provider = new GmailAuthTransport(config,fetch,fishing?'JLFA Office':'Life Skills');
      const outboxId = await processResetRequest(runtime.store, runtime.config, runtime.clock, requestId);
      if (!outboxId) return;
      const transport = {
        nonIdempotent: true as const,
        send: async (message: Parameters<GmailAuthTransport["send"]>[0]) => {
          const line = message.text.split("\n").find(value => value.startsWith(runtime.config.origin + "/auth/reset#token="));
          if (!line) throw new Error("AUTH_RESET_LINK_INVALID");
          const link = new URL(line);
          if (link.origin !== runtime.config.origin || link.pathname !== "/auth/reset" || link.search ||
              !/^#token=[A-Za-z0-9_-]+$/.test(link.hash)) throw new Error("AUTH_RESET_LINK_INVALID");
          // The shared account entry supports practitioner, parent and adult-client accounts.
          link.pathname = `/${locale}/login`; link.search = fishing?new URLSearchParams({mode:'reset',next:`/${locale}/trips${entry==='fishing-trips-owner'?'/owner':''}`}).toString():"?mode=reset";
          let subject = fishing?(locale==='he'?'האקדמיה לדיג — איפוס סיסמה':'Fishing Academy — reset your password'):locale === "he" ? "כישורי חיים — איפוס סיסמה" : "Life Skills — reset your password";
          let text = locale === "he"
            ? `התקבלה בקשה לאיפוס הסיסמה לחשבון כישורי חיים.\n\n${link.href}\n\nהקישור תקף ל־15 דקות. בחרו סיסמה חדשה בת 6 תווים לפחות. אין להעביר הודעה זו. אם לא ביקשתם איפוס, התעלמו ממנה.`
            : `You requested a password reset for your Life Skills account.\n\n${link.href}\n\nThis link expires in 15 minutes. Choose a new password of at least 6 characters, then sign in. Do not forward this email. If you did not request a reset, ignore it.`;
          if(fishing)text=text.replaceAll('כישורי חיים','האקדמיה לדיג').replaceAll('Life Skills','Fishing Academy');
          if(registration && recovery){
            const signIn = new URL(link.href);
            signIn.hash = ''; signIn.searchParams.delete('mode');
            subject = locale==='he'?'האקדמיה לדיג — פרטי ההרשמה שלכם':'Fishing Academy — review your registration';
            text = locale==='he' ?
              `היכנסו עם הסיסמה הקיימת כדי לעיין בטופס ההרשמה שנשלח לכתובת זו.\n\n${signIn.href}\n\nשכחתם את הסיסמה? הקישור הבא מאפשר לבחור סיסמה חדשה תוך 15 דקות.\n\n${link.href}\n\nשמרו את הקישור פרטי. אם הטופס אינו שלכם, אפשר להתעלם מההודעה.` :
              `Sign in with your existing password to review the Fishing registration submitted for this email.\n\n${signIn.href}\n\nForgot your password? This private link lets you choose a new one for the next 15 minutes.\n\n${link.href}\n\nKeep this email private. If you did not submit the form, you can ignore it.`;
          }
          return provider.send({ ...message, subject, text });
        }
      };
      const result = await dispatchOneAuthMail(runtime.store, runtime.config, runtime.clock, transport, config.from, outboxId);
      if (result === "failed" || result === "retry") console.error("AUTH_RESET_DELIVERY_FAILED");
    } catch { console.error("AUTH_RESET_DELIVERY_FAILED"); }
  });
}
