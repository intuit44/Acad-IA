import { strFromU8, unzipSync } from 'fflate'

const wordNS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/** Compara únicamente la estructura y el contenido fijo, fuera de las tarjetas. */
export function firmaEstructuraWord(xml: string, editables: Array<string>) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const body = doc.getElementsByTagNameNS(wordNS, 'body').item(0)
  if (!body) throw new Error('Word no devolvió la estructura del documento.')
  const permitidos = new Set(editables)
  const elementos = new Set(['tbl', 'tr', 'tc', 'p', 'br', 'drawing', 'sectPr'])
  function partes(elemento: Element): Array<string> {
    if (elemento.namespaceURI === wordNS) {
      if (elemento.localName === 'sdt') {
        const props = Array.from(elemento.children).find(
          (hijo) => hijo.localName === 'sdtPr',
        )
        const tag =
          props
            ?.getElementsByTagNameNS(wordNS, 'tag')
            .item(0)
            ?.getAttributeNS(wordNS, 'val') ?? ''
        const grupo = Boolean(
          props?.getElementsByTagNameNS(wordNS, 'group').length,
        )
        if (permitidos.has(tag)) {
          const bloqueo = props
            ?.getElementsByTagNameNS(wordNS, 'lock')
            .item(0)
            ?.getAttributeNS(wordNS, 'val')
          return ['editable:' + tag + ':' + bloqueo]
        }
        return [
          'sdt:' + tag + ':' + grupo,
          ...Array.from(elemento.children).flatMap(partes),
          '/sdt',
        ]
      }
      if (elemento.localName === 't') return ['texto:' + elemento.textContent]
      if (elemento.localName === 'sdtPr') return []
    }
    const hijos = Array.from(elemento.children).flatMap(partes)
    return elementos.has(elemento.localName)
      ? [elemento.localName, ...hijos, '/' + elemento.localName]
      : hijos
  }
  const resultado = partes(body)
  if (!resultado.includes('sdt:AcadIaEstructura:true')) {
    throw new Error('Word no conservó el grupo protegido de la plantilla.')
  }
  return JSON.stringify(resultado)
}

// Subconjunto de Office.js utilizado por el complemento. El runtime lo carga Word.
type Resultado<T> =
  | { status: 'succeeded'; value: T }
  | { status: 'failed'; error: { message: string } }

type ArchivoWord = {
  sliceCount: number
  getSliceAsync: (
    indice: number,
    callback: (r: Resultado<{ data: Array<number> }>) => void,
  ) => void
  closeAsync: () => void
}

async function xmlDesdeArchivo() {
  const archivo = await new Promise<ArchivoWord>((resolve, reject) => {
    Office.context.document.getFileAsync(
      'compressed',
      { sliceSize: 65536 },
      (r) =>
        r.status === 'succeeded'
          ? resolve(r.value)
          : reject(new Error(r.error.message)),
    )
  })
  try {
    const trozos: Array<Uint8Array> = []
    for (let i = 0; i < archivo.sliceCount; i++) {
      trozos.push(
        await new Promise<Uint8Array>((resolve, reject) => {
          archivo.getSliceAsync(i, (r) =>
            r.status === 'succeeded'
              ? resolve(Uint8Array.from(r.value.data))
              : reject(new Error(r.error.message)),
          )
        }),
      )
    }
    const bytes = new Uint8Array(
      trozos.reduce((total, parte) => total + parte.length, 0),
    )
    let inicio = 0
    for (const trozo of trozos) {
      bytes.set(trozo, inicio)
      inicio += trozo.length
    }
    return strFromU8(unzipSync(bytes)['word/document.xml'])
  } finally {
    archivo.closeAsync()
  }
}

async function leerXmlDocumento() {
  try {
    return await Word.run(async (context) => {
      const estructura = context.document.body.getOoxml()
      await context.sync()
      return estructura.value
    })
  } catch (error) {
    // Word puede fallar al serializar mediante Body.getOoxml tras importar
    // una plantilla protegida. Obtén entonces el XML del DOCX en memoria.
    if (
      !(
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === 'GeneralException'
      )
    )
      throw error
    return xmlDesdeArchivo()
  }
}

async function leerFirma(marcas: Array<string>) {
  return firmaEstructuraWord(await leerXmlDocumento(), marcas)
}

