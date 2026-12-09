-- Las políticas de fila y los disparadores de validación e historial siguen
-- aplicándose con la identidad de quien hace la petición.
create function public.campos_academicos(p_entidad text, p_id uuid)
returns table (clave text, esquema jsonb, valor jsonb, editable boolean)
language sql stable security invoker set search_path = ''
as $$
  with campos as (
    select prop.key, prop.value as esquema, p.datos -> prop.key as valor,
      case when public.propiedad_tiene_restriccion(prop.value)
        then public.usuario_puede_editar_campo_plan(auth.uid(), p.id, prop.key)
        else public.authz_plan_write_allowed(p.id)
      end as editable
    from public.planes_estudio p
    join public.estructuras_plan e on e.id = p.estructura_id
    cross join lateral jsonb_each(case when jsonb_typeof(e.definicion -> 'properties') = 'object'
      then e.definicion -> 'properties' else '{}'::jsonb end) prop
    where p_entidad = 'plan' and p.id = p_id
    union all
    select prop.key, prop.value, a.datos -> prop.key,
      case when a.area_comun_origen_id is not null then false
        when public.propiedad_tiene_restriccion(prop.value)
        then public.usuario_puede_editar_campo_asignatura(auth.uid(), a.id, prop.key)
        else public.authz_asignatura_content_write_allowed(a.id)
          or (public.authz_admin_override_reason() is not null and public.authz_asignatura_write_allowed(a.id))
      end
    from public.asignaturas a
    join public.estructuras_asignatura e on e.id = a.estructura_id
    cross join lateral jsonb_each(case when jsonb_typeof(e.definicion -> 'properties') = 'object'
      then e.definicion -> 'properties' else '{}'::jsonb end) prop
    where p_entidad = 'asignatura' and a.id = p_id
  )
  select c.key, c.esquema, c.valor, coalesce(c.editable, false)
  from campos c
  where not public.propiedad_tiene_restriccion(c.esquema)
    or c.editable
    or coalesce(regexp_replace(replace(
      case when c.valor ? 'description' then c.valor ->> 'description'
        else c.valor #>> '{}' end, '&nbsp;', ' '),
      '<[^>]*>|[[:space:]]', '', 'g'), '') <> ''
  order by coalesce(c.esquema ->> 'title', c.key), c.key;
$$;

create function public.guardar_campo_academico(
  p_entidad text, p_id uuid, p_clave text, p_revision jsonb, p_valor jsonb, p_numero_ciclo integer default null
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_campo record;
  v_guardado jsonb;
  v_valor jsonb := coalesce(p_valor, 'null'::jsonb);
begin
  -- Serializa cambios de campos en la fila y comprueba el permiso después
  -- de adquirir el bloqueo. Las políticas de UPDATE se aplican de nuevo.
  if p_entidad = 'plan' then
    perform 1 from public.planes_estudio where id = p_id for update;
  elsif p_entidad = 'asignatura' then
    perform 1 from public.asignaturas where id = p_id for update;
  end if;
  if not found then
    raise exception using errcode = '42501', message = 'No tienes permiso para editar esta sección.';
  end if;

  select * into v_campo from public.campos_academicos(p_entidad, p_id)
    where clave = p_clave;
  if not found or not v_campo.editable or (
    p_numero_ciclo is not null and (p_entidad <> 'asignatura' or p_clave <> 'ciclo'
      or p_numero_ciclo < 1 or not coalesce(public.authz_asignatura_write_allowed(p_id), false))
  ) then
    raise exception using errcode = '42501', message = 'No tienes permiso para editar esta sección.';
  end if;

  -- Un reintento tras perder la respuesta confirma el mismo valor.
  if coalesce(v_campo.valor, 'null'::jsonb) = v_valor and p_numero_ciclo is null then
    return v_valor;
  end if;
  if coalesce(v_campo.valor, 'null'::jsonb) is distinct from v_valor
    and coalesce(v_campo.valor, 'null'::jsonb) is distinct from coalesce(p_revision, 'null'::jsonb) then
    raise exception using errcode = 'PT409', message = 'La sección cambió en Acad-IA desde que la abriste.';
  end if;

  if p_entidad = 'plan' then
    update public.planes_estudio p
      set datos = jsonb_set(coalesce(p.datos, '{}'::jsonb), array[p_clave], v_valor),
          actualizado_en = now(), actualizado_por = auth.uid()
      where p.id = p_id returning p.datos -> p_clave into v_guardado;
  elsif p_numero_ciclo is not null then
    update public.asignaturas a
      set datos = jsonb_set(coalesce(a.datos, '{}'::jsonb), array[p_clave], v_valor),
          numero_ciclo = p_numero_ciclo,
          actualizado_en = now(), actualizado_por = auth.uid()
      where a.id = p_id returning a.datos -> p_clave into v_guardado;
  else
    update public.asignaturas a
      set datos = jsonb_set(coalesce(a.datos, '{}'::jsonb), array[p_clave], v_valor),
          actualizado_en = now(), actualizado_por = auth.uid()
      where a.id = p_id returning a.datos -> p_clave into v_guardado;
  end if;
  if not found then
    raise exception using errcode = '42501', message = 'No tienes permiso para editar esta sección.';
  end if;
  return v_guardado;
end;
$$;

revoke all on function public.campos_academicos(text, uuid) from public, anon;
revoke all on function public.guardar_campo_academico(text, uuid, text, jsonb, jsonb, integer) from public, anon;
grant execute on function public.campos_academicos(text, uuid) to authenticated;
grant execute on function public.guardar_campo_academico(text, uuid, text, jsonb, jsonb, integer) to authenticated;

-- Aplicar un conjunto de sugerencias del editor web sigue siendo indivisible.
create function public.guardar_campos_academicos(p_entidad text, p_id uuid, p_cambios jsonb)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_cambio jsonb;
begin
  for v_cambio in select value from jsonb_array_elements(p_cambios)
  loop
    perform public.guardar_campo_academico(p_entidad, p_id,
      v_cambio ->> 'clave', v_cambio -> 'revision', v_cambio -> 'valor');
  end loop;
end;
$$;
revoke all on function public.guardar_campos_academicos(text, uuid, jsonb) from public, anon;
grant execute on function public.guardar_campos_academicos(text, uuid, jsonb) to authenticated;