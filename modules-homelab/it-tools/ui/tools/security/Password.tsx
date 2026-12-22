import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass } from '@ologicos/sdk';
import { ErrorBox, Field, Output, Segmented, attempt, useErrorText } from '../../components/common';
import { SaveToVault } from '../../components/SaveToVault';
import { CHARSETS, generatePassphrase, generatePassword, type Charset } from '../../lib/password';

const SETS = Object.keys(CHARSETS) as Charset[];
type Lang = 'fr' | 'en';
const loadWords: Record<Lang, () => Promise<{ wordlist: string[] }>> = {
  fr: () => import('@scure/bip39/wordlists/french.js'),
  en: () => import('@scure/bip39/wordlists/english.js'),
};

export default function Password() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [kind, setKind] = useState<'password' | 'passphrase'>('password');
  const [length, setLength] = useState(24);
  const [sets, setSets] = useState<Charset[]>(SETS);
  const [noAmbiguous, setNoAmbiguous] = useState(false);
  const [words, setWords] = useState(6);
  const [separator, setSeparator] = useState('-');
  const [lang, setLang] = useState<Lang>(i18n.language.startsWith('en') ? 'en' : 'fr');
  const [list, setList] = useState<string[] | null>(null);
  const [nonce, setNonce] = useState(0);
  const [out, setOut] = useState<ReturnType<typeof attempt<{ value: string; entropy: number }>> | null>(null);

  useEffect(() => {
    if (kind !== 'passphrase') return;
    let alive = true;
    setList(null);
    void loadWords[lang]().then((m) => { if (alive) setList(m.wordlist); });
    return () => { alive = false; };
  }, [kind, lang]);

  useEffect(() => {
    if (kind === 'password') setOut(attempt(() => generatePassword(length, sets, noAmbiguous)));
    else setOut(list ? attempt(() => generatePassphrase(words, separator, list)) : null);
  }, [kind, length, sets, noAmbiguous, words, separator, list, nonce]);

  const value = out?.value?.value ?? '';
  const bits = Math.floor(out?.value?.entropy ?? 0);
  const strength = bits < 50 ? 'weak' : bits < 80 ? 'fair' : 'strong';
  const tone = { weak: 'text-hud-danger', fair: 'text-hud-warn', strong: 'text-hud-ok' }[strength];
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <Segmented label={t('password.kind')} value={kind} onChange={setKind} options={[{ value: 'password', label: t('password.password') }, { value: 'passphrase', label: t('password.passphrase') }]} />
      {kind === 'password' ? (
        <>
          <Field label={t('password.length', { count: length })}><input type="range" className="accent-hud-accent" min={8} max={128} value={length} onChange={(e) => setLength(Number(e.target.value))} /></Field>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {SETS.map((s) => (
              <label key={s} className="flex items-center gap-1.5"><input type="checkbox" checked={sets.includes(s)} onChange={(e) => setSets(e.target.checked ? [...sets, s] : sets.filter((x) => x !== s))} />{t(`password.${s}`)}</label>
            ))}
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={noAmbiguous} onChange={(e) => setNoAmbiguous(e.target.checked)} />{t('password.noAmbiguous')}</label>
          </div>
        </>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('password.words', { count: words })}><input type="range" className="accent-hud-accent" min={3} max={12} value={words} onChange={(e) => setWords(Number(e.target.value))} /></Field>
          <Field label={t('password.separator')}><input className={inputClass} value={separator} maxLength={3} onChange={(e) => setSeparator(e.target.value)} /></Field>
          <Field label={t('password.language')}>
            <select className={inputClass} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="fr">{t('password.french')}</option>
              <option value="en">{t('password.english')}</option>
            </select>
          </Field>
        </div>
      )}
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      <Output label={t('password.result')} value={value} />
      {value && <p className={`text-xs ${tone}`} role="status">{t('password.entropy', { bits })} · {t(`password.${strength}`)}</p>}
      <div><Button onClick={() => setNonce((n) => n + 1)}>{t('password.regenerate')}</Button></div>
      {value && <SaveToVault key={value} secret={{ type: 'username_password', password: value }} />}
    </div>
  );
}
