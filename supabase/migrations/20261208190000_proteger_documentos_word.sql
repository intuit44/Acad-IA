-- El flujo de Word exige borrador y una versión de documento completa.
create function public.estado_documento_word(p_entidad text, p_id uuid)
returns table(version text, borrador boolean)
language sql stable security invoker set search_path = ''
as $$
  select p.xmin::text || ':' || md5(coalesce(p.datos, '{}'::jsonb)::text), coalesce(public.plan_estado_clave(p.id) = 'BORRADOR', false)
    from public.planes_estudio p where p_entidad = 'plan' and p.id = p_id
  union all
  select a.xmin::text || ':' || md5(coalesce(a.datos, '{}'::jsonb)::text)
      || ':' || coalesce(p.xmin::text, '-') || ':' || a.estado::text,
    coalesce(public.plan_estado_clave(a.plan_estudio_id) = 'BORRADOR'
      and a.estado = 'borrador', false)
    from public.asignaturas a
    left join public.planes_estudio p on p.id = a.plan_estudio_id
    where p_entidad = 'asignatura' and a.id = p_id;
$$;

-- La gestión de una asignatura puede estar delegada sin permiso de escritura
-- sobre el plan. Solo se toma un bloqueo compartido en su plan visible.
create function private.bloquear_plan_documento_word(p_asignatura_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and public.authz_can_access_asignatura(p_asignatura_id) then
    perform 1 from public.planes_estudio p
      join public.asignaturas a on a.plan_estudio_id = p.id
      where a.id = p_asignatura_id for share of p;
  end if;
end;
$$;

create function public.guardar_documento_word(
  p_entidad text, p_id uuid, p_version text, p_cambios jsonb
)
returns text
language plpgsql security invoker set search_path = ''
as $$
declare
  v_estado record;
  v_cambio record;
  v_valor jsonb;
  v_sin_etiquetas text;
begin
  if p_entidad = 'plan' then
    perform 1 from public.planes_estudio where id = p_id for update;
  elsif p_entidad = 'asignatura' then
    perform 1 from public.asignaturas where id = p_id for update;
    if found then perform private.bloquear_plan_documento_word(p_id); end if;
  else
    raise exception using errcode = '22023', message = 'Tipo de documento inválido.';
  end if;

  select * into v_estado from public.estado_documento_word(p_entidad, p_id);
  if not found or not v_estado.borrador then
    raise exception using errcode = '42501', message = 'Este documento ya no admite edición en Word.';
  end if;
  if v_estado.version is distinct from p_version then
    raise exception using errcode = 'PT409', message = 'El documento cambió en Acad-IA. Conserva tus correcciones antes de cargar la versión actual.';
  end if;
  if jsonb_typeof(p_cambios) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Los campos del documento son inválidos.';
  end if;

  for v_cambio in select key as clave, value as valor from jsonb_each(p_cambios)
  loop
    select c.valor, c.esquema, c.editable into v_estado
      from public.campos_academicos(p_entidad, p_id) c where c.clave = v_cambio.clave;
    if not found or not v_estado.editable
      or jsonb_typeof(v_estado.esquema -> 'enum') = 'array'
      or not coalesce(v_estado.esquema ->> 'type' = 'string'
        or (p_entidad = 'plan' and jsonb_typeof(v_estado.valor -> 'description') = 'string'), false) then
      raise exception using errcode = '42501', message = 'No tienes permiso para editar un campo del documento.';
    end if;
    if jsonb_typeof(v_cambio.valor) is distinct from 'string'
      or length(v_cambio.valor #>> '{}') > 500000 then
      raise exception using errcode = '22023', message = 'El contenido de un campo de Word es inválido.';
    end if;

    -- Solo acepta el HTML semántico del editor. Un atributo o etiqueta
    -- imprevisto invalida el lote completo, incluso en llamadas directas.
    v_sin_etiquetas := regexp_replace(v_cambio.valor #>> '{}',
      $html$</?(strong|b|em|i|u|s|del|code|pre|ul|ol|li|blockquote)>|</(p|h[1-3]|a)>|<(p|h[1-3])( style="text-align: (left|right|center|justify);")?>|<br>|<a( href="(https?://|mailto:|#)[^"<>[:space:]]*")?( target="_blank")?( rel="noopener noreferrer")?>$html$, '', 'g');
    if strpos(v_sin_etiquetas, '<') > 0 then
      raise exception using errcode = '22023', message = 'Word envió formato o un enlace que Acad-IA no admite.';
    end if;

    v_valor := case when jsonb_typeof(v_estado.valor) = 'object' and v_estado.valor ? 'description'
      then jsonb_set(v_estado.valor, '{description}', v_cambio.valor)
      else v_cambio.valor end;
    perform public.guardar_campo_academico(p_entidad, p_id, v_cambio.clave, v_estado.valor, v_valor);
  end loop;

  return (select version from public.estado_documento_word(p_entidad, p_id));
end;
$$;

revoke all on function private.bloquear_plan_documento_word(uuid) from public, anon;
revoke all on function public.estado_documento_word(text, uuid) from public, anon;
revoke all on function public.guardar_documento_word(text, uuid, text, jsonb) from public, anon;
grant execute on function private.bloquear_plan_documento_word(uuid) to authenticated;
grant execute on function public.estado_documento_word(text, uuid) to authenticated;
grant execute on function public.guardar_documento_word(text, uuid, text, jsonb) to authenticated;
