/* eslint-disable @next/next/no-img-element -- registered assets without image transformation */
'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  academyCurrentCopy,
  currentFishingContact,
  currentFishingPortal,
  CURRENT_FISHING_ORIGIN,
} from './academy-current-copy.ts';
import { trip390LearningAssets } from './academy-trip390-learning-assets.ts';
import { trip390ReservationNotice } from './academy-trip390-reservation-notice.ts';
import { trip390StudentConduct } from './academy-trip390-student-conduct.ts';
import styles from './academy-current-content.module.css';

type Locale = 'en' | 'he';
export type AcademyCurrentContentProps = {
  locale: Locale;
  mainDomain?: boolean;
  signupOpen?: boolean;
  share?: ReactNode;
};
const slides = [
  { type: 'photo', path: 'night-fishing-2026-11-29', date: '2026-11-29', title: 'nightFishing', dateLabel: 'nightFishingDate', width: 899, height: 1599,
    alt: { en: 'Two boys fishing from a wooden pier at night, with a fish on the line.', he: 'שני ילדים דגים ממזח עץ בלילה, עם דג תלוי על החוט.' } },
  { type: 'video', path: 'canal-2026-11-27.mp4', poster: 'canal-2026-11-27.webp', date: '2026-11-27', title: 'canal', dateLabel: 'canalDate' },
  { type: 'photo', path: 'seminar-2026-11-22-1', date: '2026-11-22', title: 'seminar', dateLabel: 'seminarDate', width: 1280, height: 1707,
    alt: { en: 'A boy with a rod beside Rabbi Shlomo holding a bass at the seminar.', he: 'ילד עם חכה לצד הרב שלמה המחזיק דג בס בסדנה.' } },
  { type: 'photo', path: 'seminar-2026-11-22-2', date: '2026-11-22', title: 'seminar', dateLabel: 'seminarDate', width: 1280, height: 960,
    alt: { en: 'Children with fishing rods gather around Rabbi Shlomo and the bass beside the lake.', he: 'ילדים עם חכות סביב הרב שלמה ודג הבס לצד האגם.' } },
] as const;

