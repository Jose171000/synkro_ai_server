# Módulo de Gestión (Estrategia)

Módulo pensado para las tiendas que Synkro AI **gestiona** (marketplaces, carga y optimización de productos, sincronización con
otras herramientas); quien solo usa la sincronización ve una versión reducida (sección 1b). Su propósito principal es que la
agencia y el cliente sepan en todo momento **dónde está la gestión**: qué objetivo se persigue, qué proyectos lo mueven, qué tareas faltan, qué se
acordó en cada reunión y qué pidió el cliente.

Mockup: https://claude.ai/artifact/YLFyWfCchEGCW9sEovGtRD (Portafolio por cuenta y tienda, Objetivos, Proyecto, Reunión, Vista del
cliente, Solicitudes con chat, formulario y tareas de la IA, y Reservar reunión). Los datos son de ejemplo.

> **Estado:** en producción la fase 0 (tiendas gestionadas y responsables, con su pantalla y cambios en lote) y la primera parte de
> la fase 1 (sección «Estrategia»: portafolio, objetivo, proyectos y pendientes). El resto es diseño (ver las decisiones abiertas al final).

## 1. Cuenta, tienda y «gestionada»

| Concepto | Qué es hoy | Qué cambia |
|---|---|---|
| **Cuenta** | `User` dueño, con su `ClientProfile` (RUC, razón social) | Agrupa sus tiendas en el Portafolio |
| **Tienda** | `Store`: dueño, miembros (`StoreMember`), roles, plan comercial | Es la **unidad de trabajo** del módulo: todo cuelga de `storeId` |
| **Gestionada** | `ClientProfile.clientType` (`agency` / `saas`), por cuenta | Pasa también a **marcador por tienda** (`Store.managed`) |

Casos que deben funcionar:

- Una cuenta con un RUC y varias tiendas, todas gestionadas.
- Una cuenta SaaS con una sola tienda gestionada y otras que solo usan la sincronización.
- Una tienda que entra a la cartera «como una tienda más», sin importar su cuenta.

El módulo aparece en todas las tiendas, en versión completa si `managed = true` y reducida si no. El avance de una cuenta se calcula agregando sus tiendas gestionadas.

**Super admin:** ve **todas** las cuentas y tiendas, gestionadas o no, y es el único que cambia `managed`:

- **Pasar a gestión:** la tienda queda «por asignar» hasta que tenga responsable principal.
- **Quitar de gestión:** vuelve a solo sincronización. El historial (objetivos, proyectos, reuniones, solicitudes) **se conserva**
  y reaparece si vuelve a gestión.
- Cada cambio queda registrado con quién y cuándo.

**Vista del cliente:** el avance del objetivo y el próximo horario libre están visibles en todas sus pestañas, con «Reservar
reunión» siempre a un clic, y el avance de cada resultado clave en el resumen.

## 1b. Tiendas de solo sincronización

«Estrategia» también aparece, con lo que el cliente puede usar sin que el equipo gestione su cuenta.

| Sección | Gestionada | Solo sincronización |
|---|:-:|:-:|
| Objetivos, resultados y proyectos | Sí | No |
| Reuniones de seguimiento y acuerdos convertidos en tareas | Sí | No |
| Resumen y puntos clave de sus reuniones (IA) | Sí | Sí |
| Transcripción completa | Sí | Sí |
| Responsables asignados | Sí | No |
| Solicitudes | Todos los tipos | Ayuda con la app, capacitación, asesoría y cambiar de plan |
| Tareas de la IA sobre sus productos | Sí | Sí |
| Reservar reunión | Seguimiento | Capacitación, asesoría o pasar a gestión |

- La portada explica qué suma la gestión e invita a reservar o a pedir el cambio de plan.
- Sus solicitudes y reservas **no tienen responsable**: llegan al super admin y al buzón común. No crean tareas de proyecto.
- En **todas** sus reuniones (capacitación, asesoría o evaluación) el cliente ve primero el **resumen y los puntos clave**, hechos
  con IA, y debajo, plegada, la transcripción. No generan tareas de proyecto.
- El cliente ve todo lo dicho en la reunión: quien atiende debe saberlo antes de empezar.
- «Quiero pasar a gestión» se marca en el Portafolio. Pedirlo no cambia nada: solo el super admin pasa la tienda a gestión.
- Si una tienda deja de estar gestionada, su historial se oculta mientras esté en solo sincronización.

## 2. Personas y permisos

Hay **dos niveles de roles** que ya existen y no se mezclan, más una asignación nueva. El cliente nunca ve notas internas.

| Nivel | Roles | Quién los cambia |
|---|---|---|
| Plataforma (toda la app) | Super admin (`UserRole.ADMIN`), Contador, Usuario | Un super admin; `ADMIN_EMAILS` sirve para crear el primero |
| Tienda (`StoreMember`) | Dueño, Editor, Lector y personalizados | El dueño; los tres de fábrica no se editan |
| **Nuevo:** responsable de tienda (`StoreAssignment`) | Responsable (principal o de apoyo) | Solo el super admin |

**«Responsable» no es un rol de tienda ni se llama «Admin».** No aparece en la lista de roles del cliente: es el equipo de la agencia
asignado a una tienda.

### 2.1 Varios responsables

- Una tienda puede tener **varios responsables**, cada uno con su función (marketplaces, contenido, publicidad…).
- Uno es el **principal**: recibe lo que no se pueda asignar con seguridad y es el calendario que se ofrece por defecto al reservar.
  Los demás reciben sus propias tareas y se pueden elegir al reservar.
