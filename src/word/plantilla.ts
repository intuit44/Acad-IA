import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

import {
  ensureRichtextNumberingParts,
  richtextHtmlToWordXml,
} from '../../supabase/functions/_shared/richtextWordXml'

const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const rutaDocumento = 'word/document.xml'

export type MarcaWord = {
  clave: string
  marca: string
  titulo: string
  editable: boolean
  textoPlano?: string
  html?: string
}

export function prepararPlantilla(
  archivo: Uint8Array,
  campos: Array<MarcaWord>,
): { base64: string; campos: Array<MarcaWord> } {
  const partes = unzipSync(archivo)
  const principal = partes[rutaDocumento]
  if (!Object.hasOwn(partes, rutaDocumento))
    throw new Error('Acad-IA no devolvió una plantilla de Word válida.')
  const doc = new DOMParser().parseFromString(
    strFromU8(principal),
    'application/xml',
  )
  const cuerpo = doc.getElementsByTagNameNS(ns, 'body').item(0)
  if (!cuerpo) throw new Error('La plantilla de Word no contiene un documento.')
  const body = cuerpo
  let id = Math.floor(Math.random() * 1_000_000_000)
  const metadatos = { usaNumeracion: false }
  const nsRel = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const rutaRel = 'word/_rels/document.xml.rels'
  const rel = new DOMParser().parseFromString(
    Object.hasOwn(partes, rutaRel)
      ? strFromU8(partes[rutaRel])
      : '<Relationships xmlns="' + nsRel + '"/>',
    'application/xml',
  )
  const enlaces = new Map<string, string>()

  function registrarEnlace(href: string) {
    if (!/^(https?:\/\/|mailto:)/i.test(href)) return undefined
    const previo = enlaces.get(href)
    if (previo) return previo
    const identificador = 'rIdAcadIa' + crypto.randomUUID().replaceAll('-', '')
    const enlace = rel.createElementNS(nsRel, 'Relationship')
    enlace.setAttribute('Id', identificador)
    enlace.setAttribute(
      'Type',
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
    )
    enlace.setAttribute('Target', href)
    enlace.setAttribute('TargetMode', 'External')
    rel.documentElement.append(enlace)
    enlaces.set(href, identificador)
    return identificador
  }

  function nodo(nombre: string, valor?: string) {
    const el = doc.createElementNS(ns, 'w:' + nombre)
    if (valor !== undefined) el.setAttributeNS(ns, 'w:val', valor)
    return el
  }

  function control(contenido: Array<Node>, campo?: MarcaWord, grupo = false) {
    const sdt = nodo('sdt')
    const props = nodo('sdtPr')
    if (campo) props.append(nodo('alias', campo.titulo))
    props.append(
      nodo('tag', grupo ? 'AcadIaEstructura' : (campo?.marca ?? 'AcadIaFijo')),
    )
    props.append(
      nodo('id', String(++id)),
      nodo('lock', grupo || campo?.editable ? 'sdtLocked' : 'sdtContentLocked'),
    )
    if (grupo) props.append(nodo('group'))
    // Word puede omitir controles de texto plano dentro de un grupo al importar.
    if (campo) props.append(nodo('richText'))
    const texto = nodo('sdtContent')
    contenido[0].parentNode?.insertBefore(sdt, contenido[0])
    texto.append(...contenido)
    sdt.append(props, texto)
    if (campo?.textoPlano !== undefined) {
      const nodos = Array.from(texto.getElementsByTagNameNS(ns, 't'))
      const fragmento = nodos.map((n) => n.textContent).join('')
      const marca = fragmento.match(/ACADIA[A-F0-9]{32}X\d+Z/)?.[0]
      if (marca && nodos.length) {
        nodos[0].textContent = fragmento.replace(marca, campo.textoPlano)
        for (const n of nodos.slice(1)) n.textContent = ''
      }
    } else if (campo?.html !== undefined) {
      const original = texto.getElementsByTagNameNS(ns, 'p').item(0)
      const originales = original?.getElementsByTagNameNS(ns, 'pPr').item(0)
      const resultado = richtextHtmlToWordXml(campo.html, registrarEnlace)
      metadatos.usaNumeracion ||= resultado.usesNumbering
      const xml = new DOMParser().parseFromString(
        '<contenido xmlns:w="' +
          ns +
          '" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          resultado.xml +
          '</contenido>',
        'application/xml',
      )
      const parrafos = Array.from(xml.documentElement.children, (parrafo) =>
        doc.importNode(parrafo, true),
      )
      for (const parrafo of parrafos) {
        if (originales && !parrafo.getElementsByTagNameNS(ns, 'pPr').length) {
          const propiedades = originales.cloneNode(true) as Element
          // Cargar texto nunca debe copiar un salto de sección a cada párrafo.
          propiedades.getElementsByTagNameNS(ns, 'sectPr').item(0)?.remove()
          parrafo.prepend(propiedades)
        }
      }
      texto.replaceChildren(...parrafos)
    }
  }

  const pendientes = new Map(campos.map((campo) => [campo.marca, campo]))
  const todas = new Map(pendientes)
  for (const parrafo of Array.from(body.getElementsByTagNameNS(ns, 'p'))) {
    const textos = Array.from(parrafo.getElementsByTagNameNS(ns, 't')).filter(
      (t) => {
        let padre = t.parentElement
        while (padre && padre.localName !== 'p') padre = padre.parentElement
        return padre === parrafo
      },
    )
    const texto = textos.map((t) => t.textContent).join('')
    const campo = todas.get(texto.trim())
    if (campo) {
      if (pendientes.delete(campo.marca)) control([parrafo], campo)
      else {
        // Una plantilla puede repetir el mismo dato. Todas las apariciones
        // reciben el valor inicial; la primera es la que se sincroniza.
        const copia = {
          ...campo,
          marca: campo.marca + 'R' + id,
          editable: false,
        }
        campos = [...campos, copia]
        control([parrafo], copia)
      }
      continue
    }
    const marcasMixtas = Array.from(todas.keys()).filter((marca) =>
      texto.includes(marca),
    )
    for (const marca of marcasMixtas) {
      const campoMixto = todas.get(marca)!
      const t = textos.find((valor) => valor.textContent.includes(marca))
      const run = t?.parentElement
      if (
        !t ||
        !run ||
        run.parentElement !== parrafo ||
        marcasMixtas.length > 1
      ) {
        throw new Error(
          'La plantilla combina un campo con una etiqueta de una forma que Word no puede proteger.',
        )
      }

      if (
        campoMixto.textoPlano !== undefined &&
        run.getElementsByTagNameNS(ns, 't').length === 1
      ) {
        const [antes, despues] = t.textContent.split(marca)
        const referencia = run.cloneNode(true) as Element
        referencia.getElementsByTagNameNS(ns, 't')[0].textContent = marca
        t.textContent = antes
        run.after(referencia)
        if (despues) {
          const sufijo = run.cloneNode(true) as Element
          sufijo.getElementsByTagNameNS(ns, 't')[0].textContent = despues
          referencia.after(sufijo)
        }
        if (pendientes.delete(marca)) control([referencia], campoMixto)
        else {
          const copia = {
            ...campoMixto,
            marca: marca + 'R' + id,
            editable: false,
          }
          campos = [...campos, copia]
          control([referencia], copia)
        }
        continue
      }

      // En un renglón mixto la etiqueta se queda en la plantilla y el valor
      // se edita en un bloque con espacio para más de un párrafo.
      t.textContent = t.textContent.replace(marca, '')
      const referencia = nodo('p')
      referencia.append(run.cloneNode(true))
      referencia.getElementsByTagNameNS(ns, 't')[0].textContent = marca
      parrafo.after(referencia)
      if (pendientes.delete(marca)) control([referencia], campoMixto)
      else {
        const copia = {
          ...campoMixto,
          marca: marca + 'R' + id,
          editable: false,
        }
        campos = [...campos, copia]
        control([referencia], copia)
      }
    }
    if (!parrafo.getElementsByTagNameNS(ns, 'sdt').length) control([parrafo])
  }

  if (campos.length && pendientes.size === campos.length) {
    throw new Error(
      'La plantilla no devolvió campos vinculados. Actualiza la función de documentos de Acad-IA y confirma que la plantilla tenga campos del plan o asignatura.',
    )
  }
  if (pendientes.size) {
    const seccion =
      Array.from(body.children).find((n) => n.localName === 'sectPr') ?? null
    function agregarParrafo(valor: string) {
      const p = nodo('p')
      const run = nodo('r')
      const t = nodo('t')
      t.textContent = valor
      run.append(t)
      p.append(run)
      body.insertBefore(p, seccion)
      return p
    }
    control([agregarParrafo('Campos adicionales de Acad-IA')])
    for (const campo of pendientes.values()) {
      control([agregarParrafo(campo.titulo)])
      control([agregarParrafo(campo.marca)], campo)
    }
  }

  const bloques = Array.from(body.children).filter(
    (elemento) => elemento.localName !== 'sectPr',
  )
  if (bloques.length) control(bloques, undefined, true)

  const textoVisible = Array.from(
    body.getElementsByTagNameNS(ns, 't'),
    (fragmento) => fragmento.textContent,
  ).join('')
  if (
    campos.some(
      (campo) =>
        (campo.html !== undefined || campo.textoPlano !== undefined) &&
        textoVisible.includes(campo.marca),
    )
  ) {
    throw new Error(
      'Quedaron campos sin completar. Word conservó el documento que ya estaba abierto.',
    )
  }
  partes[rutaDocumento] = strToU8(new XMLSerializer().serializeToString(doc))
  if (enlaces.size)
    partes[rutaRel] = strToU8(new XMLSerializer().serializeToString(rel))
  if (metadatos.usaNumeracion) ensureRichtextNumberingParts(partes)
  const zip = zipSync(partes)
  if (zip.length > 4 * 1024 * 1024)
    throw new Error('La plantilla supera el tamaño permitido por Word.')
  let binario = ''
  for (let i = 0; i < zip.length; i += 8192)
    binario += String.fromCharCode(...zip.subarray(i, i + 8192))
  return { base64: btoa(binario), campos }
}
