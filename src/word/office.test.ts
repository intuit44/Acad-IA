import { createRequire } from 'node:module'

import { expect, test } from 'bun:test'

import { insertarDocumento, leerDocumento } from './office'

test('lee un campo anidado que Word omite en la búsqueda directa', async () => {
  const anterior = Object.getOwnPropertyDescriptor(globalThis, 'Word')
  const buscado = 'tema-control'
  const narrativo = 'campo-control'
  const control = (tag: string, value: string) => ({
    tag,
    getHtml: () => ({ value }),
  })
  const campo = control(narrativo, '<p>Objetivo nuevo</p>')
  const tema = control(buscado, '<p>Tema nuevo</p>')
  const coleccion = (items: Array<ReturnType<typeof control>>) => ({
    items,
    load: () => undefined,
  })
  Object.defineProperty(globalThis, 'Word', {
    configurable: true,
    value: {
      run: (operacion: (context: unknown) => Promise<unknown>) =>
        operacion({
          sync: () => Promise.resolve(),
          document: {
            contentControls: {
              getByTag: (tag: string) =>
                coleccion(tag === narrativo ? [campo] : []),
            },
            getContentControls: () => coleccion([tema]),
            body: { getContentControls: () => coleccion([]) },
          },
        }),
    },
  })
  try {
    expect(await leerDocumento([narrativo, buscado])).toEqual([
      '<p>Objetivo nuevo</p>',
      '<p>Tema nuevo</p>',
    ])
  } finally {
    if (anterior) Object.defineProperty(globalThis, 'Word', anterior)
    else Reflect.deleteProperty(globalThis, 'Word')
  }
})

test('reemplaza aunque Word falle al buscar por ID y al desagrupar', async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new () => {
      window: { DOMParser: typeof DOMParser; close: () => void }
    }
  }
  const dom = new JSDOM()
  const xml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body><w:sdt><w:sdtPr><w:tag w:val="AcadIaEstructura"/><w:id w:val="10"/><w:group/>' +
    '</w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt></w:body></w:document>'
  const pasos: Array<string> = []
  const grupo = {
    tag: 'AcadIaEstructura',
    cannotDelete: true,
    groupContentControl: {
      ungroup: () => {
        throw new Error('GeneralException')
      },
    },
    delete: (conservar: boolean) => {
      pasos.push('conservar:' + String(conservar))
    },
  }
  const valores = {
    DOMParser: dom.window.DOMParser,
    Office: { context: { requirements: { isSetSupported: () => true } } },
    Word: {
      run: (operacion: (context: unknown) => Promise<unknown>) =>
        operacion({
          sync: () => Promise.resolve(),
          document: {
            body: {
              getOoxml: () => ({ value: xml }),
              getContentControls: () => ({
                items: [grupo],
                load: () => undefined,
              }),
            },
            contentControls: {
              getByIdOrNullObject: () => {
                throw new Error('GeneralException')
              },
            },
            getContentControls: ({ types }: { types: Array<string> }) => {
              if (types.includes('Group')) throw new Error('GeneralException')
              return { items: [], load: () => undefined }
            },
            insertFileFromBase64: () => {
              pasos.push('reemplazar')
            },
          },
        }),
    },
  }
  const anteriores = Object.keys(valores).map((nombre) =>
    Object.getOwnPropertyDescriptor(globalThis, nombre),
  )
  for (const [nombre, value] of Object.entries(valores)) {
    Object.defineProperty(globalThis, nombre, { configurable: true, value })
  }
  try {
    await insertarDocumento('docx', [], true)
    expect(pasos).toEqual(['conservar:true', 'reemplazar'])
    expect(grupo.cannotDelete).toBe(false)
  } finally {
    Object.keys(valores).forEach((nombre, i) => {
      const descriptor = anteriores[i]
      if (descriptor) Object.defineProperty(globalThis, nombre, descriptor)
      else Reflect.deleteProperty(globalThis, nombre)
    })
    dom.window.close()
  }
})
