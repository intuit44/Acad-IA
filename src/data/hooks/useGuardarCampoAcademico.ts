import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import type { EntidadCampo } from '@/data/api/campos-academicos.api'
import type { Json } from '@/types/supabase'

import { guardarCampoAcademico } from '@/data/api/campos-academicos.api'
import { qk } from '@/data/query/keys'

export function useGuardarCampoAcademico(entidad: EntidadCampo, id: string) {
  const queryClient = useQueryClient()

  return async (
    clave: string,
    revision: Json,
    valor: Json,
    motivo?: string | null,
    numeroCiclo?: number,
  ) => {
    try {
      await guardarCampoAcademico(
        entidad,
        id,
        clave,
        revision,
        valor,
        motivo,
        numeroCiclo,
      )
    } catch (error) {
      const conflicto =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'PT409'
      toast.error(
        conflicto
          ? 'Este campo cambió en Acad-IA. Copia tus cambios antes de recargar para consultar la versión actual.'
          : 'No se pudo guardar el campo en Acad-IA.',
      )
      return false
    }

    const claves =
      entidad === 'plan'
        ? [qk.plan(id), qk.planHistorial(id), qk.planHistorialDias(id)]
        : [qk.asignatura(id), qk.asignaturaHistorial(id)]
    await Promise.all(
      claves.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    )
    return true
  }
}
