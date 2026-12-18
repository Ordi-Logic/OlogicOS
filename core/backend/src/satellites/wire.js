import { EJSON } from 'bson';

/** Sérialisation canonique (EJSON) des messages maître↔satellite : ObjectId, Date, Binary… survivent au transport JSON. */
export const enc = (v) => EJSON.stringify(v, { relaxed: false });
export const dec = (s) => EJSON.parse(String(s), { relaxed: false });