- La asignación es **por tienda**. Desde la cuenta hay un atajo, «asignar a todas sus tiendas gestionadas», que crea una asignación
  en cada una; una tienda nueva no la hereda sola.
- Una tienda gestionada sin responsable principal queda «por asignar».

### 2.2 Qué puede hacer cada uno en el módulo

| Quién | Ver avance | Enviar solicitudes y reservar | Aprobar entregas y cambios | Gestionar objetivos, proyectos y tareas |
|---|:-:|:-:|:-:|:-:|
| Super admin | Sí | Sí | Cambios a canales; entregas solo si está a cargo | Sí, en todas |
| Responsable | Sí | Sí | Sí | Sí, en sus tiendas |
| Dueño | Sí | Sí | Sí | No |
| Editor | Sí | Sí | No | No |
| Lector | Sí | No | No | No |
| Personalizado | Según lo marcado | Según lo marcado | Según lo marcado | No |

### 2.3 Permisos nuevos del catálogo de tienda

Están en `src/stores/permissions.ts`, grupo «Gestión», y se pueden marcar al crear un **rol personalizado**. Ya existen
`estrategia.ver` y `estrategia.aprobar`; `solicitudes.crear` y `reuniones.reservar` entrarán con sus pantallas (fases 2 y 3).

| Permiso | Qué permite | Lector | Editor | Dueño |
|---|---|:-:|:-:|:-:|
| `estrategia.ver` | Ver objetivos, proyectos, tareas y reuniones visibles al cliente | Sí | Sí | Sí |
| `solicitudes.crear` | Enviar solicitudes (formulario o chat) | No | Sí | Sí |
| `reuniones.reservar` | Reservar una reunión viendo la disponibilidad | No | Sí | Sí |
| `estrategia.aprobar` ⚠ | Aprobar o pedir cambios en entregas, y aprobar lo que la IA dejó listo para ejecutar | No | No | Sí |

Los roles personalizados que ya existen no reciben nada hasta que el dueño marque esos permisos.

**Gestionar (crear y editar objetivos, proyectos y tareas) NO va en este catálogo.** El Dueño recibe automáticamente todos los
permisos del catálogo, así que el cliente podría editar el trabajo de la agencia. Se comprueba aparte: super admin, o responsable
asignado a esa tienda.

### 2.4 Quién aprueba

- Cada tienda tiene un **aprobador principal**: por defecto el Dueño; se puede cambiar por otro miembro con `estrategia.aprobar`.
- Cada tarea en revisión puede llevar un aprobador distinto (`Task.reviewer`); si no, es el principal.
- El correo llega al aprobador asignado. Otra persona con el permiso también puede aprobar.
- Si quien aprueba pierde el permiso o sale de la tienda, vuelve a ser el Dueño.
- Se registra quién aprobó o pidió cambios, y cuándo. Para aprobar hay que iniciar sesión: no hay enlaces sin cuenta.
- La tarjeta muestra por separado «Aprueba» (cliente) y «A cargo» (agencia).

### 2.5 Cómo se resuelve el acceso

- Se reutiliza `StoreAccessGuard`: la tienda activa llega en `X-Store-Id` y se comprueba contra la base en cada petición.
- El equipo de la agencia **no** entra como `StoreMember` del cliente: se asigna aparte, para que el cliente no lo pueda editar ni
  quitar. El cliente sí ve quiénes son sus responsables.
- **Las entregas las aprueban el cliente o el responsable de la tienda** (decidido el 2026-11-29). Un superadmin que no es
  miembro ni responsable no aprueba. Queda registrado quién fue.
- El guard tiene que reconocer al responsable. Propuesta: en sus tiendas asignadas puede lo mismo que un Editor y además aprobar
  cambios; **no** administra el equipo, el plan ni los cobros.
- **Un «Admin» del cliente** (alguien que administre el equipo sin ser Dueño) no existe. Hoy se puede crear un rol personalizado
  llamado «Admin» con todos los permisos, pero invitar personas, cambiar roles y ver el plan es solo del Dueño. Cambiarlo queda
  fuera de este módulo.
- Cada tarea, mensaje y nota lleva `visibleToClient` (por defecto `false` en notas y `true` en tareas compartidas).

## 3. Modelo de datos

Todas las tablas llevan `store` (FK) salvo las de configuración de la agencia.

```
Store (managed, approver) ──┬─ StoreAssignment (store, user, función, principal)  uno o varios responsables por tienda
                            ├─ Objective (título, periodo, estado, dueño)       objetivo principal y por responsable
                            │    └─ KeyResult (tipo: auto|manual, fuente, meta, valor)
                            ├─ Project (objetivo, keyResult?, responsable, fechas, plantilla, modo de avance)
                            │    └─ Task (estado, responsable, reviewer, vence, origen, visibleToClient)
                            ├─ Meeting (evento Google, inicio/fin, enlace Meet, resumen, transcripción)
                            │    └─ ActionItem → Task
                            └─ Request (tipo, datos del esquema, estado, tarea creada)
                                 └─ RequestMessage (conversación con la IA)
RequestType (definición de campos requeridos)               catálogo de la agencia
```

- **Task.estado:** `por_hacer` · `en_curso` · `revision_cliente` · `listo`.
- **Task.origen:** `manual` · `reunion` · `solicitud`, con el id de origen, para rastrear de dónde vino cada pendiente.
- **KeyResult.fuente (auto):** `catalogo` (productos optimizados), `ventas` (analíticas), `canales` (conectados y publicando).
  Se **calculan** al consultar desde los datos existentes; no se guardan.

