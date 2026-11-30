import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.ts";
import { seal, unseal } from "../identity/crypto.ts";
import { one, type SqlSession } from "../identity/store.ts";
import type { Actor } from "../identity/types.ts";
import type { IndividualTripStore } from "../individual-trips/store.ts";
import type { TripActor, TripState } from "../individual-trips/contract.ts";
import {
  RECOGNITION_API,
  RECOGNITION_VERSION,
  recognitionCommand,
  recognitionUpload,
  RECOGNITION_PERMISSION_VERSION,
  type RecognitionCard,
  type RecognitionCommand,
  type RecognitionInput,
  type RecognitionRecord,
  type RecognitionUpload,
  type RecognitionView,
} from "./contract.ts";
import { photoHash, prepareRecognitionPhoto } from "./media.ts";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map(
        (k) =>
          JSON.stringify(k) +
          ":" +
          canonical((value as Record<string, unknown>)[k]),
      )
      .join(",") +
    "}"
  );
}
function date(value: Date | string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
const issued = (r: RecognitionRecord) =>
  r.status === "issued" || r.status === "corrected";
type RecordRow = {
  id: string;
  householdId: string;
  childId: string;
  revision: number;
  payload: string;
};
type Reply = {
  id: string;
  revision: number;
  status: string;
  replayed?: boolean;
};

/** Adjacent Fishing module. All signed-in work shares the existing native
 * workspace lock, fresh session/membership and scoped trip state. */
export class FishingRecognition {
  constructor(readonly trips: IndividualTripStore) {}
  private get workspace() {
    return this.trips.config.workspaceId;
  }
  private purpose(id: string, revision: number) {
    return `fishing-recognition:${this.workspace}:${id}:${revision}`;
  }
  private digest(r: RecognitionRecord) {
    return createHmac("sha256", this.trips.identity.lookupKey)
      .update(
        canonical({
          id: r.id,
          contentVersion: r.contentVersion,
          childId: r.childId,
          observedOn: r.observedOn,
          departureId: r.departureId ?? null,
          category: r.category,
          criteria: r.criteria,
          observation: r.observation,
          photo: r.photo
            ? { sha256: r.photo.sha256, caption: r.photo.caption }
            : null,
        }),
      )
      .digest("hex");
  }
  private decode(row: RecordRow): RecognitionRecord {
    try {
      const r = JSON.parse(
        unseal(
          row.payload,
          this.purpose(row.id, row.revision),
          this.trips.identity.keyring,
        ),
      ) as RecognitionRecord;
      if (
        r.version !== RECOGNITION_VERSION ||
        r.id !== row.id ||
        r.revision !== row.revision ||
        r.householdId !== row.householdId ||
        r.childId !== row.childId ||
        !Array.isArray(r.permissions)
      )
        throw Error();
      return r;
    } catch {
      throw new AppError("UNAVAILABLE");
    }
  }
  private async records(tx: SqlSession) {
    const rows = await tx.query<RecordRow>(
      'SELECT id,household_id AS "householdId",child_id AS "childId",revision,payload_ciphertext AS payload FROM ls_individual_trips.recognition_records WHERE workspace_id=$1 ORDER BY updated_at DESC,id LIMIT 501',
      [this.workspace],
    );
    if (rows.length > 500) throw new AppError("UNAVAILABLE");
    return rows.map((row) => this.decode(row));
  }
  private async record(tx: SqlSession, id: string) {
    const row = await one<RecordRow>(
      tx,
      'SELECT id,household_id AS "householdId",child_id AS "childId",revision,payload_ciphertext AS payload FROM ls_individual_trips.recognition_records WHERE workspace_id=$1 AND id=$2 FOR UPDATE',
      [this.workspace, id],
    );
    if (!row) throw new AppError("NOT_FOUND");
    return this.decode(row);
  }
  private child(state: TripState, input: RecognitionInput) {
    const family = state.households.find((h) => h.id === input.householdId),
      child = family?.children.find((c) => c.id === input.childId);
    if (!child) throw new AppError("NOT_FOUND");
    const observed = new Date(input.observedOn + "T12:00:00Z");
    if (
      !Number.isFinite(observed.getTime()) ||
      observed.toISOString().slice(0, 10) !== input.observedOn ||
      input.observedOn > date(this.trips.clock.now())
    )
      throw new AppError("INVALID_REQUEST");
    if (input.departureId) {
      const trip = state.departures.find((d) => d.id === input.departureId);
      if (
        !trip ||
        trip.status === "cancelled" ||
        !trip.attendance.some((a) => a.childId === child.id && a.present) ||
        date(trip.departureAt) !== input.observedOn
      )
        throw new AppError("CONFLICT");
    }
    return child;
  }
  private async grant(
    tx: SqlSession,
    r: RecognitionRecord,
    audience: "cohort" | "public",
  ) {
    const p = r.permissions.find(
      (p) =>
        p.audience === audience &&
        p.granted &&
        p.contentVersion === r.contentVersion &&
        p.digest === this.digest(r) &&
        p.version === RECOGNITION_PERMISSION_VERSION,
    );
    if (!p) return null;
    const native = await one(
      tx,
      `SELECT a.id FROM ls_identity.accounts a
      JOIN ls_individual_trips.memberships m ON m.workspace_id=a.workspace_id AND m.account_id=a.id
      JOIN ls_identity.account_subjects s ON s.workspace_id=a.workspace_id AND s.account_id=a.id
      JOIN ls_identity.people person ON person.workspace_id=s.workspace_id AND person.id=s.person_id AND person.kind='adult'
      WHERE a.workspace_id=$1 AND a.id=$2 AND a.role='parent' AND a.state='active' AND a.email_verified_at IS NOT NULL
        AND m.household_id=$3 AND m.state='active'`,
      [this.workspace, p.accountId, r.householdId],
    );
    return native ? p : null;
  }
  private own(scope: TripActor, state: TripState, r: RecognitionRecord) {
    return (
      scope.role === "parent" &&
      scope.householdId === r.householdId &&
      state.households.some(
        (h) =>
          h.id === r.householdId &&
          h.ownerAccountId === scope.accountId &&
          h.children.some((c) => c.id === r.childId),
      )
    );
  }
  private async visible(
    tx: SqlSession,
    scope: TripActor | null,
    state: TripState | null,
    r: RecognitionRecord,
  ) {
    if (scope?.role === "owner") return { name: r.displayName, photo: true };
    if (!issued(r)) return null;
    if (scope && state && this.own(scope, state, r))
      return { name: r.displayName, photo: true };
    if (r.audience === "family") return null;
    const grant = await this.grant(tx, r, r.audience);
    if (!grant) return null;
    if (
      r.audience === "cohort" &&
      (!scope ||
        !state ||
        !r.departureId ||
        !state.departures.some(
          (d) =>
            d.id === r.departureId &&
            d.attendance.some(
              (a) =>
                a.present &&
                state.households.some((h) =>
                  h.children.some((c) => c.id === a.childId),
                ),
            ),
        ))
    )
      return null;
    return {
      name: grant.displayName,
      photo: r.includePhoto && grant.allowPhoto,
    };
  }
  private async card(
    tx: SqlSession,
    scope: TripActor | null,
    state: TripState | null,
    r: RecognitionRecord,
  ): Promise<RecognitionCard | null> {
    const access = await this.visible(tx, scope, state, r);
    if (!access) return null;
    const own = Boolean(scope && state && this.own(scope, state, r));
    const trip = state?.departures.find((d) => d.id === r.departureId);
    return {
      id: r.id,
      revision: r.revision,
      contentVersion: r.contentVersion,
      status: r.status,
      own,
      ...(own
        ? { childId: r.childId, cohortAvailable: Boolean(r.departureId) }
        : {}),
      displayName: access.name,
      observedOn: r.observedOn,
      ...(trip ? { trip: { id: trip.id, title: trip.title } } : {}),
      category: r.category,
      criteria: r.criteria,
      observation: r.observation,
      audience: own ? "family" : r.audience,
      ...(r.photo && access.photo
        ? {
            photo: {
              url: `${RECOGNITION_API}/${scope ? "" : "public/"}media/${r.id}/${r.photo.id}`,
              width: r.photo.width,
              height: r.photo.height,
              caption: r.photo.caption,
            },
          }
        : {}),
      ...(own
        ? {
            permissions: r.permissions.map((p) => ({
              audience: p.audience,
              granted: p.granted && p.contentVersion === r.contentVersion,
              displayName: p.displayName,
              allowPhoto: p.allowPhoto,
              contentVersion: p.contentVersion,
            })),
          }
        : {}),
    };
  }
  async read(
    actor: Actor,
    childId?: string,
    departureId?: string,
  ): Promise<RecognitionView> {
    return this.trips.withScopedState(actor, async (tx, scope, state) => {
      if (
        childId &&
        !state.households.some((h) => h.children.some((c) => c.id === childId))
      )
        throw new AppError("NOT_FOUND");
      if (departureId && !state.departures.some((d) => d.id === departureId))
        throw new AppError("NOT_FOUND");
      const records = await this.records(tx),
        cards: RecognitionCard[] = [];
      for (const r of records) {
        if (departureId && r.departureId !== departureId) continue;
        if (
          childId &&
          ((!this.own(scope, state, r) && scope.role !== "owner") ||
            r.childId !== childId)
        )
          continue;
        const card = await this.card(tx, scope, state, r);
        if (card) cards.push(card);
      }
      return {
        role: scope.role,
        cards,
        ...(scope.role === "owner"
          ? {
              records: records.filter(
                (r) =>
                  (!childId || r.childId === childId) &&
                  (!departureId || r.departureId === departureId),
              ),
              children: state.households.flatMap((h) =>
                h.children.map((c) => ({
                  householdId: h.id,
                  childId: c.id,
                  name: c.name,
                  departures: state.departures
                    .filter(
                      (d) =>
                        d.status !== "cancelled" &&
                        d.attendance.some(
                          (a) => a.childId === c.id && a.present,
                        ),
                    )
                    .map((d) => ({
                      id: d.id,
                      title: d.title,
                      date: date(d.departureAt),
                    })),
                })),
              ),
            }
          : {}),
      };
    });
  }
  async publicHighlights(): Promise<RecognitionCard[]> {
    return this.trips.database.transaction(async (tx) => {
      const cards: RecognitionCard[] = [];
      for (const r of await this.records(tx))
        if (r.audience === "public") {
          const card = await this.card(tx, null, null, r);
          if (card) cards.push(card);
        }
      return cards;
    });
  }
  private async save(
    tx: SqlSession,
    r: RecognitionRecord,
    actor: Actor,
    action: string,
    now: Date,
  ) {
    await tx.query(
      `INSERT INTO ls_individual_trips.recognition_records(workspace_id,id,household_id,child_id,revision,payload_ciphertext,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(workspace_id,id) DO UPDATE SET revision=EXCLUDED.revision,payload_ciphertext=EXCLUDED.payload_ciphertext,updated_at=EXCLUDED.updated_at`,
      [
        this.workspace,
        r.id,
        r.householdId,
        r.childId,
        r.revision,
        seal(
          JSON.stringify(r),
          this.purpose(r.id, r.revision),
          this.trips.identity.keyring,
        ),
        now,
      ],
    );
    const eventId = randomUUID();
    await tx.query(
      "INSERT INTO ls_individual_trips.recognition_events(workspace_id,id,record_id,actor_account_id,payload_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)",
      [
        this.workspace,
        eventId,
        r.id,
        actor.id,
        seal(
          JSON.stringify({ action, record: r }),
          `recognition-event:${this.workspace}:${eventId}`,
          this.trips.identity.keyring,
        ),
        now,
      ],
    );
  }
  private async operation(
    tx: SqlSession,
    actor: Actor,
    input: RecognitionCommand | RecognitionUpload,
    work: () => Promise<Reply>,
  ) {
    const digest = createHmac("sha256", this.trips.identity.lookupKey)
      .update(canonical(input))
      .digest("hex");
    const old = await one<{ actor: string; digest: string; result: string }>(
      tx,
      "SELECT actor_account_id AS actor,request_digest AS digest,result_ciphertext AS result FROM ls_individual_trips.recognition_operations WHERE workspace_id=$1 AND operation_id=$2",
      [this.workspace, input.operationId],
    );
    if (old) {
      if (old.actor !== actor.id || old.digest !== digest)
        throw new AppError("CONFLICT");
      return {
        ...(JSON.parse(
          unseal(
            old.result,
            `recognition-op:${this.workspace}:${input.operationId}`,
            this.trips.identity.keyring,
          ),
        ) as Reply),
        replayed: true,
      };
    }
    const result = await work();
    await tx.query(
      "INSERT INTO ls_individual_trips.recognition_operations(workspace_id,operation_id,actor_account_id,request_digest,result_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)",
      [
        this.workspace,
        input.operationId,
        actor.id,
        digest,
        seal(
          JSON.stringify(result),
          `recognition-op:${this.workspace}:${input.operationId}`,
          this.trips.identity.keyring,
        ),
        this.trips.clock.now(),
      ],
    );
    return result;
  }
  async execute(actor: Actor, raw: unknown): Promise<Reply> {
    const parsed = recognitionCommand.safeParse(raw);
    if (!parsed.success) throw new AppError("INVALID_REQUEST");
    const input = parsed.data;
    return this.trips.withScopedState(actor, (tx, scope, state) => {
      if (
        input.type === "permission"
          ? scope.role !== "parent"
          : scope.role !== "owner"
      )
        throw new AppError("NOT_FOUND");
      return this.operation(tx, actor, input, async () => {
        const now = this.trips.clock.now(),
          at = now.toISOString();
        if (input.type !== "permission" && scope.role !== "owner")
          throw new AppError("NOT_FOUND");
        let r: RecognitionRecord;
        if (input.type === "draft" && !input.recordId) {
          if (input.expectedRevision !== 0) throw new AppError("CONFLICT");
          this.child(state, input.input);
          r = {
            ...input.input,
            version: RECOGNITION_VERSION,
            id: randomUUID(),
            revision: 1,
            contentVersion: 1,
            issuerId: scope.accountId,
            status: "draft",
            audience: "family",
            includePhoto: false,
            permissions: [],
            createdAt: at,
            updatedAt: at,
          };
        } else {
          r = await this.record(tx, input.recordId!);
          if (input.type === "permission" && !this.own(scope, state, r))
            throw new AppError("NOT_FOUND");
          if (r.revision !== input.expectedRevision)
            throw new AppError("CONFLICT");
          if (r.status === "revoked") throw new AppError("CONFLICT");
          if (input.type === "draft" || input.type === "correct") {
            if (
              (input.type === "draft" && r.status !== "draft") ||
              input.input.childId !== r.childId ||
              input.input.householdId !== r.householdId
            )
              throw new AppError("CONFLICT");
            this.child(state, input.input);
            Object.assign(r, input.input);
            r.contentVersion++;
            r.permissions = [];
            r.audience = "family";
            r.includePhoto = false;
            if (input.type === "correct") {
              if (!issued(r)) throw new AppError("CONFLICT");
              r.status = "corrected";
            }
          } else if (input.type === "issue") {
            if (r.status !== "draft") throw new AppError("CONFLICT");
            this.child(state, r);
            r.status = "issued";
            r.issuedAt = at;
          } else if (input.type === "revoke") {
            r.status = "revoked";
            r.permissions = [];
            r.includePhoto = false;
            r.audience = "family";
          } else if (input.type === "permission") {
            if (!issued(r) || input.contentVersion !== r.contentVersion)
              throw new AppError("CONFLICT");
            if (input.audience === "cohort" && !r.departureId)
              throw new AppError("CONFLICT");
            r.permissions = r.permissions.filter(
              (p) => p.audience !== input.audience,
            );
            r.permissions.push({
              version: input.version,
              audience: input.audience,
              granted: input.granted,
              displayName: input.displayName,
              allowPhoto: input.allowPhoto,
              accountId: scope.accountId,
              contentVersion: r.contentVersion,
              digest: this.digest(r),
              at,
            });
          } else if (input.type === "publish") {
            if (!issued(r)) throw new AppError("CONFLICT");
            if (input.audience !== "family") {
              const grant = await this.grant(tx, r, input.audience);
              if (
                !grant ||
                (input.includePhoto && (!grant.allowPhoto || !r.photo)) ||
                (input.audience === "cohort" && !r.departureId)
              )
                throw new AppError("FORBIDDEN");
              this.child(state, r);
            }
            r.audience = input.audience;
            r.includePhoto = input.includePhoto;
          }
          r.revision++;
          r.updatedAt = at;
        }
        await this.save(
          tx,
          r,
          actor,
          input.type + ("reason" in input ? ":" + input.reason : ""),
          now,
        );
        return { id: r.id, revision: r.revision, status: r.status };
      });
    });
  }
  async upload(actor: Actor, raw: unknown): Promise<Reply> {
    const parsed = recognitionUpload.safeParse(raw);
    if (!parsed.success) throw new AppError("INVALID_REQUEST");
    const input = parsed.data;
    return this.trips.withScopedState(actor, (tx, scope, state) => {
      if (scope.role !== "owner") throw new AppError("NOT_FOUND");
      return this.operation(tx, actor, input, async () => {
        const r = await this.record(tx, input.recordId);
        this.child(state, r);
        if (r.revision !== input.expectedRevision || r.status === "revoked")
          throw new AppError("CONFLICT");
        const photo = await prepareRecognitionPhoto(input.bytes),
          mediaId = randomUUID(),
          now = this.trips.clock.now();
        const chunks = Math.ceil(photo.data.length / 24000);
        await tx.query(
          "INSERT INTO ls_individual_trips.recognition_media(workspace_id,id,record_id,metadata_ciphertext,created_at) VALUES($1,$2,$3,$4,$5)",
          [
            this.workspace,
            mediaId,
            r.id,
            seal(
              JSON.stringify({ chunks, sha256: photo.sha256 }),
              `recognition-media:${this.workspace}:${mediaId}`,
              this.trips.identity.keyring,
            ),
            now,
          ],
        );
        for (let index = 0; index < chunks; index++)
          await tx.query(
            "INSERT INTO ls_individual_trips.recognition_media_chunks(workspace_id,media_id,chunk_index,payload_ciphertext) VALUES($1,$2,$3,$4)",
            [
              this.workspace,
              mediaId,
              index,
              seal(
                photo.data
                  .subarray(index * 24000, (index + 1) * 24000)
                  .toString("base64"),
                `recognition-chunk:${this.workspace}:${mediaId}:${index}`,
                this.trips.identity.keyring,
              ),
            ],
          );
        r.photo = {
          id: mediaId,
          sha256: photo.sha256,
          sourceHash: photo.sourceHash,
          source: input.source,
          bytes: photo.data.length,
          width: photo.width,
          height: photo.height,
          caption: input.caption,
        };
        r.contentVersion++;
        r.revision++;
        r.permissions = [];
        r.audience = "family";
        r.includePhoto = false;
        r.updatedAt = now.toISOString();
        if (issued(r)) r.status = "corrected";
        await this.save(
          tx,
          r,
          actor,
          "photo.upload:single-child-and-rights-attested",
          now,
        );
        return { id: r.id, revision: r.revision, status: r.status };
      });
    });
  }
  async media(
    actor: Actor | null,
    recordId: string,
    mediaId: string,
  ): Promise<Buffer> {
    const read = async (
      tx: SqlSession,
      scope: TripActor | null,
      state: TripState | null,
    ) => {
      const r = await this.record(tx, recordId),
        access = await this.visible(tx, scope, state, r);
      if (
        !access?.photo ||
        !r.photo ||
        r.photo.id !== mediaId ||
        (!scope && r.audience !== "public")
      )
        throw new AppError("NOT_FOUND");
      const row = await one<{ payload: string }>(
        tx,
        "SELECT metadata_ciphertext AS payload FROM ls_individual_trips.recognition_media WHERE workspace_id=$1 AND id=$2 AND record_id=$3",
        [this.workspace, mediaId, recordId],
      );
      if (!row) throw new AppError("NOT_FOUND");
      try {
        const manifest = JSON.parse(
          unseal(
            row.payload,
            `recognition-media:${this.workspace}:${mediaId}`,
            this.trips.identity.keyring,
          ),
        ) as { chunks: number; sha256: string };
        if (
          !Number.isInteger(manifest.chunks) ||
          manifest.chunks < 1 ||
          manifest.chunks > 44
        )
          throw Error();
        const chunks = await tx.query<{ index: number; payload: string }>(
          "SELECT chunk_index AS index,payload_ciphertext AS payload FROM ls_individual_trips.recognition_media_chunks WHERE workspace_id=$1 AND media_id=$2 ORDER BY chunk_index",
          [this.workspace, mediaId],
        );
        if (
          chunks.length !== manifest.chunks ||
          chunks.some((c, i) => c.index !== i)
        )
          throw Error();
        const bytes = Buffer.concat(
          chunks.map((c) =>
            Buffer.from(
              unseal(
                c.payload,
                `recognition-chunk:${this.workspace}:${mediaId}:${c.index}`,
                this.trips.identity.keyring,
              ),
              "base64",
            ),
          ),
        );
        if (
          photoHash(bytes) !== manifest.sha256 ||
          manifest.sha256 !== r.photo.sha256
        )
          throw Error();
        return bytes;
      } catch {
        throw new AppError("UNAVAILABLE");
      }
    };
    return actor
      ? this.trips.withScopedState(actor, (tx, scope, state) =>
          read(tx, scope, state),
        )
      : this.trips.database.transaction((tx) => read(tx, null, null));
  }
  async history(actor: Actor, recordId: string) {
    return this.trips.withScopedState(actor, async (tx, scope) => {
      if (scope.role !== "owner") throw new AppError("NOT_FOUND");
      await this.record(tx, recordId);
      const rows = await tx.query<{ id: string; payload: string }>(
        "SELECT id,payload_ciphertext AS payload FROM ls_individual_trips.recognition_events WHERE workspace_id=$1 AND record_id=$2 ORDER BY created_at,id LIMIT 100",
        [this.workspace, recordId],
      );
      return rows.map(
        (row) =>
          JSON.parse(
            unseal(
              row.payload,
              `recognition-event:${this.workspace}:${row.id}`,
              this.trips.identity.keyring,
            ),
          ) as { action: string; record: RecognitionRecord },
      );
    });
  }
}
