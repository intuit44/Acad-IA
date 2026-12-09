-- Los nombres de unidades y temas son texto dentro de un JSON estructurado,
-- con IDs y metadatos que se conservan aunque cambie su etiqueta.
create function public.guardar_documento_word_v2(
  p_entidad text, p_id uuid, p_version text, p_cambios jsonb
)
returns text
language plpgsql security invoker set search_path = ''
as $$
declare
  v_version text;
  v_contenido jsonb;
  v_original jsonb;
  v_cambio record;
  v_ruta text[];
  v_anterior jsonb;
begin
  if jsonb_typeof(p_cambios) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Los campos del documento son inválidos.';
  end if;

  -- Reutiliza la autorización, los bloqueos y la validación de versión de Word.
  v_version := public.guardar_documento_word(p_entidad, p_id, p_version, (
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    from jsonb_each(p_cambios) where key !~ '^(unidad|tema)\.'
  ));

  if not exists (select 1 from jsonb_object_keys(p_cambios) k where k ~ '^(unidad|tema)\.') then
    return v_version;
  end if;
  if p_entidad <> 'asignatura' or not coalesce(public.authz_asignatura_content_write_allowed(p_id), false) then
    raise exception using errcode = '42501', message = 'No tienes permiso para editar el contenido temático.';
  end if;

  select contenido_tematico into v_contenido from public.asignaturas where id = p_id;
  v_original := v_contenido;
  for v_cambio in select key, value from jsonb_each(p_cambios) where key ~ '^(unidad|tema)\.'
  loop
    if jsonb_typeof(v_cambio.value) is distinct from 'string'
      or length(v_cambio.value #>> '{}') > 10000
      or btrim(v_cambio.value #>> '{}') = '' then
      raise exception using errcode = '22023', message = 'El título de una unidad o tema es inválido.';
    end if;
    if v_cambio.key ~ '^unidad\.[0-9]{1,5}$' then
      v_ruta := array[split_part(v_cambio.key, '.', 2), 'titulo'];
    elsif v_cambio.key ~ '^tema\.[0-9]{1,5}\.[0-9]{1,5}$' then
      v_ruta := array[split_part(v_cambio.key, '.', 2), 'temas', split_part(v_cambio.key, '.', 3)];
      v_anterior := v_contenido #> v_ruta;
      if jsonb_typeof(v_anterior) = 'object' then v_ruta := v_ruta || 'nombre'::text; end if;
    else
      raise exception using errcode = '22023', message = 'La unidad o tema enviado no es válido.';
    end if;
    if jsonb_typeof(v_contenido #> v_ruta) is distinct from 'string' then
      raise exception using errcode = 'PT409', message = 'La unidad o tema ya no existe. Recarga la versión actual.';
    end if;
    v_contenido := jsonb_set(v_contenido, v_ruta, v_cambio.value, false);
  end loop;

  if v_contenido is distinct from v_original then
    update public.asignaturas set contenido_tematico = v_contenido,
      actualizado_en = now(), actualizado_por = auth.uid()
      where id = p_id;
    if not found then
      raise exception using errcode = '42501', message = 'No tienes permiso para editar el contenido temático.';
    end if;
  end if;
  return (select version from public.estado_documento_word(p_entidad, p_id));
end;
$$;

revoke all on function public.guardar_documento_word_v2(text, uuid, text, jsonb) from public, anon;
grant execute on function public.guardar_documento_word_v2(text, uuid, text, jsonb) to authenticated;