## 4. Reglas de cálculo

Para no discutir cada vez qué significa un número:

1. **Avance de un proyecto**, según su plantilla: `catalogo` (productos optimizados / total, calculado) o `tareas`
   (completadas / total).
2. **Avance del objetivo** = promedio de sus resultados clave.
3. **En riesgo:** el proyecto tiene alguna tarea vencida, **o** su avance es menor al esperado por fechas
   (`esperado = días transcurridos / duración`). Sin fechas no se califica.
4. **Revisión del cliente** (exige `estrategia.aprobar`, sección 2.4): aprobar mueve la tarea a `listo`. Pedir cambios la devuelve a `en_curso` y **exige un comentario**.
5. Un proyecto aporta a **un** resultado clave principal; opcionalmente a más.

## 4b. Quién asume cada pendiente

| Caso | Se asigna a |
|---|---|
| Pendiente operativo de una tienda con responsables | El responsable principal |
| En la llamada se dijo otra cosa («gerencia sube las facturas», un nombre concreto) | Quien se dijo |
| Tienda sin ningún responsable | **Synkro** (cola del equipo) |
| Le toca al cliente | El cliente |

Si no queda claro de quién es, va según la tabla y marcado «por confirmar».

**Cada pendiente dice además quién lo puede ejecutar:** la IA o una persona. Es «IA» solo si coincide con una acción del catálogo
de la sección 5b y están todos los datos; si falta alguno, queda para una persona con lo que falta anotado.

## 5. Solicitudes: un esquema, dos pantallas

Parte de lo que hoy hace «Enviar solicitud» en `synkroai.com/laihome/` (tipo de solicitud + descripción + archivo).

- `RequestType` define, por tipo, los campos requeridos y opcionales. Tipos iniciales: contenido semanal/redes, crear productos
  en web/marketplaces, actualizar precios/promociones, prender o apagar productos, otra solicitud operativa.
- **Formulario:** dibuja los campos del tipo elegido.
- **Chat con IA:** el usuario escribe libremente; la IA identifica el tipo, pregunta lo que falta (imágenes, datos, canales) y
  llena el **mismo** esquema. Los dos caminos producen el mismo `Request`, así no hay lógica doble.
- **Crear un producto:** la IA pide nombre, descripción, imágenes, precio, SKU y canales, y reutiliza la creación y publicación
  que Synkro ya tiene.
- **Ejecución:** cuando la IA puede hacerlo, deja la acción **como propuesta**; alguien con `estrategia.aprobar` la aprueba
  antes de tocar un canal real (igual que el modo revisión de la tienda). No se ejecuta sola.
- Toda solicitud queda en la bitácora de la tienda y, en tiendas gestionadas, se convierte en una `Task` (origen `solicitud`).

## 5b. Tareas de la IA y MCP

Tareas que la IA puede hacer sola, siempre con vista previa y, si llegan a un canal, con aprobación.

| Acción | Qué cambia | ¿La IA ya puede? (MCP, `docs/mcp.md`) |
|---|---|---|
| Precio y stock | Precio y existencias | **Sí** (`cambiar_precio_y_stock`); lo publicado queda por aprobar |
| Crear productos | Producto nuevo, simple o con variantes | **Sí**; no publica |
| Editar datos de productos | Nombre, descripción, categoría | **Sí, solo** en productos que no están en ningún canal |
| Completar contenido | Los campos vacíos | **Sí**, con el mismo límite |
| Precios con descuento | Promoción | No todavía |
| Publicar, pausar, prender o apagar | Estado en el canal | No todavía (fase 4 del MCP) |
| Contenido para redes, banners, facturas y gestiones fuera de la plataforma | — | No: las hace una persona |

**Una sola capa de acciones.** El chat de Solicitudes, la pestaña «Tareas de la IA» y el MCP llaman a lo mismo. Cada acción declara
sus campos, su permiso, sus límites y si necesita aprobación. El MCP ya existe (fases 1 a 3 hechas), así que no se construye de
nuevo: se le suman los descuentos y la fase 4.

Reglas de toda acción que cambie algo:

1. **Vista previa** antes de aplicar: cuántos productos y el valor actual frente al nuevo.
2. **Límites:** descuento máximo y número máximo de productos por vez (valores por definir; el mockup usa 30% y 200).
3. **Aprobación** con `cambios.aprobar` si llega a un canal, respetando el modo revisión de la tienda.
4. **Deshacer:** se guardan los valores anteriores.
5. **Registro:** quién pidió, quién aprobó y qué cambió (el MCP ya tiene `mcp_write_log`).

## 6. Correos y avisos

- Solicitud creada → correo al equipo (responsables de la tienda y un buzón común), con el resumen y lo que falta.
- Pendiente terminado → correo al cliente que lo pidió.
- Se usa `src/mail` (Brevo) y las `Notification` existentes para la campana de la app.
- Los correos salen de eventos del módulo, no desde los controladores, para poder reintentar y no duplicar.

## 7. Integración con Google

**Una sola conexión OAuth de la agencia**, no una por cliente.

### 7.1 Reservar reunión

1. Se elige responsable (por defecto, el principal de la tienda) y duración.
2. Se consulta la disponibilidad del calendario del responsable (freebusy), aplicando horario laboral, margen entre reuniones y
   zona horaria de Lima.
3. El cliente o el equipo elige un horario; se crea el evento con enlace de Meet y se invita al cliente.
4. Se guarda un `Meeting` ligado a la tienda y al proyecto.

