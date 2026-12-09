import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { toast } from 'sonner'

import type { EntidadCampo } from '@/data/api/campos-academicos.api'
import type { Json, Tables } from '@/types/supabase'

import { htmlFromPossiblyPlainText } from '@/components/editor/sanitize'
import { Button } from '@/components/ui/button'
import { useSession } from '@/data/hooks/useAuth'
import { qk } from '@/data/query/keys'
import { freshChannel } from '@/data/realtime/freshChannel'
import { supabaseBrowser } from '@/data/supabase/client'

type Borrador = Tables<'borradores_documentos_word'>

function propuestas(cambios: Json) {
  if (!cambios || typeof cambios !== 'object' || Array.isArray(cambios))
    return []
  return Object.entries(cambios).flatMap(([clave, cambio]) => {
    if (
      !cambio ||
      typeof cambio !== 'object' ||
      Array.isArray(cambio) ||
      typeof cambio.titulo !== 'string' ||
      typeof cambio.valor !== 'string'
    )
      return []
    return [{ clave, titulo: cambio.titulo, valor: cambio.valor }]
  })
}

export function CambiosPendientesWord({
  entidad,
  id,
}: {
  entidad: EntidadCampo
  id: string
}) {
  const cache = useQueryClient()
  const usuario = useSession().data?.user.id
  const supabase = supabaseBrowser()
  const clave = ['borradores-documentos-word', usuario, entidad, id] as const
  const { data } = useQuery({
    queryKey: clave,
    enabled: Boolean(usuario),
    refetchOnWindowFocus: 'always',
    queryFn: async () => {
      const { data: filas, error } = await supabase
        .from('borradores_documentos_word')
        .select('*')
        .eq('entidad', entidad)
        .eq('entidad_id', id)
        .order('actualizado_en', { ascending: false })
      if (error) throw error
      return filas
    },
  })

  useEffect(() => {
    if (!usuario) return
    // Se invalida también al suscribir para cubrir el lapso desde la lectura inicial.
    const invalidar = () =>
      void cache.invalidateQueries({
        queryKey: ['borradores-documentos-word', usuario, entidad, id],
      })
    const canal = freshChannel(supabase, 'borradores-word-' + id)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'borradores_documentos_word' },
        invalidar,
      )
      .subscribe((estado) => {
        if (estado === 'SUBSCRIBED') invalidar()
      })
    return () => {
      void supabase.removeChannel(canal)
    }
  }, [cache, entidad, id, supabase, usuario])

  const accion = useMutation({
    mutationFn: async ({
      borrador,
      aplicar,
      campo,
    }: {
      borrador: Borrador
      aplicar: boolean
      campo?: string
    }) => {
      if (aplicar) {
        const { error } = await supabase.rpc(
          'aplicar_borrador_documento_word',
          {
            p_id: borrador.id,
            p_revision: borrador.revision,
            p_campo: campo,
          },
        )
        if (error) throw error
      } else {
        const { data: eliminado, error } = await supabase
          .from('borradores_documentos_word')
          .delete()
          .eq('id', borrador.id)
          .eq('revision', borrador.revision)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!eliminado)
          throw new Error('La propuesta cambió. Revísala antes de descartarla.')
      }
      return aplicar
    },
    onSuccess: (aplicar) => {
      toast.success(
        aplicar
          ? 'Cambios de Word aplicados en Acad-IA.'
          : 'Propuesta descartada.',
      )
      if (aplicar) {
        void cache.invalidateQueries({
          queryKey: entidad === 'plan' ? qk.plan(id) : qk.asignatura(id),
        })
      }
    },
    onError: (error) => {
      toast.error(error.message || 'No se pudo procesar la propuesta de Word.')
    },
    onSettled: () => cache.invalidateQueries({ queryKey: clave }),
  })

  if (!data?.length) return null
  return (
    <section
      className="border-border bg-card mb-4 space-y-3 rounded-lg border p-4"
      aria-label="Cambios pendientes de Word"
    >
      <h2 className="font-semibold">Cambios pendientes de Word</h2>
      {data.map((borrador) => {
        const cambios = propuestas(borrador.cambios)
        return (
          <details key={borrador.id} className="rounded-md border p-3">
            <summary className="cursor-pointer">
              {cambios.length}{' '}
              {cambios.length === 1 ? 'campo pendiente' : 'campos pendientes'}
            </summary>
            <dl className="my-3 space-y-2">
              {cambios.map(({ clave: campo, titulo, valor }) => (
                <div key={campo}>
                  <dt className="font-medium">{titulo}</dt>
                  <dd className="text-muted-foreground text-sm">
                    {/^(unidad|tema)\./.test(campo) ? (
                      valor
                    ) : (
                      <div
                        dangerouslySetInnerHTML={{
                          __html: htmlFromPossiblyPlainText(valor),
                        }}
                      />
                    )}
                  </dd>
                  {cambios.length > 1 && (
                    <Button
                      size="sm"
                      variant="link"
                      disabled={accion.isPending}
                      onClick={() =>
                        accion.mutate({ borrador, aplicar: true, campo })
                      }
                    >
                      Aplicar solo este campo
                    </Button>
                  )}
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={accion.isPending || !cambios.length}
                onClick={() => accion.mutate({ borrador, aplicar: true })}
              >
                Aplicar cambios
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={accion.isPending}
                onClick={() => accion.mutate({ borrador, aplicar: false })}
              >
                Descartar propuesta
              </Button>
            </div>
          </details>
        )
      })}
    </section>
  )
}