export function AcademyPastTrips({ locale, mainDomain = false }: { locale: Locale; mainDomain?: boolean }) {
  const t = academyCurrentCopy[locale],
    origin = mainDomain ? CURRENT_FISHING_ORIGIN : '',
    asset = (path: string) => `${origin}/trips/past/${path}`;
  const [index, setIndex] = useState(0),
    [motion, setMotion] = useState(true),
    [autoRequested, setAutoRequested] = useState<boolean | null>(null),
    [hovered, setHovered] = useState(false),
    [focused, setFocused] = useState(false),
    [playing, setPlaying] = useState(false),
    [failed, setFailed] = useState(false),
    [visible, setVisible] = useState(true),
    [inView, setInView] = useState(false);
  const video = useRef<HTMLVideoElement>(null),
    gallery = useRef<HTMLElement>(null),
    swipe = useRef<{ x: number; y: number } | null>(null);
  const current = slides[index]!,
    requested = autoRequested ?? !motion,
    advancing = requested && !hovered && !focused && !playing && visible && inView && !failed;
  function move(delta: number, manual = true) {
    video.current?.pause();
    setPlaying(false);
    setFailed(false);
    if (manual) setAutoRequested(false);
    setIndex((value) => (value + delta + slides.length) % slides.length);
  }
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)'),
      sync = () => {
        setMotion(media.matches);
        if (media.matches) setAutoRequested(null);
      };
    sync();
    media.addEventListener('change', sync);
    const visibility = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', visibility);
    return () => {
      media.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      const frame = requestAnimationFrame(() => setInView(true));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(
      (entries) => setInView(entries.some((entry) => entry.isIntersecting)),
      { threshold: 0.2 },
    );
    if (gallery.current) observer.observe(gallery.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!advancing) return;
    const timer = window.setTimeout(() => {
      video.current?.pause();
      setPlaying(false);
      setFailed(false);
      setIndex((value) => (value + 1) % slides.length);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [advancing, index]);
  return (
    <section
      id="past-trips"
      ref={gallery}
      className={styles.section}
      aria-labelledby="current-past-title"
      aria-roledescription="carousel"
      data-current-gallery
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLVideoElement) return;
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          move((event.key === 'ArrowRight' ? 1 : -1) * (locale === 'he' ? -1 : 1));
        }
      }}
    >
      <div className={styles.sectionHeading}>
        <h2 id="current-past-title">{t.past}</h2>
        <p className={styles.audience}>{t.audience} <bdi dir="ltr">9–17</bdi></p>
      </div>
      <div className={styles.galleryTitle} aria-live={advancing ? 'off' : 'polite'}>
        <h3>{t[current.title]}</h3>
        <p>
          <time dateTime={current.date}>{t[current.dateLabel]}</time>
        </p>
      </div>
      <div
        className={styles.mediaFrame}
        data-gallery-index={index}
        onPointerDown={(event) => {
          if (event.pointerType !== 'touch' || (event.target as HTMLElement).closest('video,button,a'))
            return;
          swipe.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerCancel={() => {
          swipe.current = null;
        }}
        onPointerUp={(event) => {
          const start = swipe.current;
          swipe.current = null;
          if (!start) return;
          const dx = event.clientX - start.x,
            dy = event.clientY - start.y;
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5)
            move((dx < 0 ? 1 : -1) * (locale === 'he' ? -1 : 1));
        }}
      >
        {current.type === 'video' ? (
          <video
            key={current.path}
            ref={video}
            src={asset(current.path)}
            poster={asset(current.poster)}
            controls
            playsInline
            preload="none"
            aria-label={t.video}
            onPlay={() => {
              setPlaying(true);
              setAutoRequested(false);
            }}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={() => setFailed(true)}
          />
        ) : (
          <img
            key={current.path}
            src={asset(`${current.path}-${current.width}.webp`)}
            srcSet={`${asset(current.path + '-640.webp')} 640w, ${asset(`${current.path}-${current.width}.webp`)} ${current.width}w`}
            sizes="(max-width:767px) calc(100vw - 32px), (max-width:1200px) calc(100vw - 48px), 1112px"
            width={current.width}
            height={current.height}
            loading="lazy"
            decoding="async"
            alt={current.alt[locale]}
            onError={() => setFailed(true)}
          />
        )}
        {failed && (
          <p className={styles.mediaError} role="status">
            {current.type === 'video' ? t.videoUnavailable : t.imageUnavailable}
          </p>
        )}
      </div>
      <div className={styles.galleryControls}>
        <button type="button" onClick={() => move(-1)} aria-label={t.previous}>
          {t.previous}
        </button>
        <button type="button" onClick={() => setAutoRequested(!requested)} aria-pressed={!requested}>
          {requested ? t.pause : t.resume}
        </button>
        <button type="button" onClick={() => move(1)} aria-label={t.next}>
          {t.next}
        </button>
        <span className={styles.slideCount} aria-live="off">
          {t.slide} {index + 1} {t.of} {slides.length}
        </span>
      </div>
    </section>
  );
}

/** Shared current public presentation; no form, consent acceptance or identity
 * state. Immutable historical documents/callers remain in their existing lane. */
