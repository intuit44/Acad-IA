# Complemento de Word para Acad-IA

## Preparación del piloto

1. Aplica las migraciones de edición atómica y protección de documentos Word, y actualiza la función `carbone-io-wrapper` en Supabase de pruebas. El complemento usa el mismo renderizador DOCX que Acad-IA web.
2. Compila Acad-IA con `bun run build` y publica el resultado en el origen HTTPS de pruebas. Confirma que `word.html` y los íconos bajo `word/` se sirven desde ese origen.
3. Copia `manifest.xml` y sustituye todas las apariciones de `https://localhost:5173` por la URL base HTTPS del despliegue, sin barra final. Conserva el identificador del complemento en las actualizaciones del piloto.
4. Carga el manifiesto en Word para Microsoft 365 en Windows y web con cuentas del entorno de pruebas. Una vez verificado el piloto, el administrador de Microsoft 365 puede asignar el manifiesto al grupo piloto desde Aplicaciones integradas.
5. Abre un documento en blanco en Word para Microsoft 365 con WordApi 1.5. En la pestaña **Inicio** de Word, pulsa **Acad-IA** y conecta tu cuenta institucional o externa. Elige un plan y **Plan de estudios** o una asignatura. Pulsa **Cargar plantilla en Word** para abrir el documento completo. **Guardar cambios en Acad-IA** escribe juntos los campos narrativos que modificaste. Word conserva su guardado de archivos habitual, incluido el guardado automático del documento si está habilitado.

[Instalación de prueba de complementos de Office](https://learn.microsoft.com/office/dev/add-ins/testing/test-debug-office-add-ins)

## Compatibilidad de protección y guardado

| Cliente                                         | Consulta                                                           | Edición y guardado                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Word de escritorio para Windows con WordApi 1.5 | Plantilla con controles de contenido protegidos                    | Campos narrativos autorizados de documentos en borrador mediante **Guardar cambios en Acad-IA** |
| Word para la web                                | Solo lectura si el cliente conserva el grupo protegido al importar | Disponible como consulta hasta validar la edición protegida en este cliente                     |
| Otros clientes compatibles con WordApi 1.5      | Solo lectura si el cliente conserva el grupo protegido             | Disponible como consulta                                                                        |

El complemento verifica la estructura al abrir el archivo y antes de enviar ediciones. Si Word omite la protección, informa el problema y el documento queda fuera del flujo de guardado. En los clientes habilitados, Ctrl+S y AutoSave guardan el archivo local o de Microsoft 365. El botón del panel guarda el JSON con HTML normalizado en Acad-IA. Office.js carece de un evento estable de guardado nativo de Word para enviar la edición exclusivamente cuando el usuario decide guardar.

[Eventos de Word JavaScript](https://learn.microsoft.com/en-us/office/dev/add-ins/word/word-add-ins-events)

## Verificación en Windows y web

- Con una cuenta editora, modifica un campo narrativo del plan y otro de una asignatura. Comprueba el contenido y el autor en Acad-IA. Repite con párrafos, negritas, cursivas, encabezados, enlaces y listas. Intenta modificar títulos fijos, agregar texto fuera de las tarjetas o eliminar y mover una tarjeta.
- Con una cuenta de solo lectura, abre una sección. Cambia el estado del plan o revoca el permiso durante una edición en otra sesión y comprueba que el intento de guardado conserve el texto de Word y que Acad-IA no cambie.
- Abre el mismo campo en Acad-IA web y en Word. Guarda desde una sesión y verifica que la segunda vea el conflicto. Repite con campos distintos. Cualquier versión obsoleta de Word conserva las correcciones locales y requiere cargar la versión vigente para volver a aplicarlas.
- Interrumpe la conexión durante un guardado. Comprueba que el texto queda en Word y que el reintento funciona una vez recuperada la conexión.
- Con cambios pendientes, selecciona otro documento y prueba las tres opciones para guardar, descartar o seguir editando.

## Cambios pendientes en Acad-IA web

Los campos editados en Word se publican en pocos segundos en **Cambios pendientes de Word**, dentro de **Datos Generales** del plan o la asignatura. La propuesta es visible para la misma cuenta. Desde ahí se pueden aplicar los cambios en conjunto, aplicar solo un campo o descartar la propuesta. El documento oficial se actualiza al guardar desde Word o al aplicar una propuesta en la web.

Este flujo requiere la migración `20261209150000_borradores_documentos_word.sql` y Realtime. El guardado directo de Word utiliza las suscripciones existentes de planes y asignaturas para actualizar las fichas web abiertas.
