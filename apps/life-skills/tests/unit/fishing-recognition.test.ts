import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { tripDatabase } from "../fixtures/individual-trips-database.ts";
import { FishingRecognition } from "../../src/features/fishing-recognition/service.ts";
import { FishingRecognitionHttp } from "../../src/features/fishing-recognition/http.ts";
import {
  RECOGNITION_API,
  RECOGNITION_PERMISSION_VERSION,
  type RecognitionInput,
} from "../../src/features/fishing-recognition/contract.ts";
import { prepareRecognitionPhoto } from "../../src/features/fishing-recognition/media.ts";
import { IdentitySessions } from "../../src/features/identity/session-adapter.ts";
import { PostgresIdentityRateStore } from "../../src/features/identity/rate-store.ts";
import type { Actor } from "../../src/features/identity/types.ts";
import { IndividualTripStore } from "../../src/features/individual-trips/store.ts";
import { newYorkDate } from "../../src/features/individual-trips/parent-model.ts";

let f: Awaited<ReturnType<typeof tripDatabase>>,
  service: FishingRecognition,
  sessions: IdentitySessions,
  http: FishingRecognitionHttp;
const uid = () => randomUUID();
beforeAll(async () => {
  f = await tripDatabase();
  await f.db.exec(
    await readFile(
      new URL(
        "../../src/features/fishing-recognition/schema.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  service = new FishingRecognition(f.trips);
  sessions = new IdentitySessions(f.store, f.config, f.clock);
  http = new FishingRecognitionHttp({
    service,
    sessions,
    limits: new PostgresIdentityRateStore(f.store),
  });
}, 25000);
afterAll(async () => {
  await f?.db.close();
});
async function tripCommand(
  actor: Actor,
  fields: Record<string, unknown>,
  enroll = false,
) {
  return f.trips.execute(
    actor,
    {
      operationId: uid(),
      expectedRevision: enroll ? 0 : (await f.trips.read(actor)).revision,
      ...fields,
    },
    enroll,
  );
}
async function family() {
  const parent = await f.account();
  const hh = await tripCommand(
    parent.actor,
    {
      type: "household.create",
      profile: {
        guardianName: "Synthetic parent",
        phone: "",
        pickupAreas: [],
        contactConsent: true,
        marketingConsent: false,
      },
    },
    true,
  );
  const child = await tripCommand(parent.actor, {
    type: "child.save",
    child: {
      name: "Synthetic child",
      age: 10,
      mediaUse: true,
      fishingExperience: "",
      ownsRod: false,
    },
  });
  const input: RecognitionInput = {
    householdId: hh.householdId!,
    childId: child.id!,
    observedOn: newYorkDate(f.clock.now()),
    displayName: "Private child display",
    category: { en: "Teamwork", he: "שיתוף פעולה" },
    criteria: "Helped organize equipment after instruction.",
    observation: {
      en: "Carried the empty tackle tray to help the group.",
      he: "",
    },
  };
  return { ...parent, input };
}
async function record(id: string) {
  return (await service.read(f.owner.actor)).records!.find((r) => r.id === id)!;
}
async function draft(input: RecognitionInput) {
  return service.execute(f.owner.actor, {
    operationId: uid(),
    expectedRevision: 0,
    type: "draft",
    input,
  });
}
async function act(
  id: string,
  fields: Record<string, unknown>,
  actor = f.owner.actor,
) {
  return service.execute(actor, {
    operationId: uid(),
    expectedRevision: (await record(id)).revision,
    recordId: id,
    ...fields,
  });
}
async function issue(input: RecognitionInput) {
  const r = await draft(input);
  await act(r.id, { type: "issue", observedPersonally: true });
  return record(r.id);
}
async function photo(id: string) {
  const bytes = await sharp({
    create: { width: 60, height: 100, channels: 3, background: "#123456" },
  })
    .withMetadata({ exif: { IFD0: { Artist: "SYNTHETIC PRIVATE METADATA" } } })
    .jpeg()
    .toBuffer();
  await service.upload(f.owner.actor, {
    operationId: uid(),
    recordId: id,
    expectedRevision: (await record(id)).revision,
    bytes: bytes.toString("base64"),
    source: "Synthetic local fixture; no actual child pictured",
    caption: { en: "Synthetic blue portrait fixture", he: "" },
    onlyThisChild: true,
    rightsConfirmed: true,
  });
  return (await record(id)).photo!;
}
async function permit(
  id: string,
  parent: Actor,
  audience: "public" | "cohort",
  granted = true,
  allowPhoto = true,
) {
  const r = await record(id);
  return act(
    id,
    {
      type: "permission",
      contentVersion: r.contentVersion,
      audience,
      granted,
      displayName: "Approved first name",
      allowPhoto,
      version: RECOGNITION_PERMISSION_VERSION,
      confirmed: true,
    },
    parent,
  );
}
function request(
  path = RECOGNITION_API,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
  method?: string,
) {
  return new Request(f.origin + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(token
        ? {
            Cookie: `__Host-ls-session=${token}`,
            "X-CSRF-Token": sessions.csrf(token),
          }
        : {}),
      ...(body === undefined
        ? {}
        : {
            Origin: f.origin,
            "Content-Type": "application/json",
            "Sec-Fetch-Site": "same-origin",
          }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("native Fishing recognition", () => {
  it("matches the additive migration exactly and creates no sample awards", async () => {
    expect(
      (
        await readFile(
          new URL(
            "../../migrations/0155_ls_fishing_recognition.sql",
            import.meta.url,
          ),
          "utf8",
        )
      ).replaceAll("\r\n", "\n"),
    ).toBe(
      (
        await readFile(
          new URL(
            "../../src/features/fishing-recognition/schema.sql",
            import.meta.url,
          ),
          "utf8",
        )
      ).replaceAll("\r\n", "\n"),
    );
    expect(await service.publicHighlights()).toEqual([]);
  });
  it("persists encrypted genuine drafts across new instances; parents see no drafts or owner history", async () => {
    const a = await family(),
      b = await family(),
      r = await draft(a.input);
    await photo(r.id);
    const reloaded = new FishingRecognition(f.trips);
    expect(
      (await reloaded.read(f.owner.actor)).records!.find((v) => v.id === r.id)
        ?.observation,
    ).toEqual(a.input.observation);
    expect(
      (await service.read(a.actor)).cards.find((v) => v.id === r.id),
    ).toBeUndefined();
    const img = (await record(r.id)).photo!;
    await expect(service.media(a.actor, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.media(b.actor, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.history(a.actor, r.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const rows = await f.db.query<{ payload_ciphertext: string }>(
      "SELECT payload_ciphertext FROM ls_individual_trips.recognition_records WHERE id=$1",
      [r.id],
    );
    expect(rows.rows[0]!.payload_ciphertext).not.toContain(
      a.input.observation.en,
    );
  });
  it("requires exact native verified owner and current household child, not claimed roles or school cases", async () => {
    const a = await family();
    for (const actor of [
      a.actor,
      { ...a.actor, role: "practitioner" as const },
    ])
      await expect(
        service.execute(actor, {
          type: "draft",
          input: a.input,
          operationId: uid(),
          expectedRevision: 0,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const wrongBinding = new FishingRecognition(
      new IndividualTripStore(
        f.store,
        f.config,
        { ...f.tripConfig, ownerAccountId: uid() },
        f.clock,
      ),
    );
    await expect(wrongBinding.read(f.owner.actor)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(draft({ ...a.input, childId: uid() })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      service.read({ ...a.actor, workspaceId: uid() as Actor["workspaceId"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const native = await f.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM ls_cases.cases",
    );
    expect(native.rows[0]!.n).toBe(0);
  });
  it("issues only to the own family by default, denies other-child filtering and all unauthorized media", async () => {
    const a = await family(),
      b = await family(),
      r = await issue(a.input),
      img = await photo(r.id);
    const own = (await service.read(a.actor, a.input.childId)).cards.find(
      (c) => c.id === r.id,
    )!;
    expect(own).toMatchObject({
      own: true,
      childId: a.input.childId,
      audience: "family",
    });
    expect(own.photo?.url).toContain("/media/");
    expect((await service.media(a.actor, r.id, img.id)).length).toBeGreaterThan(
      10,
    );
    expect(
      (await service.read(b.actor)).cards.find((c) => c.id === r.id),
    ).toBeUndefined();
    await expect(service.read(b.actor, a.input.childId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.media(b.actor, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.media(null, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      act(r.id, {
        type: "publish",
        audience: "public",
        includePhoto: true,
        confirmedAudience: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("requires parent exact-content consent and explicit owner publication; photo grant is independent", async () => {
    const a = await family(),
      b = await family(),
      r = await issue(a.input),
      img = await photo(r.id);
    await expect(permit(r.id, b.actor, "public")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await permit(r.id, a.actor, "public", true, false);
    expect((await service.publicHighlights()).some((c) => c.id === r.id)).toBe(
      false,
    );
    await expect(
      act(r.id, {
        type: "publish",
        audience: "public",
        includePhoto: true,
        confirmedAudience: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await act(r.id, {
      type: "publish",
      audience: "public",
      includePhoto: false,
      confirmedAudience: true,
    });
    const card = (await service.publicHighlights()).find((c) => c.id === r.id)!;
    expect(card.displayName).toBe("Approved first name");
    expect(card.photo).toBeUndefined();
    expect(JSON.stringify(card)).not.toContain(a.input.householdId);
    expect(card.childId).toBeUndefined();
    await expect(service.media(null, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await permit(r.id, a.actor, "public");
    await act(r.id, {
      type: "publish",
      audience: "public",
      includePhoto: true,
      confirmedAudience: true,
    });
    expect((await service.media(null, r.id, img.id)).length).toBeGreaterThan(
      10,
    );
    await permit(r.id, a.actor, "public", false);
    expect((await service.publicHighlights()).some((c) => c.id === r.id)).toBe(
      false,
    );
    await expect(service.media(null, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("correction invalidates prior sharing and records history; revoke blocks own-family cards and media", async () => {
    const a = await family(),
      r = await issue(a.input),
      img = await photo(r.id);
    await permit(r.id, a.actor, "public");
    await act(r.id, {
      type: "publish",
      audience: "public",
      includePhoto: true,
      confirmedAudience: true,
    });
    const version = (await record(r.id)).contentVersion;
    await act(r.id, {
      type: "correct",
      input: {
        ...a.input,
        observation: { en: "Corrected concrete observation.", he: "" },
      },
      reason: "Correct factual description",
    });
    expect((await record(r.id)).contentVersion).toBe(version + 1);
    expect((await service.publicHighlights()).some((c) => c.id === r.id)).toBe(
      false,
    );
    await expect(
      act(
        r.id,
        {
          type: "permission",
          contentVersion: version,
          audience: "public",
          granted: true,
          displayName: "Old name",
          allowPhoto: true,
          version: RECOGNITION_PERMISSION_VERSION,
          confirmed: true,
        },
        a.actor,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await service.history(f.owner.actor, r.id)).some((e) =>
        e.action.startsWith("correct:"),
      ),
    ).toBe(true);
    await act(r.id, { type: "revoke", reason: "Instructor correction" });
    expect((await service.read(a.actor)).cards.some((c) => c.id === r.id)).toBe(
      false,
    );
    await expect(service.media(a.actor, r.id, img.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it.each(["session", "membership", "account"] as const)(
    "rechecks %s revocation for reads, media and idempotency replay",
    async (kind) => {
      const a = await family(),
        r = await issue(a.input),
        img = await photo(r.id),
        input = {
          type: "permission",
          operationId: uid(),
          expectedRevision: (await record(r.id)).revision,
          recordId: r.id,
          contentVersion: (await record(r.id)).contentVersion,
          audience: "public",
          granted: true,
          displayName: "Approved",
          allowPhoto: true,
          version: RECOGNITION_PERMISSION_VERSION,
          confirmed: true,
        };
      await service.execute(a.actor, input);
      if (kind === "session")
        await f.db.query(
          "UPDATE ls_identity.sessions SET revoked_at=$2 WHERE account_id=$1",
          [a.actor.id, f.clock.now()],
        );
      if (kind === "membership")
        await f.db.query(
          "UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1",
          [a.actor.id, f.clock.now()],
        );
      if (kind === "account")
        await f.db.query(
          "UPDATE ls_identity.accounts SET state='revoked' WHERE id=$1",
          [a.actor.id],
        );
      for (const read of [
        () => service.read(a.actor),
        () => service.media(a.actor, r.id, img.id),
        () => service.execute(a.actor, input),
      ])
        await expect(read()).rejects.toMatchObject({
          code: kind === "membership" ? "NOT_FOUND" : "UNAUTHENTICATED",
        });
    },
  );
  it("deduplicates operations and rejects stale/raced or rebound changes atomically", async () => {
    const a = await family(),
      input = {
        type: "draft",
        operationId: uid(),
        expectedRevision: 0,
        input: a.input,
      },
      r = await service.execute(f.owner.actor, input);
    expect(await service.execute(f.owner.actor, input)).toMatchObject({
      id: r.id,
      replayed: true,
    });
    await expect(
      service.execute(f.owner.actor, {
        ...input,
        input: { ...a.input, displayName: "Drift" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const command = {
      type: "issue",
      expectedRevision: r.revision,
      recordId: r.id,
      observedPersonally: true,
    };
    const results = await Promise.allSettled([
      service.execute(f.owner.actor, { ...command, operationId: uid() }),
      service.execute(f.owner.actor, { ...command, operationId: uid() }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const before = await record(r.id);
    await expect(
      act(r.id, {
        type: "correct",
        input: { ...a.input, childId: uid() },
        reason: "Wrong child",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await record(r.id)).toEqual(before);
  });
  it("strips private metadata, preserves proportions, bounds raster input and rejects gallery-only or active content", async () => {
    const input = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: "#debc77" },
    })
      .withMetadata({ exif: { IFD0: { Artist: "PRIVATE FIXTURE" } } })
      .jpeg()
      .toBuffer();
    const result = await prepareRecognitionPhoto(input.toString("base64")),
      metadata = await sharp(result.data).metadata();
    expect([result.width, result.height]).toEqual([1600, 800]);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(result.data.toString()).not.toContain("PRIVATE FIXTURE");
    await expect(
      prepareRecognitionPhoto(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>',
        ).toString("base64"),
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
    await expect(
      prepareRecognitionPhoto("https://example.invalid/photo.jpg"),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      prepareRecognitionPhoto(Buffer.alloc(1048577).toString("base64")),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    const gallery = await readFile(
      new URL(
        "../../public/trips/past/night-fishing-2026-11-29-640.webp",
        import.meta.url,
      ),
    );
    await expect(
      prepareRecognitionPhoto(gallery.toString("base64")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("denies replaced media and detects encrypted chunk tampering", async () => {
    const a = await family(),
      r = await issue(a.input),
      old = await photo(r.id),
      current = await photo(r.id);
    await expect(service.media(a.actor, r.id, old.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await f.db.query(
      "UPDATE ls_individual_trips.recognition_media_chunks SET payload_ciphertext='tampered' WHERE media_id=$1 AND chunk_index=0",
      [current.id],
    );
    await expect(
      service.media(a.actor, r.id, current.id),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
  it("cohort publication needs actual attendance and never shares with another enrolled family by default", async () => {
    const a = await family(),
      b = await family(),
      c = await family(),
      savedNow = f.time.now;
    try {
      const sunday = new Date(f.clock.now());
      sunday.setUTCDate(sunday.getUTCDate() + 14 - sunday.getUTCDay());
      const day = sunday.toISOString().slice(0, 10);
      const trip = await tripCommand(f.owner.actor, {
        type: "departure.save",
        departure: {
          kind: "local",
          title: "Synthetic recorded outing",
          venue: "Synthetic freshwater lake, Boca Raton",
          desiredChildLimit: 8,
          activityChildLimit: 8,
          sonAttending: false,
          otherNonpayingChildren: [],
          transport: {
            verified: true,
            totalSeats: 9,
            driverAdults: 1,
            otherAdults: 0,
            vehicleId: uid(),
          },
          ownerResourceId: uid(),
          minimumPaid: 1,
          operationalReady: true,
          pickupHub: {
            id: "fixture",
            label: "Synthetic hub",
            permissionConfirmed: true,
          },
          departureAt: day + "T15:00:00Z",
          returnAt: day + "T20:00:00Z",
          fishingStartAt: day + "T16:00:00Z",
          fishingEndAt: day + "T19:00:00Z",
          mediaGroup: "yes",
          equipment: "Synthetic",
          water: "Synthetic",
        },
      });
      for (const parent of [a, b]) {
        const prepared = await tripCommand(f.owner.actor, {
          type: "offer.prepare",
          departureId: trip.id,
          householdId: parent.input.householdId,
          childIds: [parent.input.childId],
          ownerNote: "",
        });
        await f.trips.recordManualDelivery(
          f.owner.actor,
          {
            type: "delivery.record_sent",
            operationId: uid(),
            expectedRevision: (await f.trips.read(f.owner.actor)).revision,
            offerId: prepared.offerId,
            sentAt: f.clock.now().toISOString(),
          },
          "Synthetic test only",
        );
        const offer = (await f.trips.read(parent.actor)).offers.find(
          (o) => o.id === prepared.offerId,
        )!;
        await tripCommand(parent.actor, {
          type: "offer.accept",
          offerId: offer.id,
          quoteId: offer.quoteId,
          acceptedDate: day,
          pickupHubId: "fixture",
        });
        await tripCommand(f.owner.actor, {
          type: "cash.record_received",
          offerId: offer.id,
          receiptReference: uid(),
          amountMinor: 15000,
        });
        await tripCommand(f.owner.actor, {
          type: "departure.attendance",
          departureId: trip.id,
          childId: parent.input.childId,
          present: true,
        });
      }
      await f.db.query(
        "UPDATE ls_identity.sessions SET expires_at='2099-01-01' WHERE workspace_id=$1",
        [f.workspace],
      );
      f.time.now = new Date(day + "T21:00:00Z");
      const r = await issue({
        ...a.input,
        observedOn: day,
        departureId: trip.id,
      });
      await permit(r.id, a.actor, "cohort", true, false);
      await act(r.id, {
        type: "publish",
        audience: "cohort",
        includePhoto: false,
        confirmedAudience: true,
      });
      expect(
        (await service.read(b.actor)).cards.find((card) => card.id === r.id),
      ).toMatchObject({ own: false, displayName: "Approved first name" });
      expect(
        (await service.read(b.actor, undefined, trip.id)).cards.find(
          (card) => card.id === r.id,
        )?.trip,
      ).toEqual({ id: trip.id, title: "Synthetic recorded outing" });
      await expect(
        service.read(c.actor, undefined, trip.id),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        (await service.read(c.actor)).cards.some((card) => card.id === r.id),
      ).toBe(false);
      expect(
        (await service.publicHighlights()).some((card) => card.id === r.id),
      ).toBe(false);
      await permit(r.id, a.actor, "cohort", false);
      expect(
        (await service.read(b.actor)).cards.some((card) => card.id === r.id),
      ).toBe(false);
      await expect(
        draft({ ...c.input, observedOn: day, departureId: trip.id }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      f.time.now = savedNow;
    }
  });
});

describe("recognition HTTP boundary", () => {
  it("denies missing or duplicate session and foreign origin/CSRF, methods and arbitrary media URLs", async () => {
    expect((await http.handle(request())).status).toBe(401);
    expect(
      (
        await http.handle(
          request(RECOGNITION_API, undefined, undefined, {
            Cookie:
              "__Host-ls-session=" +
              "a".repeat(43) +
              "; __Host-ls-session=" +
              "b".repeat(43),
          }),
        )
      ).status,
    ).toBe(401);
    const a = await family(),
      input = {
        type: "draft",
        operationId: uid(),
        expectedRevision: 0,
        input: a.input,
      };
    for (const headers of [
      { Origin: "https://foreign.invalid" },
      { "X-CSRF-Token": "a".repeat(43) },
      { "Sec-Fetch-Site": "cross-site" },
    ])
      expect(
        (
          await http.handle(
            request(RECOGNITION_API, f.owner.token, input, headers),
          )
        ).status,
      ).toBe(403);
    expect(
      (
        await http.handle(
          request(RECOGNITION_API, f.owner.token, input, {}, "PUT"),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await http.handle(
          request(
            RECOGNITION_API + "/media/https://foreign.invalid/a.jpg",
            a.token,
          ),
        )
      ).status,
    ).toBe(404);
  });
  it("serves exact private GET/HEAD with no-store and no session token in URLs; revocation denies a fresh request", async () => {
    const a = await family(),
      b = await family(),
      r = await issue(a.input),
      img = await photo(r.id),
      path = `${RECOGNITION_API}/media/${r.id}/${img.id}`;
    const read = await http.handle(request(RECOGNITION_API, a.token));
    expect(read.status).toBe(200);
    const response = await http.handle(request(path, a.token));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "same-origin",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
    const head = await http.handle(
      request(path, a.token, undefined, {}, "HEAD"),
    );
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect((await http.handle(request(path, b.token))).status).toBe(404);
    expect((await http.handle(request(path))).status).toBe(401);
    await act(r.id, { type: "revoke", reason: "Synthetic revoke" });
    expect((await http.handle(request(path, a.token))).status).toBe(404);
  });
});
