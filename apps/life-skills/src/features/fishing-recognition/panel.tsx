/* eslint-disable @next/next/no-img-element -- private native media, no transformation or public cache */
"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  RECOGNITION_API,
  RECOGNITION_PERMISSION_VERSION,
  type RecognitionCard,
  type RecognitionInput,
  type RecognitionRecord,
  type RecognitionView,
} from "./contract.ts";
import styles from "./panel.module.css";
type Locale = "en" | "he";
type Translate = (en: string, he: string) => string;
const translate =
  (locale: Locale): Translate =>
  (en, he) =>
    locale === "he" ? he : en;
const words = (pair: { en: string; he: string }, locale: Locale) =>
  locale === "he" && pair.he ? pair.he : pair.en;
const value = (f: FormData, name: string) => String(f.get(name) ?? "").trim();
const check = (f: FormData, name: string) => f.get(name) === "on";
const recordStatus = (status: RecognitionRecord["status"], t: Translate) =>
  ({
    draft: t("Instructor draft — not issued", "טיוטת מדריך — לא הוענקה"),
    issued: t("Issued", "הוענקה"),
    corrected: t("Corrected", "תוקנה"),
    revoked: t("Revoked", "בוטלה"),
  })[status];
type Send = (body: Record<string, unknown>, suffix?: string) => Promise<void>;

