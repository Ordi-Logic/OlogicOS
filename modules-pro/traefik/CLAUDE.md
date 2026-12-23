# Module traefik — notes

Doc : `docs/modules/traefik.md`.
- `validate.js` : seule porte d'entrée des valeurs qui finissent en configuration ou en script shell.
- `render.js` : JSON uniquement (jamais de concaténation YAML). Préfixe `ol-` réservé. Middleware manquant → route écartée.
- `service.js` : `onlyIfChanged` n'installe jamais et ne change jamais de cible (garde-fou de droits : ne pas l'assouplir).
- Tests : `modules-pro/traefik/test/traefik.test.js`.
- `external.js` (Traefik déjà installé) : n'écrit que `ologicos-<instance>.yml` ; ne jamais toucher au reste.
