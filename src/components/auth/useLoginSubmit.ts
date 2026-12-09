import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { iniciarSesion } from './iniciarSesion'

import type { LoginCreds } from './iniciarSesion'

import { setLastAccount } from '@/data/auth/lastAccount'
import { qk } from '@/data/query/keys'
import { supabaseBrowser } from '@/data/supabase/client'

export type { LoginCreds } from './iniciarSesion'
export type LoginResult = { ok: true } | { ok: false; error: string }

export function useLoginSubmit(redirectTo: string) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  return async (creds: LoginCreds): Promise<LoginResult> => {
    const result = await iniciarSesion(creds)
    if (!result.ok) return result
    const { session, identifier } = result
    const { error } = await supabaseBrowser().auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    })
    if (error) return { ok: false, error: error.message }

    setLastAccount({ type: creds.type, identifier })
    queryClient.setQueryData(qk.session(), session)
    navigate({ to: redirectTo as any, replace: true })
    return { ok: true }
  }
}