export function idGrupoAcadia(xml: string): number | undefined {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const body = doc.getElementsByTagNameNS(wordNS, 'body').item(0)
  const grupos = Array.from(body?.children ?? [])
    .filter((nodo) => nodo.namespaceURI === wordNS && nodo.localName === 'sdt')
    .map((grupo) =>
      Array.from(grupo.children).find((hijo) => hijo.localName === 'sdtPr'),
    )
    .filter(
      (props) =>
        props?.getElementsByTagNameNS(wordNS, 'group').length &&
        props
          .getElementsByTagNameNS(wordNS, 'tag')
          .item(0)
          ?.getAttributeNS(wordNS, 'val') === 'AcadIaEstructura',
    )
  if (grupos.length !== 1) return undefined
  const valor = grupos[0]
    ?.getElementsByTagNameNS(wordNS, 'id')
    .item(0)
    ?.getAttributeNS(wordNS, 'val')
  return valor && /^-?\d+$/.test(valor) ? Number(valor) : undefined
}

export function tieneCamposAcadia(xml: string): boolean {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const tags = Array.from(
    doc.getElementsByTagNameNS(wordNS, 'tag'),
    (tag) => tag.getAttributeNS(wordNS, 'val') ?? '',
  )
  return (
    tags.includes('AcadIaFijo') &&
    tags.some((tag) => /^ACADIA[A-F0-9]{32}X\d+Z(R\d+)?$/.test(tag))
  )
}

export async function documentoTienePlantilla() {
  const xml = await leerXmlDocumento()
  return idGrupoAcadia(xml) !== undefined || tieneCamposAcadia(xml)
}

type Dialogo = {
  addEventHandler: (event: string, handler: (args: unknown) => void) => void
  close: () => void
}

type Bloque = {
  isNullObject: boolean
  load: (propiedad: string) => void
  parentContentControlOrNullObject: Bloque
  title: string
  tag: string
  cannotEdit: boolean
  cannotDelete: boolean
  groupContentControl: { ungroup: () => void }
  getHtml: () => { value: string }
  delete: (keepContent: boolean) => void
}

type Contexto = {
  document: {
    insertFileFromBase64: (
      base64: string,
      location: 'Replace',
      options: Record<string, boolean>,
    ) => void
    getContentControls: (options: {
      types: Array<
        | 'Group'
        | 'RichText'
        | 'PlainText'
        | 'RichTextInline'
        | 'RichTextParagraphs'
        | 'PlainTextInline'
        | 'PlainTextParagraphs'
      >
    }) => Contexto['document']['contentControls']
    body: {
      getOoxml: () => { value: string }
      getContentControls: (options: {
        types: Array<
          | 'Group'
          | 'RichText'
          | 'PlainText'
          | 'RichTextInline'
          | 'RichTextParagraphs'
          | 'PlainTextInline'
          | 'PlainTextParagraphs'
        >
      }) => Contexto['document']['contentControls']
      text: string
      load: (property: string) => void
    }
    contentControls: {
      items: Array<Bloque>
      load: (property: string) => void
      getByIdOrNullObject: (id: number) => Bloque
      getByTag: (tag: string) => {
        load: (property: string) => void
        items: Array<Bloque>
      }
    }
  }
  sync: () => Promise<void>
}

declare global {
  const Office: {
    onReady: () => Promise<{ host: string | null }>
    context: {
      platform: string
      document: {
        getFileAsync: (
          tipo: 'compressed',
          opciones: { sliceSize: number },
          callback: (r: Resultado<ArchivoWord>) => void,
        ) => void
      }
      requirements: {
        isSetSupported: (set: string, version: string) => boolean
      }
      ui: {
        displayDialogAsync: (
          url: string,
          options: { height: number; width: number },
          callback: (result: Resultado<Dialogo>) => void,
        ) => void
        messageParent: (
          message: string,
          options: { targetOrigin: string },
        ) => void
      }
    }
    EventType: { DialogMessageReceived: string; DialogEventReceived: string }
  }
  const Word: {
    run: <T>(callback: (context: Contexto) => Promise<T>) => Promise<T>
  }
}

export function iniciarDialogo() {
  const nonce = crypto.randomUUID()
  const url = new URL(location.href)
  url.search = ''
  url.searchParams.set('acceso', nonce)
  return new Promise<{ access_token: string; refresh_token: string }>(
    (resolve, reject) => {
      Office.context.ui.displayDialogAsync(
        url.href,
        { height: 55, width: 35 },
        (result) => {
          if (result.status === 'failed')
            return reject(new Error(result.error.message))
          const dialog = result.value
          dialog.addEventHandler(Office.EventType.DialogEventReceived, () => {
            dialog.close()
            reject(new Error('Se cerró el inicio de sesión.'))
          })
          dialog.addEventHandler(
            Office.EventType.DialogMessageReceived,
            (args) => {
              const event = args as { origin?: string; message?: string }
              if (event.origin && event.origin !== location.origin) return
              try {
                const message = JSON.parse(event.message ?? '{}')
                if (
                  message.nonce !== nonce ||
                  typeof message.access_token !== 'string' ||
                  typeof message.refresh_token !== 'string'
                )
                  return
                resolve({
                  access_token: message.access_token,
                  refresh_token: message.refresh_token,
                })
                dialog.close()
              } catch {
                dialog.close()
                reject(
                  new Error(
                    'Word recibió una respuesta de inicio de sesión inválida.',
                  ),
                )
              }
            },
          )
        },
      )
    },
  )
}