### 7.2 De la reunión agendada a la transcripción

**Todas** las reuniones llevan resumen y transcripción, y el cliente ve ambos: primero el resumen y los puntos importantes (hechos
con IA a partir de la transcripción) y debajo, plegada, la transcripción. Lo dicho en la reunión lo ve el cliente.

**Organizador (decidido):** una sola cuenta de la agencia (por ejemplo `reuniones@`) crea todas las reuniones e invita al responsable y al cliente.
Así hay una sola conexión y todas las transcripciones quedan en un solo Drive.

1. **Al reservar:** Synkro crea el evento con `events.insert` (con `conferenceDataVersion=1`) y Google devuelve el enlace de Meet. Se
   guarda en `Meeting` el id del evento y el **código de la reunión** (`abc-defg-hij`).
2. **Se activa la transcripción** de esa sala con la API de Meet (`spaces.get` por código y luego `artifactConfig`), permiso
   `meetings.space.settings`. Nadie tiene que acordarse de encenderla.
3. **Al terminar:** un trabajo programado (BullMQ) consulta desde la hora de fin, con reintentos, el registro de conferencia de ese
   código (`conferenceRecords.list`) y sus transcripciones hasta que el estado sea `FILE_GENERATED`. Más adelante se puede cambiar
   la consulta por el aviso de Google (Workspace Events, `transcript.v2.fileGenerated`, vía Pub/Sub, que hay que renovar cada 7 días).
4. **Se trae el texto:** `transcripts.entries.list` (de 100 en 100) y los nombres de los participantes, y se guarda en nuestra base.
   Google borra estas entradas **30 días** después de la reunión; el documento de Google queda en el Drive del organizador.
5. **IA:** hace el resumen y los puntos importantes. En tiendas gestionadas además crea los pendientes (ver «De la conversación a los
   pendientes»).
6. **Se avisa** que el resumen está listo.

Casos a cubrir: sin transcripción (nadie entró con la cuenta de la agencia, o no se activó) → estado «sin transcripción», aviso al
equipo y opción de pegarla a mano; varias conexiones a la misma sala → se juntan en orden; reunión reprogramada o cancelada → se
actualiza el mismo `Meeting`; reuniones creadas a mano en Google Calendar → no se traen (solo las agendadas desde Synkro).

#### De la conversación a los pendientes

La IA **no depende de quién habló**: entiende la llamada completa, porque varias personas del equipo pueden aparecer como «Synkro Ai».

| Qué detecta | Qué hace con ello |
|---|---|
| Requerimiento del cliente | Pendiente, normalmente para el equipo |
| Solución que propone la agencia | Punto importante; es pendiente solo si en la llamada se acordó hacerlo |
| Algo que el cliente encarga a Synkro | Pendiente del equipo |
| Algo que le toca al cliente (enviar fotos, confirmar stock) | Pendiente del cliente |

- **Quién asume cada pendiente del equipo** (sección 4b): por defecto, el responsable principal.
- La IA no inventa plazos ni acuerdos: lo que no se dijo queda vacío.
- Cada pendiente guarda el fragmento de la transcripción del que salió, para comprobarlo.

### 7.3 Prueba real (2026-11-29)

Con la cuenta gmail de la agencia (plan pagado), un proyecto de Google Cloud en modo prueba y un script fuera del repositorio.

| Qué se probó | Resultado |
|---|---|
| Crear el evento con Meet desde la app | Funciona |
| Activar la transcripción automática por la API | Funciona |
| Invitados entran sin la cuenta organizadora | Quedan esperando admisión; con `accessType: OPEN` entran |
| Transcribir **sin** la cuenta organizadora en la llamada | **No arranca** |
| Transcribir con la cuenta organizadora dentro | Arranca sola |
| Traer el texto con nombres por la API de Meet (sin permisos de Drive) | Funciona; llegó pocos minutos después de salir |
| Calidad en español (marcado «alfa») | Entendible; los nombres propios pueden salir mal («Synkro») |

Consecuencias:

- **Decidido:** en toda reunión está la cuenta de la agencia, que es la que permite transcribir. Lo que se diga desde esa cuenta
  queda a nombre de «Synkro Ai», aunque la usen dos personas; quien entra con su cuenta personal aparece con su nombre.
- La sala debe quedar abierta (`OPEN`): quien tenga el enlace entra.
- El texto llega en dos tiempos (primero «finalizada» sin líneas): el proceso reintenta mientras venga vacío.
- Antes de usarlo en la plataforma: publicar la app de Google (pide página y política de privacidad; en modo prueba el acceso
  caduca a los 7 días) y crear un cliente de tipo «Aplicación web».

## 7b. API de la fase 0 (hecha)

| Método y ruta | Quién | Qué hace |
|---|---|---|
| `GET /admin/gestion/tiendas` | Super admin | Todas las tiendas, con cuenta, `managed` y responsables |
| `PATCH /admin/gestion/tiendas/:storeId` | Super admin | Pasa a gestión o a solo sincronización |
| `POST /admin/gestion/tiendas/:storeId/responsables` | Super admin | Asigna, cambia el área o hace principal |
| `DELETE /admin/gestion/tiendas/:storeId/responsables/:userId` | Super admin | Quita; si era el principal, pasa al más antiguo |
| `POST /admin/gestion/cuentas/:ownerId/responsables` | Super admin | A todas las tiendas gestionadas de la cuenta |
| `GET /stores/:storeId/responsables` | Cualquiera con acceso | Quiénes están a cargo, sin correos |