export function RecognitionHighlights({
  cards,
  locale,
}: {
  cards: RecognitionCard[];
  locale: Locale;
}) {
  const t = translate(locale),
    [index, setIndex] = useState(0),
    [play, setPlay] = useState(false),
    [seconds, setSeconds] = useState(5);
  const [hovered, setHovered] = useState(false),
    [focused, setFocused] = useState(false),
    [reduced, setReduced] = useState(true),
    [visible, setVisible] = useState(true);
  const [onscreen, setOnscreen] = useState(false),
    frame = useRef<HTMLElement>(null),
    start = useRef<{ x: number; y: number } | null>(null);
  const selected = cards[index % Math.max(cards.length, 1)],
    paused = hovered || focused;
  const move = useCallback(
    (delta: number) => {
      setPlay(false);
      setIndex((i) => (i + delta + cards.length) % Math.max(cards.length, 1));
    },
    [cards.length],
  );
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)"),
      sync = () => setReduced(mq.matches),
      visibility = () => setVisible(document.visibilityState !== "hidden");
    const tick = requestAnimationFrame(sync);
    mq.addEventListener("change", sync);
    document.addEventListener("visibilitychange", visibility);
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => setOnscreen(entries.some((e) => e.isIntersecting)),
            { threshold: 0.2 },
          );
    if (frame.current) observer?.observe(frame.current);
    const fallback = !observer
      ? requestAnimationFrame(() => setOnscreen(true))
      : null;
    return () => {
      cancelAnimationFrame(tick);
      if (fallback !== null) cancelAnimationFrame(fallback);
      observer?.disconnect();
      mq.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    if (!play || paused || reduced || !visible || !onscreen || cards.length < 2)
      return;
    const timer = setTimeout(
      () => setIndex((i) => (i + 1) % cards.length),
      seconds * 1000,
    );
    return () => clearTimeout(timer);
  }, [play, paused, reduced, visible, onscreen, cards.length, seconds, index]);
  if (!selected)
    return (
      <p className={styles.empty}>
        {t(
          "No recognition has been issued for this view yet. Your child’s observed achievements will appear here when the instructor shares them.",
          "עדיין אין הוקרה שהוענקה בתצוגה זו. הישגים שנצפו אצל ילדכם יופיעו כאן כשהמדריך ישתף אותם.",
        )}
      </p>
    );
  return (
    <section
      ref={frame}
      className={styles.highlights}
      aria-label={t("Recognition highlights", "רגעי הוקרה")}
      aria-roledescription="carousel"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
      onKeyDown={(e) => {
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          move((e.key === "ArrowRight" ? 1 : -1) * (locale === "he" ? -1 : 1));
        }
      }}
    >
      <article
        className={styles.award}
        aria-live={play && !paused ? "off" : "polite"}
        onPointerDown={(e) => {
          if (
            e.pointerType === "touch" &&
            !(e.target as HTMLElement).closest("button,a,input,select")
          )
            start.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerCancel={() => {
          start.current = null;
        }}
        onPointerUp={(e) => {
          const s = start.current;
          start.current = null;
          if (
            s &&
            Math.abs(e.clientX - s.x) > 48 &&
            Math.abs(e.clientX - s.x) > Math.abs(e.clientY - s.y) * 1.5
          )
            move((e.clientX < s.x ? 1 : -1) * (locale === "he" ? -1 : 1));
        }}
      >
        {selected.photo && (
          <figure className={styles.photo}>
            <img
              src={selected.photo.url}
              width={selected.photo.width}
              height={selected.photo.height}
              alt={words(selected.photo.caption, locale)}
              loading="lazy"
            />
            <figcaption>{words(selected.photo.caption, locale)}</figcaption>
          </figure>
        )}
        <div className={styles.awardBody}>
          <span className={styles.trophy} aria-hidden="true">
            🏆
          </span>
          <p className={styles.eyebrow}>{selected.displayName}</p>
          <h3>{words(selected.category, locale)}</h3>
          <time dateTime={selected.observedOn}>
            {new Intl.DateTimeFormat(locale === "he" ? "he-IL" : "en-US", {
              dateStyle: "medium",
              timeZone: "UTC",
            }).format(new Date(selected.observedOn + "T12:00:00Z"))}
          </time>
          <p className={styles.recordStatus}>
            {recordStatus(selected.status, t)}
          </p>
          {selected.trip && <p>{selected.trip.title}</p>}
          <p>{words(selected.observation, locale)}</p>
          <details>
            <summary>{t("What was recognized", "על מה ניתנה ההוקרה")}</summary>
            <p>{selected.criteria}</p>
          </details>
          <small>
            {t(
              "Recognition of an observed moment. It is not a ranking or safety clearance.",
              "הוקרה על רגע שנצפה, ולא דירוג או אישור בטיחות.",
            )}
          </small>
        </div>
      </article>
      {cards.length > 1 && (
        <div className={styles.controls}>
          <button type="button" onClick={() => move(-1)}>
            {t("Previous", "הקודם")}
          </button>
          <button
            type="button"
            onClick={() => setPlay((p) => !p)}
            aria-pressed={play}
            disabled={reduced}
          >
            {play ? t("Pause", "השהיה") : t("Play highlights", "הפעלת המצגת")}
          </button>
          <button type="button" onClick={() => move(1)}>
            {t("Next", "הבא")}
          </button>
          <label>
            {t("Seconds per slide", "שניות לתמונה")}
            <select
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
            >
              {[5, 8, 10].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <span>
            {t("Highlight", "פריט")}{" "}
            <bdi>
              {(index % cards.length) + 1} / {cards.length}
            </bdi>
          </span>
        </div>
      )}
    </section>
  );
}

function Field({
  label,
  name,
  defaultValue = "",
  required = true,
  multiline = false,
}: {
  label: string;
  name: string;
  defaultValue?: string;
  required?: boolean;
  multiline?: boolean;
}) {
  return (
    <label>
      {label}
      {multiline ? (
        <textarea
          name={name}
          defaultValue={defaultValue}
          maxLength={600}
          required={required}
          rows={3}
        />
      ) : (
        <input
          name={name}
          defaultValue={defaultValue}
          maxLength={name === "displayName" ? 80 : 600}
          required={required}
        />
      )}
    </label>
  );
}
function Editor({
  record,
  eligibleChildren,
  send,
  t,
  busy,
}: {
  record?: RecognitionRecord;
  eligibleChildren: NonNullable<RecognitionView["children"]>;
  send: Send;
  t: Translate;
  busy: boolean;
}) {
  const [childId, setChildId] = useState(record?.childId ?? ""),
    child = eligibleChildren.find((c) => c.childId === childId);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (!child) return;
    const departureId = value(f, "departureId"),
      input: RecognitionInput = {
        householdId: child.householdId,
        childId: child.childId,
        ...(departureId ? { departureId } : {}),
        observedOn: value(f, "observedOn"),
        displayName: value(f, "displayName"),
        category: { en: value(f, "categoryEn"), he: value(f, "categoryHe") },
        criteria: value(f, "criteria"),
        observation: {
          en: value(f, "observationEn"),
          he: value(f, "observationHe"),
        },
      };
    void send({
      type: record && record.status !== "draft" ? "correct" : "draft",
      ...(record ? { recordId: record.id } : {}),
      expectedRevision: record?.revision ?? 0,
      input,
      ...(record && record.status !== "draft"
        ? { reason: value(f, "reason") }
        : {}),
    });
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <fieldset disabled={busy}>
        <legend>
          {record
            ? t("Edit the observation", "עריכת התצפית")
            : t("Create an observed recognition", "יצירת הוקרה על תצפית")}
        </legend>
        <label>
          {t("Child", "ילד")}
          <select
            value={childId}
            required
            disabled={Boolean(record)}
            onChange={(e) => setChildId(e.target.value)}
          >
            <option value="">
              {t(
                "Choose a native Fishing child",
                "בחרו ילד מרישומי האקדמיה לדיג",
              )}
            </option>
            {eligibleChildren.map((c) => (
              <option key={c.childId} value={c.childId}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t(
            "Recorded trip attendance (optional)",
            "נוכחות בטיול מתועד (לא חובה)",
          )}
          <select name="departureId" defaultValue={record?.departureId ?? ""}>
            <option value="">
              {t(
                "Observation outside a recorded trip",
                "תצפית ללא שיוך לטיול מתועד",
              )}
            </option>
            {child?.departures.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} · {d.date}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Observed date", "תאריך התצפית")}
          <input
            name="observedOn"
            type="date"
            defaultValue={record?.observedOn}
            required
          />
        </label>
        <Field
          name="displayName"
          label={t("Private family display name", "שם להצגה למשפחה")}
          defaultValue={record?.displayName ?? ""}
        />
        <Field
          name="categoryEn"
          label={t("Award title (English)", "כותרת ההוקרה באנגלית")}
          defaultValue={record?.category.en ?? ""}
        />
        <Field
          name="categoryHe"
          label={t(
            "Award title (Hebrew, optional)",
            "כותרת ההוקרה בעברית (לא חובה)",
          )}
          defaultValue={record?.category.he ?? ""}
          required={false}
        />
        <Field
          name="criteria"
          label={t(
            "Define the specific skill or conduct recognized",
            "הגדירו את המיומנות או ההתנהגות שעליה ניתנת ההוקרה",
          )}
          defaultValue={record?.criteria ?? ""}
          multiline
        />
        <Field
          name="observationEn"
          label={t(
            "What you actually observed (English)",
            "מה ראיתם בפועל (באנגלית)",
          )}
          defaultValue={record?.observation.en ?? ""}
          multiline
        />
        <Field
          name="observationHe"
          label={t(
            "Observation in Hebrew (optional)",
            "התצפית בעברית (לא חובה)",
          )}
          defaultValue={record?.observation.he ?? ""}
          required={false}
          multiline
        />
        {record && record.status !== "draft" && (
          <Field
            name="reason"
            label={t("Reason for correction", "סיבת התיקון")}
          />
        )}
        <button type="submit">
          {record && record.status !== "draft"
            ? t(
                "Save correction · sharing resets",
                "שמירת תיקון ואיפוס הרשאות שיתוף",
              )
            : t("Save private instructor draft", "שמירת טיוטה פרטית למדריך")}
        </button>
      </fieldset>
    </form>
  );
}

function OwnerRecord({
  r,
  eligibleChildren,
  send,
  t,
  busy,
}: {
  r: RecognitionRecord;
  eligibleChildren: NonNullable<RecognitionView["children"]>;
  send: Send;
  t: Translate;
  busy: boolean;
}) {
  const [audience, setAudience] = useState<"family" | "cohort" | "public">(
      "family",
    ),
    [history, setHistory] = useState<string>("");
  const grant = r.permissions.find(
    (p) =>
      p.audience === audience &&
      p.contentVersion === r.contentVersion &&
      p.granted,
  );
  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      file = f.get("photo");
    if (!(file instanceof File) || !file.size || file.size > 1048576) {
      setHistory(
        t(
          "Choose a JPEG, PNG or WebP of at most 1 MB.",
          "בחרו קובץ JPEG, PNG או WebP בגודל של עד 1 MB.",
        ),
      );
      return;
    }
    const bytes = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("READ_FAILED"));
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.readAsDataURL(file);
    });
    await send(
      {
        recordId: r.id,
        expectedRevision: r.revision,
        bytes,
        source: value(f, "source"),
        caption: { en: value(f, "captionEn"), he: value(f, "captionHe") },
        onlyThisChild: check(f, "onlyThisChild"),
        rightsConfirmed: check(f, "rightsConfirmed"),
      },
      "/upload",
    );
  }
  return (
    <details className={styles.ownerRecord} data-recognition-record={r.id}>
      <summary>
        {r.displayName} · {r.category.en} · {recordStatus(r.status, t)}
      </summary>
      <p>
        {t("Revision", "גרסה")} <bdi>{r.revision}</bdi> ·{" "}
        {t(
          "Default: private own-family view. Shared access always needs a current separate parent permission.",
          "ברירת המחדל היא תצוגה פרטית למשפחה. שיתוף דורש הרשאה נפרדת ועדכנית מההורה.",
        )}
      </p>
      {r.status !== "revoked" && (
        <>
          <Editor
            record={r}
            eligibleChildren={eligibleChildren}
            send={send}
            t={t}
            busy={busy}
          />
          {r.status === "draft" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send({
                  type: "issue",
                  recordId: r.id,
                  expectedRevision: r.revision,
                  observedPersonally: check(
                    new FormData(e.currentTarget),
                    "observed",
                  ),
                });
              }}
            >
              <fieldset disabled={busy}>
                <label className={styles.check}>
                  <input type="checkbox" name="observed" required />
                  {t(
                    "I personally observed this specific conduct or skill and checked the correct child and date.",
                    "ראיתי בעצמי את ההתנהגות או המיומנות ובדקתי שהילד והתאריך נכונים.",
                  )}
                </label>
                <button>
                  {t("Issue to the child’s family", "הענקת ההוקרה למשפחה")}
                </button>
              </fieldset>
            </form>
          )}
          <details>
            <summary>
              {t(
                "Add or replace a private photo",
                "הוספה או החלפה של תמונה פרטית",
              )}
            </summary>
            <form
              onSubmit={(e) => {
                void upload(e).catch(() =>
                  setHistory(
                    t(
                      "The file could not be read. Choose it again.",
                      "לא ניתן לקרוא את הקובץ. בחרו אותו שוב.",
                    ),
                  ),
                );
              }}
            >
              <fieldset disabled={busy}>
                <label>
                  {t(
                    "Photo · JPEG/PNG/WebP, at most 1 MB",
                    "תמונה · JPEG/PNG/WebP, עד 1 MB",
                  )}
                  <input
                    type="file"
                    name="photo"
                    accept="image/jpeg,image/png,image/webp"
                    required
                  />
                </label>
                <Field
                  name="source"
                  label={t(
                    "Private source and rights reference",
                    "מקור התמונה ואסמכתה להרשאה (פרטי)",
                  )}
                />
                <Field
                  name="captionEn"
                  label={t("Factual caption (English)", "תיאור עובדתי באנגלית")}
                />
                <Field
                  name="captionHe"
                  label={t(
                    "Hebrew caption (optional)",
                    "תיאור בעברית (לא חובה)",
                  )}
                  required={false}
                />
                <label className={styles.check}>
                  <input name="onlyThisChild" type="checkbox" required />
                  {t(
                    "This is the selected child; no other children appear. Any pictured adults are cleared for this use.",
                    "זהו הילד שנבחר; אין בתמונה ילדים נוספים. כל המבוגרים המצולמים אישרו שימוש זה.",
                  )}
                </label>
                <label className={styles.check}>
                  <input name="rightsConfirmed" type="checkbox" required />
                  {t(
                    "I have the rights for this private family use. This is not a gallery-only asset or permission for other audiences.",
                    "יש לי הרשאה לשימוש פרטי זה למשפחה. זו אינה תמונה המורשית לגלריה בלבד, ואין כאן אישור לקהלים אחרים.",
                  )}
                </label>
                <p>
                  {t(
                    "Location metadata is removed. A new photo resets sharing permissions.",
                    "נתוני מיקום יוסרו. תמונה חדשה מאפסת הרשאות שיתוף.",
                  )}
                </p>
                <button>{t("Save private photo", "שמירת תמונה פרטית")}</button>
              </fieldset>
            </form>
          </details>
          {r.status !== "draft" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void send({
                  type: "publish",
                  recordId: r.id,
                  expectedRevision: r.revision,
                  audience,
                  includePhoto: check(f, "includePhoto"),
                  confirmedAudience: check(f, "audienceConfirmed"),
                });
              }}
            >
              <fieldset disabled={busy}>
                <legend>
                  {t("Preview and select audience", "תצוגה מקדימה ובחירת קהל")}
                </legend>
                <label>
                  {t("Audience", "קהל")}
                  <select
                    value={audience}
                    name="audience"
                    onChange={(e) =>
                      setAudience(e.target.value as typeof audience)
                    }
                  >
                    <option value="family">
                      {t("Private family only", "המשפחה בלבד")}
                    </option>
                    <option value="cohort">
                      {t(
                        "Parents who attended this trip",
                        "הורי המשתתפים בטיול זה",
                      )}
                    </option>
                    <option value="public">
                      {t(
                        "Public website highlights",
                        "רגעי הוקרה באתר הציבורי",
                      )}
                    </option>
                  </select>
                </label>
                <p>
                  {audience === "family"
                    ? r.displayName
                    : grant
                      ? t("Parent-approved name: ", "שם שאושר בידי ההורה: ") +
                        grant.displayName
                      : t(
                          "No current permission. Shared publication is unavailable.",
                          "אין הרשאה עדכנית. לא ניתן לפרסם לקהל זה.",
                        )}
                </p>
                <label className={styles.check}>
                  <input
                    name="includePhoto"
                    type="checkbox"
                    disabled={
                      audience === "family" || !r.photo || !grant?.allowPhoto
                    }
                  />
                  {t(
                    "Include photo in the shared highlight",
                    "כלילת התמונה בפריט המשותף",
                  )}
                </label>
                {audience === "family" && (
                  <p>
                    {t(
                      "The current photo stays private to this family. This control does not authorize another audience.",
                      "התמונה הנוכחית נשארת פרטית למשפחה. אין כאן הרשאה לקהל נוסף.",
                    )}
                  </p>
                )}
                <label className={styles.check}>
                  <input name="audienceConfirmed" type="checkbox" required />
                  {t(
                    "I checked this exact audience, content and photo permission.",
                    "בדקתי את הקהל, התוכן והרשאת התמונה המדויקים.",
                  )}
                </label>
                <button disabled={audience !== "family" && !grant}>
                  {t("Apply audience", "החלת הקהל")}
                </button>
              </fieldset>
            </form>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send({
                type: "revoke",
                recordId: r.id,
                expectedRevision: r.revision,
                reason: value(new FormData(e.currentTarget), "reason"),
              });
            }}
          >
            <fieldset disabled={busy}>
              <Field
                name="reason"
                label={t("Reason to revoke", "סיבת ביטול ההוקרה")}
              />
              <button>
                {t(
                  "Revoke recognition and media access",
                  "ביטול ההוקרה והגישה לתמונה",
                )}
              </button>
            </fieldset>
          </form>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          void (async () => {
            const session = await fetch("/api/identity/session", {
                cache: "no-store",
              }),
              auth = await session.json();
            const response = await fetch(RECOGNITION_API + "/history", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": auth.data?.csrfToken ?? "",
              },
              body: JSON.stringify({ recordId: r.id }),
            });
            const body = await response.json();
            if (!response.ok) throw Error();
            setHistory(
              body.data
                .map(
                  (h: { action: string; record: RecognitionRecord }) =>
                    `${h.record.updatedAt}: ${h.action}`,
                )
                .join("\n"),
            );
          })().catch(() =>
            setHistory(
              t("History could not be loaded.", "לא ניתן לטעון את ההיסטוריה."),
            ),
          );
        }}
      >
        {t("View correction history", "הצגת היסטוריית שינויים")}
      </button>
      {history && (
        <pre className={styles.history} aria-live="polite">
          {history}
        </pre>
      )}
    </details>
  );
}

