/** Elimina las viñetas y separadores que Word exporta junto con una etiqueta. */
export function limpiarEtiquetaTematica(valor: unknown): string {
  if (typeof valor !== 'string') return ''
  return valor
    .replace(/^[\s\u200b]*(?:[•·▪◦\uf0b7][\s\u200b]+)?/u, '')
    .replace(/[\t\r\n\u00a0\u200b]+/gu, ' ')
    .trim()
}