`GET /stores` incluye las tiendas a cargo, con `managed` y `responsable`. Ninguna tienda quedó marcada como gestionada al migrar.
Cualquier cuenta activa y aprobada puede ser asignada: conviene asignar solo a personas del equipo.

## 7c. Fase 1, primera parte (hecha)

Pendientes por tienda gestionada (`strategy_tasks`) y sección «Estrategia».

| Método y ruta | Quién | Qué hace |
|---|---|---|
| `GET /estrategia/portafolio` | Super admin o responsable | Sus tiendas gestionadas con avance, vencidos y por confirmar |
| `GET /estrategia/tareas` | `estrategia.ver` | Tablero de la tienda; el cliente solo ve lo visible, sin notas internas |
| `POST` · `PATCH` · `DELETE /estrategia/tareas` | Agencia | Crear, mover y borrar |
| `POST /estrategia/tareas/:id/revision` | `estrategia.aprobar` | Aprobar, o pedir cambios con comentario |
| `POST /admin/gestion/lote` | Super admin | Varias tiendas a la vez, todo o nada |

- Sin indicar persona, lo del equipo va al responsable principal; sin responsables, queda como «Synkro».
- La marca «lo puede ejecutar la IA» es informativa: todavía no ejecuta nada.
- **Objetivo:** uno por tienda, con hasta 8 resultados clave **que se actualizan a mano**; su avance es el promedio (`PUT /estrategia/plan/objetivo`).
- **Proyectos:** avance según sus pendientes; «en riesgo» con algo vencido o yendo por detrás de sus fechas (`/estrategia/plan/proyectos`).
- `GET /estrategia/plan` da ambos; el cliente solo cuenta lo que ve.
- **Falta de la fase 1:** resultados clave automáticos (catálogo, ventas, canales), elegir el aprobador principal y por tarea, y el aviso por correo.
- Las tiendas de solo sincronización aún no ven «Estrategia» (necesitan solicitudes y reservas, fases 2 y 3).

## 7d. Fase 2, primera parte: solicitudes (hecha)

| Método y ruta | Quién | Qué hace |
|---|---|---|
| `GET /estrategia/solicitudes` | `estrategia.ver` | Las de la tienda y los tipos disponibles |
| `POST /estrategia/solicitudes` | `solicitudes.crear` (Editor y Dueño) | Envía una; máximo 20 por tienda al día |
| `GET` · `PATCH /admin/solicitudes` | Super admin | Bandeja de lo abierto; contestar y cerrar |

- **Correos:** al enviarla, al buzón del equipo (`SOLICITUDES_CORREOS`, por defecto `synkroaiecom@gmail.com`), a los super admins y a
  los responsables de la tienda. Al terminarla, a quien la pidió.
- **Gestionada:** nace además como pendiente del responsable principal; al quedar «listo» la solicitud se cierra sola.
- **Solo sincronización:** ve «Estrategia» con capacitación, asesoría, pasar a gestión y sus solicitudes; las atiende el super admin.
- **Falta:** pedirlas conversando con la IA, adjuntar archivos (hoy se pega un enlace) y reservar horario en el calendario.

## 7e. Fase 3: reservar reunión (hecha; falta probarla con la cuenta real)

| Método y ruta | Quién | Qué hace |
|---|---|---|
| `GET /admin/google` · `POST /admin/google/conectar` · `DELETE /admin/google` | Super admin | Estado, conectar y desconectar la cuenta |
| `GET /google/callback` | Público, con `state` de un solo uso | Vuelta de Google |
| `GET /estrategia/reuniones` | `estrategia.ver` | Por venir y motivos |
| `GET /estrategia/reuniones/horarios` · `POST` · `DELETE /:id` | `reuniones.reservar` (Editor y Dueño) | Huecos, reservar y cancelar |

- Variables: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (cliente «Aplicación web»); el permiso duradero se guarda cifrado.
- Horario: `REUNION_DIAS`, `REUNION_DESDE`, `REUNION_HASTA`, `REUNION_MINUTOS` (por defecto lunes a viernes, 9:00 a 18:00, 30 min,
  hora de Lima), con 2 horas de anticipación y hasta 14 días. Máximo 3 reuniones por venir por tienda.
- **Un solo calendario:** dos tiendas no pueden tener reunión a la misma hora, aunque las atiendan responsables distintos.
- Al reservar: evento con Meet, invitación al cliente (y al responsable principal), sala abierta y transcripción automática.
- Pendiente de publicar la app de Google: mientras esté en modo prueba hay que reconectar cada 7 días.
## 7f. Fase 4: de la reunión a los pendientes (hecha; falta probarla con una reunión real)

- Cada 5 minutos se revisan las reuniones terminadas; se reintenta cada 10 minutos hasta que Google entrega el texto. Sin texto 24
  horas después: «sin transcripción». La agencia puede pulsar «Buscar ahora».
- La transcripción se guarda antes de resumir. La resume DeepSeek (resumen, puntos importantes y pendientes); si falla 5 veces
  queda «sin resumen» con la transcripción disponible. **El texto de la reunión se envía a DeepSeek.**
- En tiendas gestionadas los pendientes se crean solos, visibles para el cliente, con la frase de la que salen. Se asignan por nombre
  si señala a una sola persona del equipo; si no, al responsable principal «por confirmar».
- `GET /estrategia/reuniones/realizadas` · `GET` y `POST /estrategia/reuniones/:id/transcripcion`.
- **Falta:** avisar por correo que el resumen está listo.

## 8. API de la fase 1 (borrador original)

