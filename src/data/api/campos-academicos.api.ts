import type { Json } from '@/types/supabase'

import {
  supabaseBrowser,
  supabaseBrowserParaEscritura,
} from '@/data/supabase/client'

export type EntidadCampo = 'plan' | 'asignatura'

export async function listarCamposAcademicos(
  entidad: EntidadCampo,
  id: string,
) {
  const { data, error } = await supabaseBrowser().rpc('campos_academicos', {
    p_entidad: entidad,
    p_id: id,
  })
  if (error) throw error
  return data
}

export async function guardarCampoAcademico(
  entidad: EntidadCampo,
  id: string,
  clave: string,
  revision: Json,
  valor: Json,
  motivo?: string | null,
  numeroCiclo?: number,
) {
  const { data, error } = await supabaseBrowserParaEscritura(motivo).rpc(
    'guardar_campo_academico',
    {
      p_entidad: entidad,
      p_id: id,
      p_clave: clave,
      p_revision: revision,
      p_valor: valor,
      p_numero_ciclo: numeroCiclo,
    },
  )
  if (error) throw error
  return data
}

export function valorNarrativo(revision: Json, html: string): Json {
  return typeof revision === 'object' &&
    revision !== null &&
    !Array.isArray(revision) &&
    'description' in revision
    ? { ...revision, description: html }
    : html
}

export async function guardarCamposAcademicos(
  entidad: EntidadCampo,
  id: string,
  cambios: Array<{ clave: string; revision: Json; valor: Json }>,
) {
  const { error } = await supabaseBrowser().rpc('guardar_campos_academicos', {
    p_entidad: entidad,
    p_id: id,
    p_cambios: cambios,
  })
  if (error) throw error
}
