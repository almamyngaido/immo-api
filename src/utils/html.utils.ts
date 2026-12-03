/** Échappe une valeur pour l'insérer dans du HTML (contenu ou attribut entre guillemets). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Sérialise une valeur en littéral JavaScript sûr à placer dans un <script>
 * inline (JSON.stringify seul laisse passer "</script>").
 */
export function jsLiteral(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    // U+2028 / U+2029 : valides en JSON mais fins de ligne en JS ancien.
    .split(String.fromCharCode(0x2028)).join('\\u2028')
    .split(String.fromCharCode(0x2029)).join('\\u2029');
}
