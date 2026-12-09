begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
\ir _fixtures_usuarios.inc
select plan(11);

select ok(not has_function_privilege('anon',
  'public.guardar_campo_academico(text,uuid,text,jsonb,jsonb,integer)', 'EXECUTE'),
  'las escrituras requieren autenticación');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select ok((select editable from public.campos_academicos(
  'asignatura', 'ac000000-0000-4000-8000-000000000101') where clave = 'fines_de_aprendizaje'),
  'el administrador puede editar un campo narrativo de la asignatura');

select is(public.guardar_campo_academico(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', 'fines_de_aprendizaje',
  (select valor from public.campos_academicos('asignatura', 'ac000000-0000-4000-8000-000000000101')
    where clave = 'fines_de_aprendizaje'),
  to_jsonb('<p>Texto de Word</p>'::text)), to_jsonb('<p>Texto de Word</p>'::text),
  'guarda el campo con el mismo valor que verá el editor web');

select is(public.guardar_campo_academico(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', 'actividades_de_aprendizaje',
  (select valor from public.campos_academicos('asignatura', 'ac000000-0000-4000-8000-000000000101')
    where clave = 'actividades_de_aprendizaje'),
  to_jsonb('<p>Texto de Acad-IA web</p>'::text)), to_jsonb('<p>Texto de Acad-IA web</p>'::text),
  'otro editor puede guardar un campo distinto');

select is((select valor from public.campos_academicos(
  'asignatura', 'ac000000-0000-4000-8000-000000000101') where clave = 'fines_de_aprendizaje'),
  to_jsonb('<p>Texto de Word</p>'::text), 'conserva el primer campo');

select throws_ok($$select public.guardar_campo_academico(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', 'fines_de_aprendizaje',
  to_jsonb('Versión anterior'::text), to_jsonb('Otra edición'::text))$$,
  'PT409', 'La sección cambió en Acad-IA desde que la abriste.',
  'rechaza una revisión anterior del mismo campo');

select is(public.guardar_campo_academico(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', 'fines_de_aprendizaje',
  null, to_jsonb('<p>Texto de Word</p>'::text)), to_jsonb('<p>Texto de Word</p>'::text),
  'un reintento con el contenido ya guardado se confirma sin reescribir');

select throws_ok($$select public.guardar_campos_academicos(
  'asignatura', 'ac000000-0000-4000-8000-000000000101',
  '[{"clave":"fines_de_aprendizaje","revision":"<p>Texto de Word</p>","valor":"Cambio de lote"},
    {"clave":"actividades_de_aprendizaje","revision":"Versión anterior","valor":"Otro cambio"}]')$$,
  'PT409', 'La sección cambió en Acad-IA desde que la abriste.',
  'un conflicto detiene la escritura de un lote');
select is((select valor from public.campos_academicos(
  'asignatura', 'ac000000-0000-4000-8000-000000000101') where clave = 'fines_de_aprendizaje'),
  to_jsonb('<p>Texto de Word</p>'::text), 'el conflicto revierte los cambios anteriores del lote');

select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$select public.guardar_campo_academico(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', 'fines_de_aprendizaje',
  to_jsonb('<p>Texto de Word</p>'::text), to_jsonb('Edición no autorizada'::text))$$,
  '42501', 'No tienes permiso para editar esta sección.',
  'revalida el permiso de escritura');

reset role;
select is((select actualizado_por from public.asignaturas
  where id = 'ac000000-0000-4000-8000-000000000101'),
  '90000000-0000-4000-8000-000000000001'::uuid, 'registra la identidad del editor');

select * from finish();
rollback;