function ParentPermission({
  card,
  send,
  busy,
  t,
  locale,
}: {
  card: RecognitionCard;
  send: Send;
  busy: boolean;
  t: Translate;
  locale: Locale;
}) {
  return (
    <details
      className={styles.permission}
      data-recognition-permission={card.id}
    >
      <summary>
        {card.displayName} ·{" "}
        {t("Optional sharing permissions", "הרשאות שיתוף לבחירתכם")}
      </summary>
      <p>
        {t(
          "Private family recognition is separate from sharing. Each permission applies only to this exact observation and photo version. You can withdraw it here; copies already saved by others cannot be recalled.",
          "הוקרה פרטית למשפחה נפרדת משיתוף. כל הרשאה חלה רק על גרסה זו של התצפית והתמונה. אפשר לבטל כאן; לא ניתן להשיב עותקים שאחרים כבר שמרו.",
        )}
      </p>
      <div className={styles.permissionPreview}>
        {card.photo && (
          <img
            src={card.photo.url}
            width={card.photo.width}
            height={card.photo.height}
            loading="lazy"
            alt={words(card.photo.caption, locale)}
          />
        )}
        <h3>{words(card.category, locale)}</h3>
        <p>
          {card.displayName} ·{" "}
          <time dateTime={card.observedOn}>{card.observedOn}</time>
        </p>
        <p>{card.criteria}</p>
        {card.photo && <p>{words(card.photo.caption, locale)}</p>}
      </div>
      {card.observation.he && (
        <p lang="he" dir="rtl">
          {card.category.he}: {card.observation.he}
        </p>
      )}
      {card.observation.en && (
        <p lang="en" dir="ltr">
          {card.category.en}: {card.observation.en}
        </p>
      )}
      {(["cohort", "public"] as const)
        .filter((a) => a !== "cohort" || card.cohortAvailable)
        .map((audience) => {
          const p = card.permissions?.find(
            (p) =>
              p.audience === audience &&
              p.contentVersion === card.contentVersion,
          );
          return (
            <form
              key={audience + card.revision}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void send({
                  type: "permission",
                  recordId: card.id,
                  expectedRevision: card.revision,
                  contentVersion: card.contentVersion,
                  audience,
                  granted: check(f, "grant"),
                  displayName: value(f, "displayName"),
                  allowPhoto: check(f, "photo"),
                  version: RECOGNITION_PERMISSION_VERSION,
                  confirmed: check(f, "confirmed"),
                });
              }}
            >
              <fieldset disabled={busy}>
                <legend>
                  {audience === "cohort"
                    ? t(
                        "Parents with recorded child attendance on the same trip",
                        "הורים שלילדיהם נרשמה נוכחות באותו טיול",
                      )
                    : t(
                        "Anyone viewing the public website highlights",
                        "כל מי שצופה ברגעי ההוקרה באתר הציבורי",
                      )}
                </legend>
                <Field
                  name="displayName"
                  label={t(
                    "Name you permit for this audience",
                    "השם שאתם מאשרים לקהל זה",
                  )}
                  defaultValue={p?.displayName ?? card.displayName}
                />
                <label className={styles.check}>
                  <input
                    name="grant"
                    type="checkbox"
                    defaultChecked={p?.granted ?? false}
                  />
                  {t(
                    "I permit this exact recognition to be shared with this audience.",
                    "אני מאשר/ת לשתף הוקרה מדויקת זו עם קהל זה.",
                  )}
                </label>
                <label className={styles.check}>
                  <input
                    name="photo"
                    type="checkbox"
                    defaultChecked={p?.allowPhoto ?? false}
                    disabled={!card.photo}
                  />
                  {t(
                    "I separately permit the displayed photo and caption.",
                    "אני מאשר/ת בנפרד את התמונה והתיאור המוצגים.",
                  )}
                </label>
                <label className={styles.check}>
                  <input name="confirmed" type="checkbox" required />
                  {t(
                    "I reviewed the exact content, display name and audience. This is optional.",
                    "בדקתי את התוכן, שם התצוגה והקהל המדויקים. ההרשאה היא לבחירתי.",
                  )}
                </label>
                <button>{t("Save this permission", "שמירת הרשאה זו")}</button>
                {p?.granted && (
                  <button
                    type="button"
                    onClick={() => {
                      void send({
                        type: "permission",
                        recordId: card.id,
                        expectedRevision: card.revision,
                        contentVersion: card.contentVersion,
                        audience,
                        granted: false,
                        displayName: p.displayName,
                        allowPhoto: false,
                        version: RECOGNITION_PERMISSION_VERSION,
                        confirmed: true,
                      });
                    }}
                  >
                    {t("Withdraw sharing permission", "ביטול הרשאת השיתוף")}
                  </button>
                )}
              </fieldset>
            </form>
          );
        })}
    </details>
  );
}

