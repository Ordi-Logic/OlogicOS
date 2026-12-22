/** JSON sûr dans un bloc <script> : jamais de `</script>`, `<!--`, ni de séparateurs de ligne Unicode. */
export function safeJson(value) {
  return JSON.stringify(value ?? null).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
