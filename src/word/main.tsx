import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { limpiarEtiquetaTematica } from '../../supabase/functions/_shared/etiquetaTematica'

import { convertirHtmlWord, firmaContenidoWord } from './formato'
import {
  documentoTienePlantilla,
  iniciarDialogo,
  insertarDocumento,
  leerDocumento,
} from './office'
import { prepararPlantilla } from './plantilla'

import type { EntidadCampo } from '@/data/api/campos-academicos.api'
import type { Json } from '@/types/supabase'
import type { FormEvent } from 'react'

import { iniciarSesion } from '@/components/auth/iniciarSesion'
import { htmlFromPossiblyPlainText } from '@/components/editor/sanitize'
import { listarCamposAcademicos } from '@/data/api/campos-academicos.api'
import { fetchDocumentoEditable } from '@/data/api/document.api'
import { plans_list, plan_asignaturas_list } from '@/data/api/plans.api'
import { subjects_get } from '@/data/api/subjects.api'
import { freshChannel } from '@/data/realtime/freshChannel'
import { supabaseBrowser } from '@/data/supabase/client'
import { getPlanDisplayName } from '@/lib/plan-display'

import './word.css'

type Opcion = { id: string; nombre: string }
type Destino = { entidad: EntidadCampo; id: string }
type Campo = { clave: string; titulo: string; valor: Json; editable: boolean }

function errorVisible(error: unknown) {
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : 'No se pudo completar la operación en Acad-IA.'
}

function objeto(value: Json): value is Record<string, Json | undefined> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function texto(value: Json) {
  if (objeto(value))
    return typeof value.description === 'string' ? value.description : ''
  return typeof value === 'string' ? value : ''
}

async function cargarCampos({ entidad, id }: Destino): Promise<Array<Campo>> {
  return (await listarCamposAcademicos(entidad, id)).flatMap((campo) => {
    const { esquema, valor } = campo
    if (!objeto(esquema) || Array.isArray(esquema.enum)) return []
    const tipoNarrativo =
      esquema.type === 'string' ||
      (entidad === 'plan' &&
        objeto(valor) &&
        typeof valor.description === 'string')
    if (
      !tipoNarrativo ||
      (valor !== null &&
        typeof valor !== 'string' &&
        !(objeto(valor) && typeof valor.description === 'string'))
    )
      return []
    return [
      {
        clave: campo.clave,
        titulo:
          typeof esquema.title === 'string'
            ? esquema.title
            : campo.clave.replaceAll('_', ' '),
        valor,
        editable: campo.editable,
      },
    ]
  })
}

function Acceso({ nonce }: { nonce: string }) {
  const [externo, setExterno] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState('')

  async function conectar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const identifier = String(form.get('usuario') ?? '')
    const password = String(form.get('password') ?? '')
    setOcupado(true)
    setMensaje('')
    try {
      const result = await iniciarSesion(
        externo
          ? { type: 'external', email: identifier, password }
          : { type: 'internal', clave: identifier, password },
      )
      if (!result.ok) {
        setMensaje(result.error)
        return
      }
      Office.context.ui.messageParent(
        JSON.stringify({
          nonce,
          access_token: result.session.access_token,
          refresh_token: result.session.refresh_token,
        }),
        { targetOrigin: location.origin },
      )
    } catch (error) {
      setMensaje(errorVisible(error))
    } finally {
      setOcupado(false)
    }
  }

  return (
    <main>
      <h1>Inicia sesión en Acad-IA</h1>
      <form onSubmit={conectar}>
        <label>
          Tipo de cuenta
          <select
            disabled={ocupado}
            value={externo ? 'externa' : 'institucional'}
            onChange={(event) => setExterno(event.target.value === 'externa')}
          >
            <option value="institucional">Institucional La Salle</option>
            <option value="externa">Externa</option>
          </select>
        </label>
        <label>
          {externo ? 'Correo electrónico' : 'Clave La Salle'}
          <input
            required
            name="usuario"
            type={externo ? 'email' : 'text'}
            autoComplete="username"
          />
        </label>
        <label>
          Contraseña
          <input
            required
            name="password"
            type="password"
            autoComplete="current-password"
          />
        </label>
        <button disabled={ocupado}>
          {ocupado ? 'Conectando…' : 'Iniciar sesión'}
        </button>
      </form>
      {mensaje && <p role="alert">{mensaje}</p>}
    </main>
  )
}

const TAMANO_PAGINA = 50

