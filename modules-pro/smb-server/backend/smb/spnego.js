/** SPNEGO minimal : juste assez de DER pour transporter NTLMSSP (OID Microsoft) dans les tampons de sécurité de SMB2. */
const OID_SPNEGO = Buffer.from('06062b0601050502', 'hex');
const OID_NTLMSSP = Buffer.from('060a2b06010401823702020a', 'hex');

const len = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const der = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };

/** Jeton annoncé dans la réponse NEGOTIATE : « je sais faire NTLMSSP ». */
export const negTokenInit = () => der(0x60, OID_SPNEGO, der(0xa0, der(0x30, der(0xa0, der(0x30, OID_NTLMSSP)))));

/** Réponse SPNEGO : état 1 = en cours (avec défi), 0 = terminé, 2 = rejeté. */
export function negTokenResp({ state, token = null, mech = false }) {
  return der(0xa1, der(0x30,
    der(0xa0, der(0x0a, Buffer.from([state]))),
    mech ? der(0xa1, OID_NTLMSSP) : Buffer.alloc(0),
    token ? der(0xa2, der(0x04, token)) : Buffer.alloc(0)));
}

/** Le client a-t-il emballé NTLMSSP dans SPNEGO (0x60 init / 0xa1 réponse) ou l'envoie-t-il brut ? */
export const isWrapped = (buf) => buf.length > 0 && (buf[0] === 0x60 || buf[0] === 0xa1);
