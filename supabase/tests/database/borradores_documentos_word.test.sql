begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
\ir _fixtures_usuarios.inc
select plan(5);

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select lives_ok($$insert into public.borradores_documentos_word
  (id, entidad, entidad_id, version_documento, revision, cambios)
  select 'ca000000-0000-4000-8000-000000000001', 'asignatura',
    'ac000000-0000-4000-8000-000000000101', version,
    'ca000000-0000-4000-8000-000000000002',
    '{"fines_de_aprendizaje":{"titulo":"Fines","valor":"<p>Propuesta de prueba</p>"},
      "actividades_de_aprendizaje":{"titulo":"Actividades","valor":"<p>Otra propuesta</p>"}}'
  from public.estado_documento_word('asignatura', 'ac000000-0000-4000-8000-000000000101')$$,
  'se puede publicar una propuesta privada');

select ok((select datos ->> 'fines_de_aprendizaje' from public.asignaturas
  where id = 'ac000000-0000-4000-8000-000000000101') is distinct from '<p>Propuesta de prueba</p>',
  'publicar no modifica la asignatura');

select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is((select count(*) from public.borradores_documentos_word
  where id = 'ca000000-0000-4000-8000-000000000001'), 0::bigint,
  'otra cuenta no puede leer la propuesta');

select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$select public.aplicar_borrador_documento_word(
  'ca000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000002',
  'fines_de_aprendizaje')$$, 'se puede aceptar un campo desde la web');

select ok(
  (select datos ->> 'fines_de_aprendizaje' from public.asignaturas
    where id = 'ac000000-0000-4000-8000-000000000101') = '<p>Propuesta de prueba</p>'
  and exists (select 1 from public.borradores_documentos_word
    where id = 'ca000000-0000-4000-8000-000000000001'
    and cambios ? 'actividades_de_aprendizaje' and not (cambios ? 'fines_de_aprendizaje')),
  'se guarda el campo aceptado y el otro sigue pendiente');

select * from finish();
rollback;
