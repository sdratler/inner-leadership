/** Current Website DECISIONS-07 below-hero copy, accepted by DECISIONS-08 and
 * adopted for ALIGNMENT-01. Historical offer/consent catalogs stay unchanged. */
export {
  TRIP_SERVICE_ORIGIN as CURRENT_FISHING_ORIGIN,
  tripPortalUrl as currentFishingPortal,
} from '../individual-trips/metadata.ts';
export const currentFishingContact = (locale: 'en' | 'he') =>
  'https://wa.me/13054278909?text=' +
  encodeURIComponent(
    locale === 'he'
      ? 'שלום הרב שלמה, אשמח לשמוע על טיולי הדיג לבנים שלי ועל התאריכים האפשריים.'
      : 'Hi Rabbi Shlomo, I’d like to ask about fishing trips for my boys and possible dates.',
  );
export const academyCurrentCopy = {
  en: {
    reserve: 'Reserve a Spot Now',
    audience: 'Fishing Adventures for Boys 9–15',
    past: 'Past Trips',
    canal: 'Canal Fishing',
    canalDate: 'Friday, 11/27/26',
    seminar: 'Bass Fishing Seminar',
    seminarDate: 'Sunday, 11/22/26 • Boca Raton',
    previous: 'Previous',
    next: 'Next',
    pause: 'Pause slideshow',
    resume: 'Start slideshow',
    slide: 'Slide',
    of: 'of',
    video: 'Canal fishing on November 27, 2026',
    videoUnavailable: 'This video could not be loaded.',
    imageUnavailable: 'This photograph could not be loaded.',
    learn: 'What They’ll Learn',
    skills: [
      ['Rods and reels', 'Choose and use the right setup.'],
      ['Knots and rigs', 'Tie dependable knots and rig a line.'],
      ['Hooks, bait and lures', 'Choose and prepare what goes on the hook.'],
      ['Casting', 'Cast with control and awareness of others.'],
      ['Reading the water', 'Recognize promising spots and adjust to conditions.'],
      ['Fish and equipment care', 'Handle fish carefully and look after your tackle.'],
    ],
    founder: 'Meet Rabbi Shlomo Dratler',
    bio: 'Shlomo Dratler is a North Miami Beach native who has spent years working in education and therapy. His approach emphasizes intrinsic motivation, self-awareness and practical responsibility. Jewish Leadership Fishing Academy brings that approach into hands-on fishing, meaningful relationships and Torah values.',
    faq: 'FAQ',
    questions: [
      [
        'trips',
        'What kinds of trips do you offer?',
        'Half-day local pier fishing and full-day Florida Keys bridge fishing. Regular outings are planned for Sundays, in a Torah atmosphere.',
      ],
      [
        'price',
        'How much does a trip cost?',
        'Local: $150; each additional sibling $100. Keys: $300; each additional sibling $250. Your final price is confirmed before booking.',
      ],
      [
        'included',
        'What is included?',
        'Transportation, fishing rod, bait, tackle and water. Bring your own food.',
      ],
      ['experience', 'Do I need fishing experience?', 'No. Beginners and experienced anglers are welcome.'],
      [
        'pickup',
        'Where are pickup and drop-off?',
        'Boca Raton, Hollywood, North Miami Beach or Miami Beach. The actual pickup and return points are confirmed for each trip.',
      ],
      [
        'signup',
        'How do I sign up?',
        "Register for free and choose one or more dates. You can request all selected trips or any one of them. We'll contact you when a suitable group is forming.",
      ],
      [
        'payment',
        'When do I pay?',
        'When you accept a trip offer, you have 48 hours from when it was sent to pay by invoice or arrange cash with us. Your trip is confirmed when the required group and payment conditions are met.',
      ],
      [
        'cancellation',
        'What if I cancel?',
        'If you cancel at least 24 hours before departure, your payment becomes credit for a future trip. No cash refunds for parent cancellations. Credit is not guaranteed for late cancellations or no-shows.',
      ],
      [
        'weather',
        'What if the weather changes?',
        'If we postpone a trip, we will contact you to arrange another date and preserve your payment as trip credit. Operator cancellation/group failure remains a separate policy, not parent cancellation.',
      ],
      [
        'media',
        'Are phones allowed?',
        "We organize media-permitted and no-media groups. In no-media groups, smartphones, tablets and devices that can play or stream videos are not allowed, even if filtered or offline. Video-incapable gaming devices are permitted only with the instructor's permission.",
      ],
      [
        'safety',
        'What are the safety and conduct rules?',
        "Boys must follow the instructor's directions, stay with the group and respect one another. Serious unsafe behavior can lead to immediate removal. Full applicable rules and consents remain available before participation.",
      ],
      [
        'seasonal',
        'Are there Summer or Pesach trips?',
        'Register your interest for Summer and Pesach trips, including during Pesach. Dates and details will follow.',
      ],
    ],
    contact: 'WhatsApp Rabbi Shlomo',
    privacy: 'Privacy',
    participation: 'Participation information',
    nonbinding: 'Free signup and date requests do not confirm or hold a place. No payment now.',
    held: 'Online signup is currently unavailable. Ask Rabbi Shlomo about possible dates on WhatsApp.',
    nav: { 'past-trips': 'Past Trips', learn: 'Fishing skills', about: 'Meet Shlomo', faq: 'FAQ' },
  },
  he: {
    reserve: 'שריינו מקום עכשיו',
    audience: 'טיולי דיג לבנים בגילי 9–15',
    past: 'טיולים קודמים',
    canal: 'דיג בתעלה',
    canalDate: 'יום שישי, 27.11.26',
    seminar: 'סדנת דיג בס',
    seminarDate: 'יום ראשון, 22.11.26 • בוקה רטון',
    previous: 'הקודם',
    next: 'הבא',
    pause: 'השהיית המצגת',
    resume: 'הפעלת המצגת',
    slide: 'תמונה',
    of: 'מתוך',
    video: 'דיג בתעלה ביום שישי, 27 בנובמבר 2026',
    videoUnavailable: 'לא ניתן לטעון את הסרטון כרגע.',
    imageUnavailable: 'לא ניתן לטעון את התמונה כרגע.',
    learn: 'מה לומדים?',
    skills: [
      ['חכות ורולרים', 'בחירה ושימוש בציוד המתאים.'],
      ['קשרים וריגים', 'קשירת קשרים חזקים והכנת החוט לדיג.'],
      ['קרסים, פיתיונות ודמויים', 'בחירה והכנת פיתיונות.'],
      ['הטלה', 'הטלה בשליטה ותוך התחשבות באחרים.'],
      ['קריאת המים', 'זיהוי מקומות מתאימים והתאמה לתנאים.'],
      ['טיפול בדגים ובציוד', 'טיפול זהיר בדגים ושמירה על הציוד.'],
    ],
    founder: 'הכירו את הרב שלמה דרטלר',
    bio: 'שלמה דרטלר גדל בנורת׳ מיאמי ביץ׳ ועוסק זה שנים בחינוך ובטיפול. גישתו מדגישה מוטיבציה פנימית, מודעות עצמית ואחריות מעשית. האקדמיה לדיג ולמנהיגות יהודית משלבת גישה זו בדיג מעשי, בקשרים משמעותיים ובערכי תורה.',
    faq: 'שאלות נפוצות',
    questions: [
      [
        'trips',
        'אילו טיולים אתם מציעים?',
        'טיולי דיג של חצי יום ברציפים באזור וטיולי יום מלא לדיג מגשרים בפלורידה קיז. הטיולים הרגילים מתוכננים לימי ראשון, באווירה תורנית.',
      ],
      [
        'price',
        'כמה עולה טיול?',
        'מקומי: $150; כל אח נוסף $100. קיז: $300; כל אח נוסף $250. המחיר הסופי יאושר לפני ההזמנה.',
      ],
      ['included', 'מה כלול?', 'הסעה, חכה, פיתיון, ציוד דיג ומים. יש להביא אוכל מהבית.'],
      ['experience', 'האם צריך ניסיון בדיג?', 'לא. הטיולים מתאימים למתחילים ולבנים בעלי ניסיון.'],
      [
        'pickup',
        'איפה האיסוף והחזרה?',
        'בוקה רטון, הוליווד, נורת׳ מיאמי ביץ׳ או מיאמי ביץ׳. נקודות האיסוף והחזרה יאושרו לכל טיול.',
      ],
      [
        'signup',
        'איך נרשמים?',
        'נרשמים בחינם ובוחרים תאריך אחד או יותר. אפשר לבקש את כל הטיולים שנבחרו או אחד מהם. ניצור קשר כשתתגבש קבוצה מתאימה.',
      ],
      [
        'payment',
        'מתי משלמים?',
        'לאחר קבלת הצעה לטיול, יש 48 שעות ממועד שליחתה לשלם באמצעות חשבונית או לתאם תשלום במזומן. ההשתתפות תאושר כשיתקיימו תנאי הקבוצה והתשלום.',
      ],
      [
        'cancellation',
        'מה קורה אם מבטלים?',
        'בביטול לפחות 24 שעות לפני היציאה, התשלום יישמר כזיכוי לטיול עתידי. אין החזר כספי בביטול מצד ההורים. בביטול מאוחר או באי־הגעה אין התחייבות לזיכוי.',
      ],
      [
        'weather',
        'מה קורה אם מזג האוויר לא מתאים?',
        'אם הטיול יידחה, ניצור קשר לתיאום מועד אחר והתשלום יישמר כזיכוי לטיול.',
      ],
      [
        'media',
        'האם מותר להביא טלפונים?',
        'אנו מרכיבים קבוצות עם מדיה וללא מדיה. בקבוצות ללא מדיה אין להביא סמארטפונים, טאבלטים או מכשירים היכולים לנגן או להזרים סרטונים, גם אם הם מסוננים או לא מחוברים לרשת. מכשירי משחק ללא יכולת הצגת סרטונים מותרים רק באישור המדריך.',
      ],
      [
        'safety',
        'מהם כללי הבטיחות וההתנהגות?',
        'על הבנים להישמע להוראות המדריך, להישאר עם הקבוצה ולכבד זה את זה. התנהגות מסוכנת חמורה עלולה להביא להפסקת ההשתתפות באופן מיידי. הכללים המלאים יוצגו לפני ההשתתפות.',
      ],
      [
        'seasonal',
        'האם יהיו טיולי קיץ ופסח?',
        'אפשר להירשם להתעניינות בטיולי קיץ ופסח, כולל במהלך פסח. תאריכים ופרטים יימסרו בהמשך.',
      ],
    ],
    contact: 'וואטסאפ לרב שלמה',
    privacy: 'פרטיות',
    participation: 'מידע על ההשתתפות',
    nonbinding: 'ההרשמה ובקשת התאריכים בחינם ואינן אישור או שמירת מקום. אין צורך לשלם כעת.',
    held: 'ההרשמה המקוונת אינה זמינה כרגע. אפשר לשאול את הרב שלמה על תאריכים בוואטסאפ.',
    nav: {
      'past-trips': 'טיולים קודמים',
      learn: 'מיומנויות דיג',
      about: 'הכירו את שלמה',
      faq: 'שאלות נפוצות',
    },
  },
} as const;