export function TripRecognitionPanel({
  locale,
  mode,
  childId,
  departureId,
}: {
  locale: Locale;
  mode: "owner" | "parent";
  childId?: string;
  departureId?: string;
}) {
  const t = translate(locale),
    [snapshot, setSnapshot] = useState<{
      key: string;
      data: RecognitionView;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [pending, setPending] = useState<{
    body: Record<string, unknown>;
    suffix: string;
  } | null>(null);
  const query = new URLSearchParams({
    ...(childId ? { childId } : {}),
    ...(departureId ? { departureId } : {}),
  }).toString();
  const endpoint = RECOGNITION_API + (query ? "?" + query : "");
  const data = snapshot?.key === endpoint + ":" + mode ? snapshot.data : null;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(endpoint, {
          cache: "no-store",
          credentials: "same-origin",
          ...(signal ? { signal } : {}),
        }),
        body = await response.json();
      if (!response.ok || body.data?.role !== mode)
        throw Error(body.error?.code ?? "NOT_FOUND");
      setSnapshot({ key: endpoint + ":" + mode, data: body.data });
      setError("");
    },
    [endpoint, mode],
  );
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve()
      .then(() => load(controller.signal))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [load]);
  async function transmit(request: {
    body: Record<string, unknown>;
    suffix: string;
  }) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const session = await fetch("/api/identity/session", {
          cache: "no-store",
          credentials: "same-origin",
        }),
        auth = await session.json();
      if (!session.ok || typeof auth.data?.csrfToken !== "string") {
        setPending(null);
        throw Error("UNAUTHENTICATED");
      }
      let response: Response;
      try {
        response = await fetch(RECOGNITION_API + request.suffix, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": auth.data.csrfToken,
          },
          body: JSON.stringify(request.body),
        });
      } catch {
        setPending(request);
        throw Error("UNKNOWN");
      }
      let result;
      try {
        result = await response.json();
      } catch {
        setPending(request);
        throw Error("UNKNOWN");
      }
      if (!response.ok) {
        setPending(null);
        throw Error(result.error?.code ?? "UNAVAILABLE");
      }
      try {
        await load();
      } catch {
        setPending(request);
        throw Error("UNKNOWN");
      }
      setPending(null);
      setMessage(
        t(
          "Saved. The current native record is shown.",
          "נשמר. מוצג הרישום העדכני.",
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "UNAVAILABLE");
    } finally {
      setBusy(false);
    }
  }
  const send: Send = async (body, suffix = "") => {
    if (busy || pending) return;
    await transmit({
      body: { ...body, operationId: crypto.randomUUID() },
      suffix,
    });
  };
  return (
    <section
      className={styles.panel}
      dir={locale === "he" ? "rtl" : "ltr"}
      lang={locale}
      aria-label={t("Leadership and recognition", "מנהיגות והוקרה")}
    >
      <header className={styles.heading}>
        <div>
          <p className={styles.eyebrow}>
            {t(
              "Jewish Leadership Fishing Academy",
              "האקדמיה לדיג ולמנהיגות יהודית",
            )}
          </p>
          <h2>{t("Leadership Board", "לוח מנהיגות")}</h2>
          <p>
            {t(
              "Real moments of patience, teamwork and fishing skill.",
              "רגעים אמיתיים של סבלנות, שיתוף פעולה ומיומנויות דיג.",
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void load()
              .then(() => setError(""))
              .catch((e) => setError(e.message));
          }}
        >
          {t("Refresh", "רענון")}
        </button>
      </header>
      {error && (
        <div className={styles.error} role="alert">
          {error === "UNKNOWN"
            ? t(
                "The save outcome is unknown. Retry the same request below; do not create it again.",
                "תוצאת השמירה אינה ידועה. נסו שוב את אותה בקשה למטה; אל תיצרו אותה מחדש.",
              )
            : error === "CONFLICT"
              ? t(
                  "This record changed. Refresh and review the latest version before editing.",
                  "הרישום השתנה. רעננו ובדקו את הגרסה העדכנית לפני העריכה.",
                )
              : t(
                  "Recognition could not be loaded or saved. Check your access and try refreshing.",
                  "לא ניתן לטעון או לשמור את ההוקרה. בדקו את הגישה ונסו לרענן.",
                )}
        </div>
      )}
      {pending && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void transmit(pending);
          }}
        >
          {t("Retry the same request", "ניסיון חוזר של אותה בקשה")}
        </button>
      )}
      <p role="status" aria-live="polite">
        {busy ? t("Saving…", "שומר…") : message}
      </p>
      {!data && !error && (
        <p role="status">{t("Loading recognition…", "טוען הוקרה…")}</p>
      )}
      {data?.role === mode && (
        <>
          <RecognitionHighlights cards={data.cards} locale={locale} />
          {mode === "owner" && (
            <div className={styles.management}>
              <h3>{t("Instructor records", "רישומי המדריך")}</h3>
              <p>
                {t(
                  "Only genuine native Fishing children and recorded attendance are selectable. No award changes a booking, grade or safety decision.",
                  "ניתן לבחור רק בילדי האקדמיה לדיג וברישומי נוכחות אמיתיים. ההוקרה אינה משנה הזמנה, ציון או החלטת בטיחות.",
                )}
              </p>
              <Editor
                eligibleChildren={data.children ?? []}
                send={send}
                t={t}
                busy={busy || Boolean(pending)}
              />
              {data.records?.map((r) => (
                <OwnerRecord
                  key={r.id + ":" + r.revision}
                  r={r}
                  eligibleChildren={data.children ?? []}
                  send={send}
                  t={t}
                  busy={busy || Boolean(pending)}
                />
              ))}
            </div>
          )}
          {mode === "parent" &&
            data.cards
              .filter((c) => c.own)
              .map((c) => (
                <ParentPermission
                  key={c.id + ":" + c.revision}
                  card={c}
                  send={send}
                  busy={busy || Boolean(pending)}
                  t={t}
                  locale={locale}
                />
              ))}
        </>
      )}
    </section>
  );
}