async function consultarWord<T>(paso: string, consulta: () => Promise<T>) {
  try {
    return await consulta()
  } catch (error) {
    console.warn('Acad-IA: ' + paso, error)
    return undefined
  }
}

export async function insertarDocumento(
  base64: string,
  campos: Array<{ marca: string; editable: boolean; titulo?: string }>,
  anterior: boolean,
) {
  const xmlAnterior = anterior ? await leerXmlDocumento() : undefined
  const idAnterior =
    xmlAnterior === undefined ? undefined : idGrupoAcadia(xmlAnterior)
  if (
    xmlAnterior !== undefined &&
    idAnterior === undefined &&
    !tieneCamposAcadia(xmlAnterior)
  ) {
    throw new Error(
      'No se pudo verificar que el documento abierto pertenezca a una plantilla de Acad-IA.',
    )
  }
  await Word.run(async (context) => {
    const body = context.document.body
    const controles = context.document.contentControls
    if (!anterior) {
      body.load('text')
      controles.load('items/tag')
      await context.sync()
      if (body.text.trim() || controles.items.length) {
        throw new Error(
          'Abre un documento en blanco para cargar la plantilla de Acad-IA.',
        )
      }
    }
    // Al reemplazar una plantilla, primero libera las protecciones anteriores.
    if (anterior && idAnterior !== undefined) {
      if (
        !Office.context.requirements.isSetSupported('WordApiDesktop', '1.3')
      ) {
        throw new Error(
          'Abre un documento en blanco para cargar otra asignatura. El documento actual sigue abierto.',
        )
      }
      async function localizar(coleccion: () => typeof controles) {
        const grupos = coleccion()
        grupos.load('items/tag')
        await context.sync()
        const candidatos = grupos.items.filter(
          (grupo) => grupo.tag === 'AcadIaEstructura',
        )
        return candidatos.length === 1 ? candidatos[0] : undefined
      }

      const porId = await consultarWord('buscar grupo por ID', async () => {
        const grupo = controles.getByIdOrNullObject(idAnterior)
        grupo.load('tag')
        await context.sync()
        return !grupo.isNullObject && grupo.tag === 'AcadIaEstructura'
          ? grupo
          : undefined
      })
      const grupo =
        porId ??
        (await consultarWord('buscar grupo en el documento', () =>
          localizar(() =>
            context.document.getContentControls({ types: ['Group'] }),
          ),
        )) ??
        (await consultarWord('buscar grupo en el cuerpo', () =>
          localizar(() => body.getContentControls({ types: ['Group'] })),
        )) ??
        (await consultarWord(
          'buscar grupo entre los padres de los campos',
          async () => {
            controles.load('items/tag')
            await context.sync()
            const hijos = controles.items.filter(
              (nodo) =>
                nodo.tag === 'AcadIaFijo' ||
                /^ACADIA[A-F0-9]{32}X\d+Z(R\d+)?$/.test(nodo.tag),
            )
            for (const hijo of hijos.slice(0, 6)) {
              const padre = await consultarWord(
                'leer padre de un campo',
                async () => {
                  const candidato = hijo.parentContentControlOrNullObject
                  candidato.load('tag')
                  await context.sync()
                  return !candidato.isNullObject &&
                    candidato.tag === 'AcadIaEstructura'
                    ? candidato
                    : undefined
                },
              )
              if (padre) return padre
            }
            return undefined
          },
        ))
      if (!grupo) {
        throw new Error(
          'Word no expone el grupo protegido al complemento. Dentro de la plantilla, usa Developer → Group → Ungroup y vuelve a pulsar Descartar y cargar.',
        )
      }
      const liberarGrupo = async () => {
        grupo.cannotDelete = false
        await context.sync()
      }
      try {
        await liberarGrupo()
      } catch (error) {
        console.warn('Acad-IA: desbloqueo del grupo', error)
        // Algunas versiones permiten desagrupar directamente desde el objeto
        // tipado aunque rechacen la propiedad de la interfaz genérica.
      }
      try {
        grupo.groupContentControl.ungroup()
        await context.sync()
      } catch (error) {
        console.warn('Acad-IA: desagrupar plantilla', error)
        try {
          grupo.delete(true)
          await context.sync()
        } catch (alternativo) {
          console.warn(
            'Acad-IA: retirar grupo y conservar el contenido',
            alternativo,
          )
          throw new Error(
            'Word bloqueó el retiro de la protección de la plantilla anterior. El contenido permanece en el documento.',
          )
        }
      }
    }
    if (anterior) {
      try {
        const grupos = context.document.getContentControls({
          types: ['RichText', 'PlainText'],
        })
        grupos.load('items/tag,items/cannotEdit,items/cannotDelete')
        await context.sync()
        for (const control of grupos.items) {
          if (
            control.tag !== 'AcadIaFijo' &&
            !/^ACADIA[A-F0-9]{32}X\d+Z(R\d+)?$/.test(control.tag)
          )
            continue
          if (control.cannotEdit) control.cannotEdit = false
          if (control.cannotDelete) control.cannotDelete = false
        }
        await context.sync()
      } catch (error) {
        console.warn(
          'Acad-IA: desbloquear campos de la plantilla anterior',
          error,
        )
        throw new Error(
          'Word retiró el grupo, pero bloqueó el desbloqueo de algunos campos de la plantilla anterior.',
        )
      }
    }
    try {
      context.document.insertFileFromBase64(base64, 'Replace', {
        importStyles: true,
        importParagraphSpacing: true,
        importTheme: true,
      })
      await context.sync()
    } catch (error) {
      console.warn('Acad-IA: insertar nueva plantilla', error)
      throw new Error(
        'Word no pudo insertar la nueva plantilla en el documento abierto.',
      )
    }
  })
  const marcas = campos
    .filter((campo) => campo.editable)
    .map((campo) => campo.marca)
  const estructura = await leerFirma(marcas)
  const nombres = new Map(
    campos.map((campo) => [campo.marca, campo.titulo ?? campo.marca]),
  )
  const contenido = marcas.length
    ? await leerDocumento(marcas, undefined, nombres)
    : []
  const porMarca = new Map(marcas.map((marca, i) => [marca, contenido[i]]))
  return {
    estructura,
    lecturas: campos.map((campo) => porMarca.get(campo.marca) ?? ''),
  }
}

