import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inputClass } from '@ologicos/sdk';
import { CopyButton, ErrorBox, Field, Rows, attempt, useErrorText } from '../../components/common';
import { subnet, vlsm } from '../../lib/cidr';

export default function Cidr() {
  const { t, i18n } = useTranslation('mod:it-tools');
  const errorText = useErrorText();
  const [input, setInput] = useState('192.168.1.0/24');
  const [hosts, setHosts] = useState('');
  const out = input.trim() ? attempt(() => subnet(input)) : null;
  const s = out?.value;
  const split = s && hosts.trim() ? attempt(() => vlsm(input, hosts.trim().split(/[\s,;]+/).map(Number))) : null;
  const n = (v: string) => BigInt(v).toLocaleString(i18n.language);
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('cidr.input')}><input className={`${inputClass} font-mono`} value={input} spellCheck={false} placeholder="10.0.0.0/24 · 2001:db8::/64" onChange={(e) => setInput(e.target.value)} /></Field>
      {out?.error != null && <ErrorBox>{errorText(out.error)}</ErrorBox>}
      {s && (
        <Rows rows={[
          [t('cidr.network'), s.cidr],
          [t('cidr.netmask'), s.netmask],
          [t('cidr.wildcard'), s.wildcard],
          ...(s.broadcast ? [[t('cidr.broadcast'), s.broadcast] as [string, string]] : []),
          [t('cidr.first'), s.first],
          [t('cidr.last'), s.last],
          [t('cidr.hosts'), n(s.hosts)],
          [t('cidr.total'), n(s.total)],
        ]} />
      )}
      {s?.version === 4 && (
        <section className="flex flex-col gap-2">
          <h3 className="hud-label">{t('cidr.vlsm')}</h3>
          <Field label={t('cidr.vlsmInput')}><input className={`${inputClass} font-mono`} value={hosts} placeholder="100, 50, 25, 2" onChange={(e) => setHosts(e.target.value)} /></Field>
          {split?.error != null && <ErrorBox>{errorText(split.error)}</ErrorBox>}
          {split?.value && (
            <>
              <div className="overflow-auto rounded-md border border-hud-border bg-hud-bg/40">
                <table className="w-full text-left text-xs" data-testid="it-vlsm">
                  <thead className="text-hud-muted">
                    <tr>{['requested', 'capacity', 'subnet', 'netmask', 'range', 'broadcast'].map((k) => <th key={k} scope="col" className="px-2 py-1 font-medium">{t(`cidr.${k}`)}</th>)}</tr>
                  </thead>
                  <tbody className="font-mono">
                    {split.value.map((r) => (
                      <tr key={r.cidr} className="border-t border-hud-border">
                        <td className="px-2 py-1">{r.requested}</td><td className="px-2 py-1">{r.capacity}</td>
                        <td className="px-2 py-1 text-hud-primary">{r.cidr}</td><td className="px-2 py-1">{r.netmask}</td>
                        <td className="px-2 py-1">{r.first} – {r.last}</td><td className="px-2 py-1">{r.broadcast}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div><CopyButton text={split.value.map((r) => [r.cidr, r.netmask, r.first, r.last, r.broadcast].join('\t')).join('\n')} /></div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
