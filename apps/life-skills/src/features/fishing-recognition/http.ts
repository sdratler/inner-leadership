import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../lib/errors.ts";
import {
  failureResponse,
  readJson,
  successResponse,
} from "../../lib/http/json.ts";
import { SESSION_COOKIE } from "../../lib/security/session.ts";
import {
  verifyCsrfToken,
  verifyMutationOrigin,
} from "../../lib/security/csrf.ts";
import {
  enforceRateLimit,
  opaqueRateLimitKey,
  type RateLimitStore,
} from "../../lib/security/rate-limit.ts";
import type { IdentitySessions } from "../identity/session-adapter.ts";
import { tripCookie } from "../individual-trips/http.ts";
import {
  RECOGNITION_API,
  recognitionCommand,
  recognitionUpload,
} from "./contract.ts";
import type { FishingRecognition } from "./service.ts";

function secure(response: Response) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  response.headers.set(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; sandbox",
  );
  return response;
}
export class FishingRecognitionHttp {
  constructor(
    private readonly deps: {
      service: FishingRecognition;
      sessions: IdentitySessions;
      limits: RateLimitStore;
    },
  ) {}
  async handle(request: Request) {
    const requestId = randomUUID(),
      { service, sessions, limits } = this.deps;
    const config = service.trips.identity;
    const limit = (key: string, max: number) =>
      enforceRateLimit(
        limits,
        opaqueRateLimitKey("fishing-recognition:" + key, config.rateLimitKey),
        max,
        60000,
      );
    try {
      const url = new URL(request.url),
        path = url.pathname;
      if (!config.enabled || url.origin !== config.origin)
        throw new AppError("NOT_FOUND");
      const media = new RegExp(
        "^" +
          RECOGNITION_API +
          "/(public/)?media/([0-9a-f-]{36})/([0-9a-f-]{36})$",
      ).exec(path);
      if (
        media &&
        (!z.uuid().safeParse(media[2]).success ||
          !z.uuid().safeParse(media[3]).success)
      )
        throw new AppError("NOT_FOUND");
      const publicRead =
        path === RECOGNITION_API + "/public" || Boolean(media?.[1]);
      const parameters = [...url.searchParams.keys()];
      if (
        url.search &&
        (path !== RECOGNITION_API ||
          request.method !== "GET" ||
          new Set(parameters).size !== parameters.length ||
          parameters.some(
            (key) =>
              !["childId", "departureId"].includes(key) ||
              !z.uuid().safeParse(url.searchParams.get(key)).success,
          ))
      )
        throw new AppError("INVALID_REQUEST");
      if (publicRead) {
        if (request.method !== "GET" && !(media && request.method === "HEAD"))
          throw new AppError("NOT_FOUND");
        await limit("public", 100);
        if (!media)
          return secure(
            successResponse(
              { cards: await service.publicHighlights() },
              requestId,
            ),
          );
        const bytes = await service.media(null, media[2]!, media[3]!);
        return secure(
          new Response(
            request.method === "HEAD" ? null : new Uint8Array(bytes),
            {
              headers: {
                "Content-Type": "image/webp",
                "Content-Length": String(bytes.length),
                "Content-Disposition": 'inline; filename="recognition.webp"',
              },
            },
          ),
        );
      }
      if (
        !media &&
        ![
          RECOGNITION_API,
          RECOGNITION_API + "/upload",
          RECOGNITION_API + "/history",
        ].includes(path)
      )
        throw new AppError("NOT_FOUND");
      if (
        media
          ? !["GET", "HEAD"].includes(request.method)
          : path === RECOGNITION_API
            ? !["GET", "POST"].includes(request.method)
            : request.method !== "POST"
      )
        throw new AppError("NOT_FOUND");
      const token = tripCookie(request, SESSION_COOKIE);
      if (!token) throw new AppError("UNAUTHENTICATED");
      const actor = await sessions.actor(token);
      await limit("account:" + actor.id, 100);
      if (media) {
        const bytes = await service.media(actor, media[2]!, media[3]!);
        return secure(
          new Response(
            request.method === "HEAD" ? null : new Uint8Array(bytes),
            {
              headers: {
                "Content-Type": "image/webp",
                "Content-Length": String(bytes.length),
                "Content-Disposition": 'inline; filename="recognition.webp"',
              },
            },
          ),
        );
      }
      if (request.method === "GET")
        return secure(
          successResponse(
            await service.read(
              actor,
              url.searchParams.get("childId") ?? undefined,
              url.searchParams.get("departureId") ?? undefined,
            ),
            requestId,
          ),
        );
      verifyMutationOrigin(request, config.origin);
      verifyCsrfToken(
        request.headers.get("x-csrf-token"),
        sessions.csrf(token),
      );
      if (path.endsWith("/upload")) {
        await limit("upload:" + actor.id, 6);
        return secure(
          successResponse(
            await service.upload(
              actor,
              await readJson(request, recognitionUpload, 1_450_000),
            ),
            requestId,
          ),
        );
      }
      if (path.endsWith("/history")) {
        const input = await readJson(
          request,
          z.object({ recordId: z.uuid() }).strict(),
        );
        return secure(
          successResponse(
            await service.history(actor, input.recordId),
            requestId,
          ),
        );
      }
      return secure(
        successResponse(
          await service.execute(
            actor,
            await readJson(request, recognitionCommand),
          ),
          requestId,
        ),
      );
    } catch (error) {
      return secure(
        failureResponse(
          error instanceof AppError ? error : new AppError("UNAVAILABLE"),
          requestId,
        ),
      );
    }
  }
}
