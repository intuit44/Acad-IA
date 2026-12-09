import { isEmptyRichText, sanitizeHtml } from '@/components/editor/sanitize'

const alineaciones = new Set(['left', 'right', 'center', 'justify'])
const etiquetas = new Set([
  'p',
  'br',
  'h1',
  'h2',
  'h3',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'b',
  'strong',
  'em',
  'i',
  'u',
  's',
  'del',
  'a',
  'div',
  'span',
  'font',
  'o:p',
  'section',
])

function reconstruirListas(doc: Document) {
  let pierdeFormato = false
  for (const parrafo of doc.body.querySelectorAll('p[style*="mso-list"]')) {
    const id = parrafo
      .getAttribute('style')
      ?.match(/\bmso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i)
    const marcador = parrafo.querySelector('span[style*="mso-list:Ignore"]')
    if (!id || !marcador || id[2] !== '1') {
      pierdeFormato = true
      continue
    }
    const ordenada = /^\s*(?:\d+|[a-z]|[ivxlcdm]+)[.)]/i.test(
      marcador.textContent,
    )
    const tipo = ordenada ? 'ol' : 'ul'
    const grupo = id[1] + ':' + id[3]
    const anterior = parrafo.previousElementSibling
    const lista =
      anterior?.localName === tipo &&
      anterior.getAttribute('data-word-lista') === grupo
        ? anterior
        : doc.createElement(tipo)
    lista.setAttribute('data-word-lista', grupo)
    if (!lista.isConnected) {
      const inicio = marcador.textContent.match(/^\s*(\d+)/)?.[1]
      if (ordenada && inicio && inicio !== '1') pierdeFormato = true
      parrafo.before(lista)
    }
    marcador.remove()
    const item = doc.createElement('li')
    item.append(...parrafo.childNodes)
    lista.append(item)
    parrafo.remove()
  }
  return pierdeFormato
}

export function convertirHtmlWord(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  let pierdeFormato = reconstruirListas(doc)
  for (const elemento of doc.body.querySelectorAll(
    'script, style, meta, link, xml',
  ))
    elemento.remove()

  for (const elemento of Array.from(
    doc.body.querySelectorAll<HTMLElement>('*'),
  ).reverse()) {
    const etiqueta = elemento.localName.toLowerCase()
    if (['img', 'svg', 'object', 'iframe'].includes(etiqueta)) {
      pierdeFormato = true
      elemento.remove()
      continue
    }

    if (!etiquetas.has(etiqueta)) pierdeFormato = true
    const clase = elemento.getAttribute('class') ?? ''
    const nivel =
      etiqueta === 'p'
        ? clase.match(/\b(?:Mso)?Heading([1-3])\b/i)?.[1]
        : undefined
    const estilo = elemento.style
    const peso = estilo.fontWeight
    const cursiva =
      estilo.fontStyle === 'italic' ||
      /\b(?:Mso)?(?:Intense)?Emphasis\b/i.test(clase)
    const decoracion = estilo.textDecoration
    if (
      estilo.backgroundColor ||
      (estilo.color && !['black', 'rgb(0, 0, 0)'].includes(estilo.color)) ||
      /\bmso-list:/i.test(elemento.getAttribute('style') ?? '')
    )
      pierdeFormato = true

    const alineacion = estilo.textAlign || elemento.getAttribute('align') || ''
    const reemplazo = nivel ? doc.createElement('h' + nivel) : elemento
    if (nivel) {
      reemplazo.append(...elemento.childNodes)
      elemento.replaceWith(reemplazo)
    }
    for (const attr of Array.from(reemplazo.attributes)) {
      if (
        attr.name !== 'href' ||
        etiqueta !== 'a' ||
        !/^(https?:\/\/|mailto:|#)[^\s<>"]*$/i.test(attr.value)
      ) {
        reemplazo.removeAttribute(attr.name)
      } else {
        reemplazo.setAttribute(
          'href',
          attr.value.replace(/^(HTTPS?:|MAILTO:)/i, (esquema) =>
            esquema.toLowerCase(),
          ),
        )
      }
    }
    if (
      alineaciones.has(alineacion) &&
      /^(p|h[1-3])$/.test(reemplazo.localName)
    ) {
      reemplazo.style.textAlign = alineacion
    }

    const textoEnLinea = etiqueta === 'span' || etiqueta === 'font'
    if (textoEnLinea || /^(p|h[1-3]|li)$/.test(etiqueta)) {
      const formatos = [
        [
          peso === 'bold' ||
            Number(peso) >= 600 ||
            /\b(?:Mso)?Strong\b/i.test(clase),
          'strong',
        ],
        [cursiva, 'em'],
        [decoracion.includes('underline'), 'u'],
        [decoracion.includes('line-through'), 's'],
      ] as const
      let nodos = Array.from(reemplazo.childNodes)
      for (const [aplicar, tag] of formatos) {
        if (!aplicar) continue
        const formato = doc.createElement(tag)
        formato.append(...nodos)
        nodos = [formato]
      }
      if (textoEnLinea) reemplazo.replaceWith(...nodos)
      else reemplazo.replaceChildren(...nodos)
    }
  }
  return { html: sanitizeHtml(doc.body.innerHTML), pierdeFormato }
}

/** Word incluye metadatos y envoltorios de presentación en cada lectura. */
export function firmaContenidoWord(html: string): string {
  const convertido = convertirHtmlWord(html).html
  if (isEmptyRichText(convertido)) return ''
  return convertido
    .replace(
      /<(\/?)(b|i|del)>/g,
      (_match, cierre: string, etiqueta: string) => {
        const equivalentes: Record<string, string> = {
          b: 'strong',
          i: 'em',
          del: 's',
        }
        return '<' + cierre + equivalentes[etiqueta] + '>'
      },
    )
    .replace(/>\s*[\r\n]+\s*</g, '><')
    .trim()
}