export async function leerDocumento(
  marcas: Array<string>,
  firmaEsperada?: string,
  nombres?: ReadonlyMap<string, string>,
) {
  if (
    firmaEsperada !== undefined &&
    (await leerFirma(marcas)) !== firmaEsperada
  ) {
    throw new Error(
      'La estructura protegida cambió. Conserva tus correcciones y carga una plantilla nueva.',
    )
  }
  return Word.run(async (context) => {
    const grupos = marcas.map((marca) =>
      context.document.contentControls.getByTag(marca),
    )
    for (const grupo of grupos) grupo.load('items')
    await context.sync()

    let controles = grupos.map((grupo) => grupo.items)
    if (controles.some((grupo) => grupo.length === 0)) {
      const tipos = {
        types: [
          'RichText',
          'PlainText',
          'RichTextInline',
          'RichTextParagraphs',
          'PlainTextInline',
          'PlainTextParagraphs',
        ],
      } as const
      const opciones = { types: [...tipos.types] }
      const documento = context.document.getContentControls(opciones)
      const cuerpo = context.document.body.getContentControls(opciones)
      documento.load('items/tag')
      cuerpo.load('items/tag')
      await context.sync()
      controles = controles.map((grupo, indice) => {
        if (grupo.length) return grupo
        const desdeDocumento = documento.items.filter(
          (control) => control.tag === marcas[indice],
        )
        return desdeDocumento.length
          ? desdeDocumento
          : cuerpo.items.filter((control) => control.tag === marcas[indice])
      })
    }
    const faltantes = marcas.filter(
      (_, indice) => controles[indice].length !== 1,
    )
    if (faltantes.length) {
      const campos = nombres
        ? faltantes.map((marca) => nombres.get(marca)).join(', ')
        : ''
      throw new Error(
        'Word no pudo vincular ' +
          (campos || 'algunos campos') +
          '. Conserva el texto y carga una plantilla nueva.',
      )
    }
    const lecturas = controles.map(([control]) => control.getHtml())
    await context.sync()
    return lecturas.map((lectura) => lectura.value)
  })
}
