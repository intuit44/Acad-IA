import type { Session } from '@supabase/supabase-js'

import { runSessionGate } from '@/data/api/observability.api'
import {
  getEdgeFunctionErrorCode,
  invokeEdge,
} from '@/data/supabase/invokeEdge'

export const connectivityLoginError =
  'La plataforma está teniendo problemas de conectividad. Intenta de nuevo más tarde o avisa a un administrador.'

interface InternalCreds {
  type: 'internal'
  clave: string
  password: string
}

interface ExternalCreds {
  type: 'external'
  email: string
  password: string
}

export type LoginCreds = InternalCreds | ExternalCreds

function mapInternalError(err: unknown): string {
  const code = getEdgeFunctionErrorCode(err)
  if (code === 'INVALID_INTERNAL_CREDENTIALS') {
    return 'Clave La Salle o contraseña institucional incorrectos.'
  }
  if (code === 'NTLM_SERVICE_UNAVAILABLE') {
    return 'El servidor institucional no está disponible. Intenta más tarde.'
  }
  if (code === 'INTERNAL_USER_NOT_FOUND') {
    return 'No existe una cuenta vinculada a esta Clave La Salle.'
  }
  return (err as Error).message || 'Error al iniciar sesión.'
}

function mapExternalError(err: unknown): string {
  const code = getEdgeFunctionErrorCode(err)
  if (code === 'NOT_EXTERNAL_USER') {
    return 'Esta cuenta usa acceso institucional. Inicia sesión como usuario interno.'
  }
  if (code === 'USER_DISABLED') {
    return 'La cuenta está dada de baja.'
  }
  if (code === 'AUTH_PROVIDER_ERROR') {
    return (
      (err as Error).message ||
      'No se pudo emitir la sesión. Intenta de nuevo más tarde.'
    )
  }
  return 'Correo o contraseña incorrectos.'
}

export async function iniciarSesion(creds: LoginCreds) {
  try {
    const identifier =
      creds.type === 'internal' ? creds.clave.trim() : creds.email.trim()

    const result = await invokeEdge<{ session: Session }>(
      creds.type === 'internal' ? 'internal-auth-login' : 'external-auth/login',
      creds.type === 'internal'
        ? { clave: identifier, password: creds.password }
        : { email: identifier, password: creds.password },
    )

    try {
      const gate = await runSessionGate(result.session)
      if (!gate.allowed) {
        return {
          ok: false as const,
          error: gate.message || connectivityLoginError,
        }
      }
    } catch {
      return { ok: false as const, error: connectivityLoginError }
    }

    return { ok: true as const, session: result.session, identifier }
  } catch (err) {
    return {
      ok: false as const,
      error:
        creds.type === 'internal'
          ? mapInternalError(err)
          : mapExternalError(err),
    }
  }
}