Todas bajo la tienda activa y protegidas por `StoreAccessGuard`. «Agencia» = super admin o responsable asignado a la tienda; el
resto usa `@RequirePermission`.

| Método y ruta | Permiso | Qué hace |
|---|---|---|
| `GET /estrategia/portafolio` | Agencia (global, ver abajo) | Cuentas y tiendas a su cargo, con avance y estado |
| `GET /estrategia/objetivos` | `estrategia.ver` | Objetivo principal, resultados clave y objetivos por responsable |
| `POST /estrategia/objetivos` | Agencia | Crear objetivo |
| `GET /estrategia/proyectos/:id` | `estrategia.ver` | Proyecto con avance calculado y tareas |
| `POST /estrategia/proyectos` | Agencia | Crear proyecto |
| `POST /estrategia/tareas` · `PATCH /estrategia/tareas/:id` | Agencia | Crear y mover tareas |
| `POST /estrategia/tareas/:id/revision` | `estrategia.aprobar` | Aprobar o pedir cambios |

El portafolio cruza varias tiendas, así que se resuelve por el rol global (super admin o responsable) y filtra por
`StoreAssignment`, no por `X-Store-Id`.

## 9. Fases

| Fase | Contenido | Depende de |
|---|---|---|
| 0 | **Hecha (servidor):** `Store.managed`, `StoreAssignment` (varios responsables, uno principal), acceso del responsable y registro de cambios | — |
| 1 | **Hecho:** portafolio, objetivo, proyectos, pendientes (tablero), revisión y permisos. **Falta:** resultados automáticos, aprobador y avisos | Fase 0 |
| 2 | **Hecho:** solicitudes por formulario, solo sincronización y correos. **Falta:** chat con IA y adjuntos | Fase 1 |
| 2b | Tareas de la IA: capa de acciones con vista previa, aprobación y deshacer (incluye los descuentos y la fase 4 del MCP) | Fase 2 |
| 3 | **Hecho:** conexión con Google y reserva (falta probar con la cuenta real y publicar la app) | Verificar 7.3 |
| 4 | **Hecho:** transcripción → resumen con IA y pendientes (falta probar con una reunión real) | Fase 3 |
| 5 | Espacio estilo Basecamp (mensajes, documentos, agenda, check-ins) | Fase 1 |

Solicitudes va antes que Google porque entrega valor sin depender de permisos externos.

## 10. Riesgos

- **Tamaño:** son varios módulos; por eso las fases cortan por valor, no por pantalla.
- **Fuga entre clientes:** un permiso mal puesto muestra datos de una tienda a otra. Cada ruta lleva su permiso y la prueba de
  rutas debe fallar si falta.
- **Doble vista (Tablero y Basecamp):** las tareas son los mismos datos, pero Basecamp añade módulos propios; por eso es la fase 5.
- **Dependencia de Google:** puede cambiar o requerir un plan de pago; se aísla detrás de un servicio con una interfaz propia.
- **Adopción:** si el cliente no entra a la plataforma, el valor recae en el equipo; los correos de la sección 6 cubren ese caso.

## 11. Decisiones abiertas

1. ¿Responsable puede ser cualquier usuario que el super admin asigne, o hace falta además un rol de plataforma «Agencia»? Y en sus
   tiendas, ¿está bien que pueda lo de un Editor más aprobar cambios (sección 2.5)?
2. ¿Las reglas de la sección 4 (riesgo, revisión del cliente, avance) están bien tal como se proponen?
3. ~~¿El Workspace de Google tiene activas las transcripciones y notas de Gemini en Meet?~~ **Resuelta: sí.** Queda por verificar
   que la app de Google Cloud pueda ser interna a la organización (sección 7.3).
4. ¿El buzón común del equipo para los correos de solicitudes cuál es?
5. ¿Qué tipos de solicitud, además de los cinco iniciales, necesitan campos obligatorios propios?
6. ¿Qué límites llevan las tareas de la IA (descuento máximo, productos por vez) y está bien que el Dueño apruebe las suyas (sección 2.2), o solo la
   agencia?
7. En solo sincronización: ¿quién atiende esas reuniones (qué calendario), cuánto duran y hay un límite al mes?

## 7g. Mockup, paso 1: pestañas y portafolio (hecho)

- `GET /estrategia/portafolio/resumen`: cuentas con sus tiendas (RUC, avance, responsables, proyectos activos, riesgo, próxima
  reunión, solicitudes abiertas), ocho cifras y carga por responsable. El superadmin ve todas las tiendas; un responsable, las suyas.
- Avance de una tienda: el del objetivo y, sin objetivo, el de sus pendientes. En riesgo: algo vencido o un proyecto atrasado.
- La app: portafolio con filtros, búsqueda y «Pasar a gestión / Quitar de gestión»; cada tienda con pestañas Objetivos, Proyectos,
  Reuniones y Solicitudes. Solo sincronización sigue en una página para el cliente.
- La ruta anterior `GET /estrategia/portafolio` queda solo para la app sin actualizar.

Pendiente frente al mockup, en orden: portada del cliente y páginas de proyecto y de reunión; resultados automáticos, objetivos por
responsable y aprobador; campos por tipo, adjuntos y opciones de reserva; chat y tareas de la IA; vista Basecamp. Por decidir: el
mockup deja que el cliente asigne tareas, y lo acordado es que solo la agencia las gestiona.

## 7h. Reuniones: sin pendientes repetidos y resumen corto (hecho)

