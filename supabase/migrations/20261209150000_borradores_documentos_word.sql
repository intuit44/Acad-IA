create table public.borradores_documentos_word (
  id uuid primary key,
  usuario_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entidad text not null check (entidad in ('plan', 'asignatura')),
  entidad_id uuid not null,
  version_documento text not null,
  revision uuid not null,
  cambios jsonb not null check (jsonb_typeof(cambios) = 'object' and octet_length(cambios::text) <= 1000000),
  actualizado_en timestamptz not null default now()
);

create index borradores_documentos_word_usuario_entidad
  on public.borradores_documentos_word(usuario_id, entidad, entidad_id, actualizado_en desc);

alter table public.borradores_documentos_word enable row level security;
grant select, insert, update, delete on public.borradores_documentos_word to authenticated;

create policy word_borradores_consultar on public.borradores_documentos_word
  for select to authenticated using (
    usuario_id = (select auth.uid()) and exists (
      select 1 from public.estado_documento_word(entidad, entidad_id)
    )
  );
create policy word_borradores_crear on public.borradores_documentos_word
  for insert to authenticated with check (
    usuario_id = (select auth.uid()) and exists (
      select 1 from public.estado_documento_word(entidad, entidad_id) s
      where s.borrador and s.version = version_documento
    )
  );
create policy word_borradores_actualizar on public.borradores_documentos_word
  for update to authenticated using (usuario_id = (select auth.uid()))
  with check (
    usuario_id = (select auth.uid()) and exists (
      select 1 from public.estado_documento_word(entidad, entidad_id) s
      where s.borrador and s.version = version_documento
    )
  );
create policy word_borradores_descartar on public.borradores_documentos_word
  for delete to authenticated using (usuario_id = (select auth.uid()));

alter publication supabase_realtime add table public.borradores_documentos_word;

create function public.aplicar_borrador_documento_word(p_id uuid, p_revision uuid, p_campo text default null)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_borrador public.borradores_documentos_word%rowtype;
  v_version text;
begin
  select * into v_borrador from public.borradores_documentos_word
    where id = p_id and usuario_id = auth.uid() for update;
  if not found or v_borrador.revision is distinct from p_revision then
    raise exception using errcode = 'PT409', message = 'El borrador cambió. Revisa la versión actual antes de aplicarlo.';
  end if;
  if p_campo is not null and not (v_borrador.cambios ? p_campo) then
    raise exception using errcode = '22023', message = 'El campo no está en la propuesta.';
  end if;

  v_version := public.guardar_documento_word_v2(
    v_borrador.entidad, v_borrador.entidad_id, v_borrador.version_documento,
    (select coalesce(jsonb_object_agg(key, value -> 'valor'), '{}'::jsonb)
      from jsonb_each(v_borrador.cambios) where p_campo is null or key = p_campo)
  );
  if p_campo is not null and (v_borrador.cambios - p_campo) <> '{}'::jsonb then
    update public.borradores_documentos_word
      set cambios = v_borrador.cambios - p_campo, revision = gen_random_uuid(),
        version_documento = v_version, actualizado_en = now()
      where id = p_id;
  else
    delete from public.borradores_documentos_word where id = p_id;
  end if;
end;
$$;

revoke all on function public.aplicar_borrador_documento_word(uuid, uuid, text) from public, anon;
grant execute on function public.aplicar_borrador_documento_word(uuid, uuid, text) to authenticated;
