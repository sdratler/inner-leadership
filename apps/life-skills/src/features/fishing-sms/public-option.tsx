import styles from './sms.module.css';

export function FishingSmsOption({phone, locale}: {phone: string; locale: 'en' | 'he'}) {
  const hebrew = locale === 'he';
  const display = phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
  return <aside className={styles.smsOption} aria-labelledby="sms-option-title">
    <h2 id="sms-option-title">{hebrew ? 'מעדיפים להירשם בהודעת טקסט?' : 'Prefer to sign up by text?'}</h2>
    <p>{hebrew ? <>שלחו <bdi>FISHING</bdi> למספר </> : <>Text <strong>FISHING</strong> to </>}
      <a href={'sms:' + phone + '?body=FISHING'}><bdi dir="ltr">{display}</bdi></a>
      {hebrew ? ' כדי לבקש להצטרף לטיול דיג.' : ' to request a fishing trip.'}</p>
  </aside>;
}