- Al sacar los pendientes de una reunión se le dice a la IA cuáles ya existen (abiertos o terminados hace menos de 30 días) y,
  además, el servidor descarta los que se parecen a uno existente o a otro de la misma lista (`src/reuniones/pendientes.ts`: mismas
  raíces de palabras, al menos dos y casi todas las del título más corto).
- El resumen pide 3 o 4 frases (hasta 70 palabras) y hasta 8 puntos cortos. Las reuniones ya resumidas no se rehacen; en la app los
  resúmenes largos salen en cuatro líneas con «Ver resumen completo».
- Va incluido, aún sin usar desde la app, lo del paso 2: `GET /estrategia/reuniones/:id/detalle` (resumen, participantes y acuerdos
  de una reunión) y `?comoCliente=1` en el tablero y el plan, para que la agencia vea lo que ve el cliente.

## 7i. Mockup, paso 2: portada del cliente, página de proyecto y de reunión (hecho)

- Pestañas del cliente: Resumen, Proyectos, Reuniones, Solicitudes. La agencia: Objetivos, Proyectos, Reuniones, Solicitudes y «Vista del
  cliente» (lo mismo que ve el cliente, sin aprobar ni reservar; el servidor solo quita datos con `?comoCliente=1`, nunca agrega).
- Resumen: objetivo y resultados, lo que espera su aprobación (aprobar o pedir cambios), proyectos, próximo horario libre con
  «Reservar este horario», próxima reunión con enlace de Meet y última reunión con su resumen.
- Proyecto: página propia con estado, responsable, fechas, cifras por estado y su tablero; en las tarjetas en revisión, quién aprueba.
- Reunión: página con resumen, puntos, acuerdos (con «Confirmar» para la agencia), participantes con su lado, transcripción con
  buscador y otras reuniones. Usa `GET /estrategia/reuniones/:id/detalle`.
- Decisión: los pendientes siguen siendo solo de la agencia (el mockup dejaba que el cliente los asignara; no se hizo).

Siguiente: resultados clave automáticos desde las ventas. El Dueño también podrá escribir el objetivo con sus palabras; la IA lo
traduce a metas con fuente, canal y periodo, y nada se conecta sin autorización previa (por decidir si además aprueba la agencia).

## 7j. Objetivo escrito por el cliente, con resultados en vivo; tareas y reuniones del cliente (servidor hecho)

- **Resultados que se miden solos** (`fuente` dentro de cada resultado): `ventas` (S/, por canal y periodo), `pedidos`, `canales`
  conectados y `productos` publicados. Ventas y pedidos usan el criterio del Dashboard: lo que el cliente pagó por los productos, sin
  cancelados, devueltos ni sin pagar. Periodo: desde el día dicho (por defecto, el primero del mes de Lima) hasta la fecha límite. El
  «vamos en» no se guarda: se calcula cada vez (`src/estrategia/resultados-en-vivo.ts`). «web» agrupa WooCommerce y Shopify.
- **La IA entiende el objetivo** (`POST /estrategia/plan/objetivo/entender`, DeepSeek): del texto libre saca metas con su fuente.
  Lo que no se puede medir con los datos de la plataforma, o pide un canal que la tienda no tiene, queda manual con el motivo. No
  guarda nada.
- **Autorización:** quien tiene `estrategia.aprobar` (el Dueño) puede proponer (`POST .../objetivo/proponer`); queda como
  propuesta y llega un correo al equipo. La agencia la aprueba o la devuelve con un comentario (`.../propuesta/aprobar`,
  `.../propuesta/rechazar`) y a quien la propuso le llega un correo. Si la escribe la agencia, queda en vigor al momento.
- **Tareas del cliente:** con `solicitudes.crear` el cliente crea tareas para alguien de su equipo o para Synkro (al responsable
  principal, con correo al equipo). Edita y borra solo lo que creó, y mueve lo que le toca a su lado; lo que está en revisión se
  aprueba o se devuelve. Notas internas, visibilidad, proyecto y quién ejecuta siguen siendo de la agencia.

## 7k. Solicitudes: campos por tipo, chat con IA y fotos (servidor hecho)

- Cada tipo de una tienda gestionada tiene sus campos (`src/estrategia/campos-de-solicitud.ts`): crear productos (nombre, material,
  tallas, precio, SKU, canales, fotos —mínimo 3—, notas), contenido, precios y promociones, prender o apagar y otra. El formulario y
  el chat llenan lo mismo; `GET /estrategia/solicitudes` entrega los esquemas.
- `POST /estrategia/solicitudes` acepta `data` con esos campos (se comprueban uno a uno): el título y el detalle se arman solos y
  la solicitud puede salir incompleta; el detalle dice qué falta y el equipo se lo pide. Los datos quedan en `strategy_requests.data`.
- `POST /estrategia/solicitudes/chat` (DeepSeek): un turno de conversación; detecta el tipo y llena los campos, sin guardar nada. La
  persona envía la solicitud cuando quiere. Las fotos las sube la persona (JPG, con la subida de imágenes existente); la IA no las toca.
  Tope de 40 turnos por persona y hora.
- Los documentos (PDF, Excel) todavía se comparten como enlace: la subida de archivos solo acepta imágenes JPG.

## 7l. Correos al cliente (hecho)

- **Resumen listo:** al quedar listo el resumen de una reunión, llega un correo a las personas del cliente con permiso de ver la
  estrategia (no al equipo de Synkro, que ya lo sabe), con los primeros puntos importantes.
