begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
\ir _fixtures_usuarios.inc
select plan(6);

select ok(not has_function_privilege('anon',
  'public.guardar_documento_word(text,uuid,text,jsonb)', 'execute'),
  'Word requiere una sesión para guardar');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"90000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select set_config('test.word_version', (
  select version from public.estado_documento_word(
    'asignatura', 'ac000000-0000-4000-8000-000000000101')
), true);

select throws_ok($$select public.guardar_documento_word(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', current_setting('test.word_version'),
  '{"fines_de_aprendizaje":"<p onclick=\"alert(1)\">Inválido</p>"}')$$,
  '22023', 'Word envió formato o un enlace que Acad-IA no admite.',
  'rechaza atributos HTML fuera del esquema');

select throws_ok($$select public.guardar_documento_word(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', current_setting('test.word_version'),
  '{"campo_inexistente":"<p>Inválido</p>"}')$$,
  '42501', 'No tienes permiso para editar un campo del documento.',
  'rechaza campos que no pertenecen a la estructura');

select lives_ok($$select public.guardar_documento_word(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', current_setting('test.word_version'),
  '{"fines_de_aprendizaje":"<h2>Objetivo</h2><p><em>Ejemplo desde Word</em></p>"}')$$,
  'guarda HTML compatible');
select is((select datos ->> 'fines_de_aprendizaje' from public.asignaturas
  where id = 'ac000000-0000-4000-8000-000000000101'),
  '<h2>Objetivo</h2><p><em>Ejemplo desde Word</em></p>', 'el cambio queda en el JSON de Acad-IA');

select throws_ok($$select public.guardar_documento_word(
  'asignatura', 'ac000000-0000-4000-8000-000000000101', current_setting('test.word_version'),
  '{"actividades_de_aprendizaje":"<p>Otra edición</p>"}')$$,
  'PT409', 'El documento cambió en Acad-IA. Conserva tus correcciones antes de cargar la versión actual.',
  'rechaza otra edición si la versión del documento quedó obsoleta');

select * from finish();
rollback;