export function AcademyCurrentContent({
  locale,
  mainDomain = false,
  signupOpen = true,
  share,
}: AcademyCurrentContentProps) {
  const t = academyCurrentCopy[locale],
    root = useRef<HTMLDivElement>(null),
    contact = currentFishingContact(locale),
    primary = signupOpen ? currentFishingPortal(locale) : contact;
  const privacy = trip390ReservationNotice(locale),
    conduct = trip390StudentConduct(locale);
  const question = (key: string) => t.questions.find((item) => item[0] === key)!;
  useEffect(() => {
    const sync = () => {
      let id: string;
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return;
      }
      const target = root.current?.querySelectorAll<HTMLDetailsElement>('details[id]');
      const selected = Array.from(target ?? []).find((item) => item.id === id);
      if (!selected) return;
      if (selected.hasAttribute('data-current-faq'))
        root.current?.querySelectorAll<HTMLDetailsElement>('[data-current-faq]').forEach((item) => {
          if (item !== selected) item.open = false;
        });
      selected.open = true;
      selected.querySelector('summary')?.focus({ preventScroll: true });
      selected.scrollIntoView({ block: 'start', behavior: 'instant' });
    };
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);
  return (
    <div
      ref={root}
      className={styles.current}
      lang={locale}
      dir={locale === 'he' ? 'rtl' : 'ltr'}
      data-current-fishing-content
    >
      <AcademyPastTrips locale={locale} mainDomain={mainDomain} />
      <section id="learn" className={styles.section} aria-labelledby="current-learning-title">
        <div className={styles.sectionHeading}>
          <h2 id="current-learning-title">{t.learn}</h2>
        </div>
        <div className={styles.skills} data-jlfa-learning>
          {t.skills.map(([title, body], index) => {
            const asset = trip390LearningAssets[index]!;
            const path = mainDomain ? asset.src : 'filePath' in asset ? asset.filePath : asset.src;
            return (
              <article key={title} data-trip390-skill={index + 1}>
                <img
                  data-academy-scene={asset.assetId}
                  src={path}
                  width="1672"
                  height="941"
                  loading="lazy"
                  decoding="async"
                  alt={asset.alt[locale]}
                />
                <div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      <section
        id="about"
        className={`${styles.section} ${styles.founder}`}
        aria-labelledby="current-founder-title"
      >
        <img
          src="/groups/people/founder-head.jpg"
          width="180"
          height="180"
          loading="lazy"
          decoding="async"
          alt={t.founder}
        />
        <div>
          <h2 id="current-founder-title">{t.founder}</h2>
          <p>{t.bio}</p>
        </div>
      </section>
      <section id="faq" className={styles.section} aria-labelledby="current-faq-title">
        <div className={styles.sectionHeading}>
          <h2 id="current-faq-title">{t.faq}</h2>
        </div>
        <div className={styles.faqs}>
          {t.questions.map(([id, q, a]) => (
            <details
              key={id}
              id={`faq-${id}`}
              name="current-fishing-faq"
              data-current-faq
              onToggle={(event) => {
                if (event.currentTarget.open)
                  root.current?.querySelectorAll<HTMLDetailsElement>('[data-current-faq]').forEach((item) => {
                    if (item !== event.currentTarget) item.open = false;
                  });
              }}
            >
              <summary>
                <span className={styles.question}>{q}</span>
                <span className={styles.glyph} aria-hidden="true" />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
      <footer className={styles.footer}>
        <div className={styles.footerActions}>
          <a
            className={styles.primary}
            href={primary}
            {...(!signupOpen ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          >
            {signupOpen ? t.reserve : t.contact}
          </a>
          <a className={styles.contact} href={contact} target="_blank" rel="noopener noreferrer">
            {t.contact} <bdi>305-427-8909</bdi>
          </a>
        </div>
        <p className={styles.small}>{signupOpen ? t.nonbinding : t.held}</p>
        {share && <div className={styles.share}>{share}</div>}
        <nav
          className={styles.legalNav}
          aria-label={locale === 'he' ? 'פרטיות ומידע על ההשתתפות' : 'Privacy and participation information'}
        >
          <a href="#privacy">{t.privacy}</a>
          <a href="#terms">{t.participation}</a>
        </nav>
        <div className={styles.legalDetails}>
          <details id="privacy" data-privacy-source-version={privacy.version}>
            <summary>
              <span className={styles.question}>{t.privacy}</span>
              <span className={styles.glyph} aria-hidden="true" />
            </summary>
            <div tabIndex={0} role="region" aria-label={t.privacy}>
              {privacy.paragraphs.slice(2).map((p) => (
                <p key={p}>{p}</p>
              ))}
            </div>
          </details>
          <details id="terms" data-participation-source="ALIGNMENT-01/DECISIONS-07">
            <summary>
              <span className={styles.question}>{t.participation}</span>
              <span className={styles.glyph} aria-hidden="true" />
            </summary>
            <div tabIndex={0} role="region" aria-label={t.participation}>
              {['payment', 'cancellation', 'weather', 'media', 'safety'].map((key) => {
                const [, title, body] = question(key);
                return (
                  <section key={key}>
                    <h3>{title}</h3>
                    <p>{body}</p>
                  </section>
                );
              })}
              {conduct.sections.slice(0, 2).map((item) => (
                <section key={item.title}>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </section>
              ))}
            </div>
          </details>
        </div>
      </footer>
    </div>
  );
}
