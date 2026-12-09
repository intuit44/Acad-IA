import { createRequire } from 'node:module'

import { expect, test } from 'bun:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

import { firmaEstructuraWord, idGrupoAcadia } from './office'
import { prepararPlantilla } from './plantilla'

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new () => {
    window: {
      DOMParser: typeof DOMParser
      XMLSerializer: typeof XMLSerializer
      close: () => void
    }
  }
}

test('la plantilla conserva tablas, marca bloques editables y protege el contenido fijo', () => {
  const dom = new JSDOM()
  const propiedades = ['DOMParser', 'XMLSerializer'] as const
  const originales = propiedades.map((key) =>
    Object.getOwnPropertyDescriptor(globalThis, key),
  )
  for (const key of propiedades) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    })
  }
  try {
    const campo = {
      clave: 'perfil',
      html: '<p>Resolver <strong>algoritmos</strong> con <a href="https://example.com/a?x=1&amp;y=2">práctica</a>.</p>',
      marca: 'ACADIA123X0Z',
      titulo: 'Perfil',
      editable: true,
    }
    const adicional = {
      clave: 'modalidad',
      html: '<p>Presencial</p>',
      marca: 'ACADIA123X1Z',
      titulo: 'Modalidad',
      editable: false,
    }
    const original = zipSync({
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>ACADIA123X0Z</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
          '<w:p><w:r><w:t>ACADIA123X0Z</w:t></w:r></w:p><w:p><w:r><w:t>Pie</w:t></w:r></w:p>' +
          '<w:sectPr/></w:body></w:document>',
      ),
      'word/styles.xml': strToU8('estilos conservados'),
    })
    const preparado = prepararPlantilla(original, [campo, adicional])
    const partes = unzipSync(
      Uint8Array.from(atob(preparado.base64), (c) => c.charCodeAt(0)),
    )
    const xml = strFromU8(partes['word/document.xml'])
    expect(xml).toContain('<w:tbl>')
    expect(xml).toContain('algoritmos')
    expect(xml).toContain('Presencial')
    expect(xml).toContain('<w:b')
    expect(xml).toContain('<w:hyperlink')
    expect(xml).not.toContain('ACADIA123X0Z</w:t>')
    expect(xml).not.toContain('ACADIA123X1Z</w:t>')
    expect(strFromU8(partes['word/_rels/document.xml.rels'])).toContain(
      'Target="https://example.com/a?x=1&amp;y=2"',
    )
    expect(xml).toContain('<w:group')
    expect(idGrupoAcadia(xml)).toBeGreaterThan(0)
    expect(
      idGrupoAcadia(xml.replace('AcadIaEstructura', 'Grupo de usuario')),
    ).toBeUndefined()
    const firma = firmaEstructuraWord(xml, [campo.marca])
    expect(
      firmaEstructuraWord(xml.replace('Resolver ', 'Aplicar '), [campo.marca]),
    ).toBe(firma)
    expect(
      firmaEstructuraWord(xml.replace('>Pie<', '>Pie cambiado<'), [
        campo.marca,
      ]),
    ).not.toBe(firma)
    expect(() =>
      firmaEstructuraWord(xml.replace(/<w:group\s*\/>/, ''), [campo.marca]),
    ).toThrow()
    expect(xml).toContain('w:val="sdtLocked"')
    expect(xml).toContain('w:val="sdtContentLocked"')
    expect(xml).toContain('Campos adicionales de Acad-IA')
    expect(strFromU8(partes['word/styles.xml'])).toBe('estilos conservados')
    expect(preparado.campos.filter((item) => item.editable)).toEqual([campo])

    const marcaUnidad = 'ACADIA' + 'F'.repeat(32) + 'X0Z'
    const unidad = {
      clave: 'unidad.0',
      marca: marcaUnidad,
      titulo: 'Unidad 1',
      editable: true,
      textoPlano: 'Fundamentos',
    }
    const documentoUnidad = zipSync({
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:p><w:pPr><w:ind w:left="300"/></w:pPr><w:r><w:t xml:space="preserve">1. ' +
          marcaUnidad +
          '</w:t></w:r></w:p></w:body></w:document>',
      ),
    })
    const preparada = prepararPlantilla(documentoUnidad, [unidad])
    const partesUnidad = unzipSync(
      Uint8Array.from(atob(preparada.base64), (c) => c.charCodeAt(0)),
    )
    const docUnidad = new DOMParser().parseFromString(
      strFromU8(partesUnidad['word/document.xml']),
      'application/xml',
    )
    const parrafos = docUnidad.getElementsByTagNameNS('*', 'p')
    expect(parrafos.length).toBe(1)
    expect(parrafos[0].textContent).toBe('1. Fundamentos')
    expect(parrafos[0].getElementsByTagNameNS('*', 'ind').length).toBe(1)
  } finally {
    propiedades.forEach((key, i) => {
      const descriptor = originales[i]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    })
    dom.window.close()
  }
})