type CampoDocumento = Campo & { marca: string; htmlWord: string }
type Documento = {
  destino: Destino
  version: string
  estructura: string
  borradorId: string
  campos: Array<CampoDocumento>
}

function valorDesdeWord(clave: string, htmlWord: string) {
  const { html } = convertirHtmlWord(htmlWord)
  if (!/^(unidad|tema)\./.test(clave)) return html
  const contenido = new DOMParser().parseFromString(html, 'text/html').body
  return limpiarEtiquetaTematica(contenido.textContent)
}

function Panel() {
  const [conectado, setConectado] = useState(false)
  const [planes, setPlanes] = useState<Array<Opcion>>([])
  const [hayMas, setHayMas] = useState(false)
  const [asignaturas, setAsignaturas] = useState<Array<Opcion>>([])
  const [plan, setPlan] = useState('')
  const [asignatura, setAsignatura] = useState('')
  const [documento, setDocumento] = useState<Documento>()
  const [pendiente, setPendiente] = useState<Destino>()
  const [versionWeb, setVersionWeb] = useState<string>()
  const [mensaje, setMensaje] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [avisoBorrador, setAvisoBorrador] = useState('')
  const ocupadoRef = useRef(false)
  const publicacion = useRef<Promise<void> | null>(null)
  const ultimoBorrador = useRef('')

  const destinoSeleccionado: Destino = asignatura
    ? { entidad: 'asignatura', id: asignatura }
    : { entidad: 'plan', id: plan }

  useEffect(() => {
    const {
      data: { subscription },
    } = supabaseBrowser().auth.onAuthStateChange((_event, session) => {
      setConectado(Boolean(session))
      if (!session) {
        setPlanes([])
        setPlan('')
        setAsignatura('')
        setAsignaturas([])
        setDocumento(undefined)
        setPendiente(undefined)
      }
    })
    return () => subscription.unsubscribe()
  }, [])

  async function cargarPlanes(offset: number) {
    const resultado = await plans_list({ limit: TAMANO_PAGINA, offset })
    const items = resultado.data.map((item) => ({
      id: item.id,
      nombre: getPlanDisplayName(item),
    }))
    setPlanes((actuales) => (offset ? [...actuales, ...items] : items))
    setHayMas(items.length === TAMANO_PAGINA)
  }

  useEffect(() => {
    if (conectado)
      void cargarPlanes(0).catch((error) => setMensaje(errorVisible(error)))
  }, [conectado])

  async function ejecutar(operacion: () => Promise<unknown>) {
    if (ocupadoRef.current) return
    ocupadoRef.current = true
    setOcupado(true)
    setMensaje('')
    try {
      await publicacion.current
      await operacion()
    } catch (error) {
      setMensaje(errorVisible(error))
    } finally {
      ocupadoRef.current = false
      setOcupado(false)
    }
  }

  async function cambiarPlan(id: string) {
    const [activas, archivadas] = id
      ? await Promise.all([
          plan_asignaturas_list(id),
          plan_asignaturas_list(id, 'archivadas'),
        ])
      : [[], []]
    setPlan(id)
    setAsignatura('')
    setAsignaturas(
      [...activas, ...archivadas].map(({ id: clave, nombre }) => ({
        id: clave,
        nombre,
      })),
    )
  }

  async function cambiosWord(validarEstructura = false) {
    if (!documento) return []
    const editables = documento.campos.filter((campo) => campo.editable)
    if (!editables.length) return []
    const lecturas = await leerDocumento(
      editables.map((campo) => campo.marca),
      validarEstructura ? documento.estructura : undefined,
    )
    return editables.flatMap((campo, index) =>
      firmaContenidoWord(lecturas[index]) === campo.htmlWord
        ? []
        : [{ campo, htmlWord: lecturas[index] }],
    )
  }

  const publicarCambios = useEffectEvent(async (activo: () => boolean) => {
    if (!documento || ocupadoRef.current || publicacion.current) return
    const publicar = async () => {
      const cambios = await cambiosWord()
      if (!activo() || ocupadoRef.current) return
      const propuestas = Object.fromEntries(
        cambios.map(({ campo, htmlWord }) => [
          campo.clave,
          {
            titulo: campo.titulo,
            valor: valorDesdeWord(campo.clave, htmlWord),
          },
        ]),
      )
      const firma = JSON.stringify([
        documento.borradorId,
        documento.version,
        propuestas,
      ])
      if (ultimoBorrador.current === firma) return
      const supabase = supabaseBrowser()
      const { error } = cambios.length
        ? await supabase.from('borradores_documentos_word').upsert({
            id: documento.borradorId,
            entidad: documento.destino.entidad,
            entidad_id: documento.destino.id,
            version_documento: documento.version,
            revision: crypto.randomUUID(),
            cambios: propuestas,
            actualizado_en: new Date().toISOString(),
          })
        : await supabase
            .from('borradores_documentos_word')
            .delete()
            .eq('id', documento.borradorId)
      if (error) {
        let aviso =
          'No se pudo enviar el borrador (' +
          (error.code || 'conexión') +
          '). Tus cambios siguen en Word.'
        if (error.code === '42501') {
          const { data: estado } = await supabase
            .rpc('estado_documento_word', {
              p_entidad: documento.destino.entidad,
              p_id: documento.destino.id,
            })
            .maybeSingle()
          if (activo() && estado && estado.version !== documento.version) {
            setVersionWeb(estado.version)
            aviso =
              'El borrador quedó pendiente en Word porque hay una versión más reciente en Acad-IA.'
          } else if (estado && !estado.borrador) {
            aviso =
              'Acad-IA dejó de admitir cambios en este documento. Tus correcciones siguen en Word.'
          }
        }
        if (activo()) setAvisoBorrador(aviso)
      } else {
        ultimoBorrador.current = firma
        if (activo()) setAvisoBorrador('')
      }
    }

    publicacion.current = publicar().catch((error) =>
      console.warn('Acad-IA: borrador de Word', error),
    )
    try {
      await publicacion.current
    } finally {
      publicacion.current = null
    }
  })

  useEffect(() => {
    if (!documento?.campos.some((campo) => campo.editable)) return
    let activo = true
    const intervalo = window.setInterval(
      () => void publicarCambios(() => activo),
      2500,
    )
    return () => {
      activo = false
      window.clearInterval(intervalo)
    }
  }, [documento])

  async function eliminarBorrador(id: string) {
    const { error } = await supabaseBrowser()
      .from('borradores_documentos_word')
      .delete()
      .eq('id', id)
    if (error) console.warn('Acad-IA: eliminar borrador de Word', error)
  }

  useEffect(() => {
    if (!documento) return
    const supabase = supabaseBrowser()
    const { destino: abierto, version } = documento
    let vigente = true
    let consultando = false
    async function comprobar() {
      if (consultando) return
      consultando = true
      try {
        const { data, error } = await supabase
          .rpc('estado_documento_word', {
            p_entidad: abierto.entidad,
            p_id: abierto.id,
          })
          .maybeSingle()
        if (vigente && !error && data)
          setVersionWeb(data.version === version ? undefined : data.version)
      } catch (error) {
        console.warn('Acad-IA: consultar versión del documento', error)
      } finally {
        consultando = false
      }
    }

    const canal = freshChannel(supabase, 'word-version-' + abierto.id)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: abierto.entidad === 'plan' ? 'planes_estudio' : 'asignaturas',
          filter: 'id=eq.' + abierto.id,
        },
        () => void comprobar(),
      )
      .subscribe((estado) => {
        if (estado === 'SUBSCRIBED') void comprobar()
      })
    const intervalo = window.setInterval(() => void comprobar(), 8000)
    return () => {
      vigente = false
      window.clearInterval(intervalo)
      void supabase.removeChannel(canal)
    }
  }, [documento])

  async function cargarDocumento(
    descartar = false,
    destinoNuevo = destinoSeleccionado,
  ) {
    if (!destinoNuevo.id) return
    const reemplazar = Boolean(documento) || (await documentoTienePlantilla())
    if (!descartar && reemplazar) {
      setPendiente(destinoNuevo)
      return
    }
    const destino = destinoNuevo

    const { data: estado, error } = await supabaseBrowser()
      .rpc('estado_documento_word', {
        p_entidad: destino.entidad,
        p_id: destino.id,
      })
      .single()
    if (error) throw error
    const permitirEdicion = estado.borrador && Office.context.platform === 'PC'
    const camposBase = await cargarCampos(destino)
    if (destino.entidad === 'asignatura') {
      const [asignaturaActual, permiso] = await Promise.all([
        subjects_get(destino.id),
        supabaseBrowser().rpc('authz_asignatura_content_write_allowed', {
          p_asignatura_id: destino.id,
        }),
      ])
      if (permiso.error) throw permiso.error
      for (const [i, unidad] of (
        asignaturaActual.contenido_tematico ?? []
      ).entries()) {
        camposBase.push({
          clave: 'unidad.' + i,
          titulo: 'Título de la unidad ' + unidad.unidad,
          valor: unidad.titulo,
          editable: permiso.data,
        })
        for (const [j, tema] of unidad.temas.entries()) {
          camposBase.push({
            clave: 'tema.' + i + '.' + j,
            titulo: 'Tema ' + unidad.unidad + '.' + (j + 1),
            valor: typeof tema === 'string' ? tema : tema.nombre,
            editable: permiso.data,
          })
        }
      }
    }
    const campos = camposBase.map((campo) => ({
      ...campo,
      editable: permitirEdicion && campo.editable,
    }))
    const prefijo =
      'ACADIA' + crypto.randomUUID().replaceAll('-', '').toUpperCase() + 'X'
    const marcas = campos.map((campo, index) => ({
      ...campo,
      marca: prefijo + index + 'Z',
      html: htmlFromPossiblyPlainText(texto(campo.valor)),
      textoPlano: /^(unidad|tema)\./.test(campo.clave)
        ? limpiarEtiquetaTematica(texto(campo.valor))
        : undefined,
    }))
    const archivo = await fetchDocumentoEditable(
      destino.entidad,
      destino.id,
      Object.fromEntries(marcas.map((campo) => [campo.clave, campo.marca])),
    )
    const comprobacion = await supabaseBrowser()
      .rpc('estado_documento_word', {
        p_entidad: destino.entidad,
        p_id: destino.id,
      })
      .single()
    if (comprobacion.error) throw comprobacion.error
    if (comprobacion.data.version !== estado.version) {
      throw new Error(
        'Los datos cambiaron mientras se generaba la plantilla. Vuelve a cargarla.',
      )
    }
    const plantilla = prepararPlantilla(
      new Uint8Array(await archivo.arrayBuffer()),
      marcas,
    )
    const porClave = new Map(campos.map((campo) => [campo.clave, campo]))
    const valores = plantilla.campos.map((marca) => ({
      ...porClave.get(marca.clave)!,
      ...marca,
    }))
    const { lecturas, estructura } = await insertarDocumento(
      plantilla.base64,
      valores,
      reemplazar,
    )
    setVersionWeb(undefined)
    setDocumento({
      destino,
      version: estado.version,
      borradorId: crypto.randomUUID(),
      estructura,
      campos: valores.map((campo, i) => ({
        ...campo,
        htmlWord: firmaContenidoWord(lecturas[i]),
      })),
    })
    setAvisoBorrador('')
    if (documento) await eliminarBorrador(documento.borradorId)
    setPendiente(undefined)
    setMensaje(
      campos.some((campo) => campo.editable)
        ? 'Plantilla cargada. Edita los campos habilitados directamente en Word.'
        : 'Plantilla cargada en modo de solo lectura.',
    )
  }

  async function guardar() {
    if (!documento) return false
    const cambios = await cambiosWord(true)
    if (!cambios.length) {
      setMensaje('No hay cambios pendientes en Acad-IA.')
      return true
    }
    const valores = cambios.map(({ campo, htmlWord }) => {
      const valor = valorDesdeWord(campo.clave, htmlWord)
      if (/^(unidad|tema)\./.test(campo.clave) && !valor) {
        throw new Error(
          'Escribe un título para ' + campo.titulo + ' antes de guardar.',
        )
      }
      return [campo.clave, valor]
    })
    const { data: version, error } = await supabaseBrowser().rpc(
      'guardar_documento_word_v2',
      {
        p_entidad: documento.destino.entidad,
        p_id: documento.destino.id,
        p_version: documento.version,
        p_cambios: Object.fromEntries(valores),
      },
    )
    if (error) throw error
    await eliminarBorrador(documento.borradorId)
    const confirmados = new Map(
      cambios.map(({ campo, htmlWord }) => [
        campo.clave,
        { htmlWord: firmaContenidoWord(htmlWord) },
      ]),
    )
    setVersionWeb(undefined)
    setDocumento({
      ...documento,
      version,
      campos: documento.campos.map((campo) =>
        campo.editable ? { ...campo, ...confirmados.get(campo.clave) } : campo,
      ),
    })
    setMensaje(`Cambios guardados en Acad-IA (${cambios.length} campos).`)
    return true
  }

  async function guardarYContinuar() {
    if ((await guardar()) && pendiente) await cargarDocumento(true, pendiente)
  }

  return (
    <main>
      <header>
        <h1>Acad-IA</h1>
        {conectado && (
          <button
            className="secundario"
            disabled={ocupado}
            onClick={() =>
              void ejecutar(async () => {
                const { error } = await supabaseBrowser().auth.signOut({
                  scope: 'local',
                })
                if (error) throw error
              })
            }
          >
            Cerrar sesión
          </button>
        )}
      </header>
      {!conectado ? (
        <button
          disabled={ocupado}
          onClick={() =>
            void ejecutar(async () => {
              const tokens = await iniciarDialogo()
              const { error } = await supabaseBrowser().auth.setSession(tokens)
              if (error) throw error
            })
          }
        >
          {ocupado ? 'Conectando…' : 'Conectar a Acad-IA'}
        </button>
      ) : (
        <>
          <fieldset disabled={ocupado || Boolean(pendiente)}>
            <label>
              Plan
              <select
                value={plan}
                onChange={(event) => {
                  const id = event.target.value
                  void ejecutar(() => cambiarPlan(id))
                }}
              >
                <option value="">Selecciona un plan</option>
                {planes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.nombre}
                  </option>
                ))}
              </select>
            </label>
            {hayMas && (
              <button
                className="secundario"
                onClick={() => void ejecutar(() => cargarPlanes(planes.length))}
              >
                Cargar más planes
              </button>
            )}
            {plan && (
              <>
                <label>
                  Documento
                  <select
                    value={asignatura}
                    onChange={(event) => setAsignatura(event.target.value)}
                  >
                    <option value="">Plan de estudios</option>
                    {asignaturas.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.nombre}
                      </option>
                    ))}
                  </select>
                </label>
                <button onClick={() => void ejecutar(() => cargarDocumento())}>
                  {documento
                    ? 'Reemplazar plantilla en Word'
                    : 'Cargar plantilla en Word'}
                </button>
              </>
            )}
          </fieldset>
          {(documento || pendiente) && (
            <section className="acciones">
              <h2>
                {documento?.destino.entidad === 'plan'
                  ? 'Plan de estudios'
                  : documento
                    ? 'Programa de asignatura'
                    : 'Reemplazar plantilla'}
              </h2>
              {documento &&
                versionWeb &&
                versionWeb !== documento.version &&
                !pendiente && (
                  <div className="acciones" role="status">
                    <p>Hay una versión más reciente en Acad-IA web.</p>
                    <button
                      disabled={ocupado}
                      onClick={() =>
                        void ejecutar(() =>
                          cargarDocumento(false, documento.destino),
                        )
                      }
                    >
                      Actualizar desde Acad-IA
                    </button>
                  </div>
                )}
              {documento && !pendiente && (
                <button
                  disabled={
                    ocupado || !documento.campos.some((campo) => campo.editable)
                  }
                  onClick={() => void ejecutar(() => guardarYContinuar())}
                >
                  Guardar cambios en Acad-IA
                </button>
              )}
              {pendiente && (
                <>
                  <p>
                    Reemplazar la plantilla descarta las correcciones locales
                    sin guardar.
                  </p>
                  {documento && !versionWeb && (
                    <button
                      disabled={ocupado}
                      onClick={() => void ejecutar(() => guardarYContinuar())}
                    >
                      Guardar y cargar
                    </button>
                  )}
                  <button
                    disabled={ocupado}
                    className="secundario"
                    onClick={() =>
                      void ejecutar(() => cargarDocumento(true, pendiente))
                    }
                  >
                    Descartar y cargar
                  </button>
                  <button
                    disabled={ocupado}
                    className="secundario"
                    onClick={() => setPendiente(undefined)}
                  >
                    Seguir editando
                  </button>
                </>
              )}
            </section>
          )}
        </>
      )}
      {mensaje && <p role="status">{mensaje}</p>}
      {documento && avisoBorrador && <p role="status">{avisoBorrador}</p>}
    </main>
  )
}

const root = createRoot(document.getElementById('root')!)
const nonce = new URLSearchParams(location.search).get('acceso')
if (typeof Office === 'undefined') {
  root.render(<main>Abre el complemento desde Microsoft Word.</main>)
} else {
  void Office.onReady().then(({ host }) => {
    if (nonce) root.render(<Acceso nonce={nonce} />)
    else if (
      host === 'Word' &&
      Office.context.requirements.isSetSupported('WordApi', '1.5')
    ) {
      root.render(<Panel />)
    } else
      root.render(
        <main>
          Abre el complemento en una versión compatible de Microsoft Word.
        </main>,
      )
  })
}