- **Por aprobar:** cuando la agencia deja una entrega en «Revisión del cliente», llega un correo a quienes del cliente pueden
  aprobar (`estrategia.aprobar`). Solo cuando entra en revisión, no si ya estaba.
- Si el correo falla, no deshace nada. La plantilla es `strategy-objective.hbs`, común a los avisos de Estrategia.

## 7m. Tareas de la IA sobre los productos (servidor hecho)

Código: `src/tareas-ia/`. La persona escribe lo que quiere («baja 10 % a las sandalias de verano hasta el 15 de noviembre»); la IA
(DeepSeek) lo traduce a una acción y a los productos, y el servidor arma la vista previa, producto por producto, sin cambiar nada.

| Acción | Qué hace | Permiso que exige aplicarla |
|---|---|---|
| Cambiar precios | Porcentaje (sube o baja) o precio fijo; hasta ±50 % | `inventario.editar` |
| Descuentos | Porcentaje o precio con descuento, con fecha de fin; o quitarlo; máximo 30 % | `inventario.editar` |
| Cambiar stock | Poner una cantidad, o sumar o restar unidades; nunca baja de 0 ni pasa de 100 000 por producto | `inventario.editar` |
| Cambiar nombres | Agregar texto al principio o al final, o reemplazar un texto por otro; solo productos que nunca estuvieron en un canal | `productos.editar` |
| Completar con IA | La IA llena solo lo vacío (título, descripción, ficha, atributos) de productos que nunca estuvieron en un canal; hasta 25 por tarea y 50 por tienda al día | `productos.editar` |
| Apagar / prender | Pausa o reanuda las publicaciones | `canales.publicar` |

- **Siempre además `cambios.aprobar`.** Quien no puede aplicar usa «pedir aprobación»: la tarea queda esperando y le llega un correo a
  quienes pueden. Rutas en `/estrategia/tareas-ia` (preparar, aplicar, pedir-aprobacion, descartar, deshacer, y el listado).
- **Mismas reglas que el MCP** (`AccionesDeProductos` usa sus funciones): lo que no está en ningún canal se guarda al momento; lo
  publicado queda pendiente en Marketplaces → Revisión; pausar y reanudar actúan al momento. No hay un camino nuevo a los canales.
- **Topes:** 200 productos por tarea, 10 tareas aplicadas por tienda al día, 20 preparaciones por persona y hora.
- **Nada se aplica sobre números viejos:** si el precio (o el stock) cambió entre la vista previa y aplicar, ese producto se salta.
- **Deshacer el stock** solo devuelve el número de antes si nadie lo tocó después (por ejemplo, ventas); si ya cambió, queda «para revisar».
- **Deshacer:** lo guardado vuelve a su valor, lo que sigue esperando en Revisión se retira, y lo pausado se reanuda. Lo que ya se
  aprobó y se envió a un canal no se deshace solo: se avisa.
- **Registro:** `strategy_ai_tasks` guarda el pedido, la vista previa, quién la pidió y quién la aplicó, y lo que pasó con cada producto.
- **Completar con IA corre en segundo plano:** usa la misma tanda de «Regenerar con IA» en masa (una a la vez por tienda). La tarea queda «aplicando» y se sigue sola cada vez que se mira la lista; si el servidor se reinicia, a los pocos minutos se cierra marcando lo que no se hizo. No se deshace (solo llenó campos vacíos).
- **Deshacer un cambio de nombre** vuelve al nombre de antes solo si nadie lo volvió a cambiar.
- Fuera de esta versión: crear productos con IA (el MCP ya los tiene).

## 7n. Espacio del proyecto (estilo Basecamp)

Código: `src/estrategia/espacio*.ts`, `checkins*.ts`. En cada proyecto, junto al Tablero, hay «Espacio del proyecto» (cada persona recuerda su vista).

- **Tablón de mensajes** con respuestas (un solo nivel). Escribe la agencia o quien tenga `solicitudes.crear`; borra el autor o la agencia. Al escribir, llega un correo al otro lado (cliente si escribió el equipo; equipo si escribió el cliente), como máximo uno cada 10 minutos por persona y proyecto.
- **Documentos:** enlaces (solo http/https) y **archivos** (PDF, Word, Excel, PowerPoint, imagen, CSV, texto; hasta 5 MB, 25 por proyecto). Se guardan en la base de datos, no en una dirección pública: solo los descarga quien ve el proyecto, siempre como descarga. Se valida el tipo por cómo empieza el archivo. Si algún día pesan mucho, se pasan a un almacenamiento de archivos (R2).
- **Pendientes en listas** (los mismos del Tablero), **agenda** (reuniones, fechas y cierre) y **solicitudes del cliente**; la agencia puede «convertir en tarea de este proyecto» el pendiente que nació de una solicitud.
- **Check-ins automáticos:** hasta 3 por proyecto; la agencia elige la pregunta y el día (a las 9:00 de Lima). Ese día sale un correo al equipo a cargo y al cliente con permiso de contestar; cada persona responde una vez por ronda (puede cambiarla). El primer aviso sale en la ronda siguiente a la creación.
- **Gráfico de colina:** hasta 6 puntos (parte del trabajo y momento de 0 a 100: cuesta arriba se descubre, cuesta abajo se ejecuta). Lo mueve la agencia; el cliente lo ve.
- Rutas: `/estrategia/espacio/:projectId`, `/estrategia/checkins/:projectId`, `POST /estrategia/solicitudes/:id/convertir`. Tablas: `strategy_posts`, `strategy_documents`, `strategy_checkins`, `strategy_checkin_answers`, `strategy_hill_points`.
