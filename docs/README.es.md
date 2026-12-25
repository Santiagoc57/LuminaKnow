# LUMINA

Guarda fuentes y haz preguntas sobre tu biblioteca.

**[Cómo empezar](#instalaci%C3%B3n-paso-a-paso)** · [English](../README.md) · [Contacto](https://github.com/Santiagoc57/LuminaKnow/issues/new?title=Contacto%20%7C%20LUMINA)

**Primera prueba.** En macOS, guarda un artículo público y búscalo por una palabra del título. Revisa antes los ajustes de IA. El proveedor configurado puede recibir texto e imágenes y cobrar por el uso de la API.

<img src="assets/social-preview.png" width="480" alt="LUMINA · macOS · Personal library">

## ¿De qué va esto? (explicado en un minuto)

¿Te pasa que guardas cosas interesantes (un video, un hilo de X, un artículo, una imagen) y después no las encuentras o no recuerdas qué decían? LUMINA es **una biblioteca personal** para eso.

1. **Guardas.** Mientras navegas, haces clic en el botón de LUMINA en tu navegador o en tu celular.
2. **LUMINA trabaja por ti.** Lee la fuente, escribe un resumen en español, le pone un título claro, la etiqueta por temas y la conecta con cosas parecidas que ya tenías.
3. **Encuentras y preguntas.** Lo buscas como hablarías («lo de diseño que guardé en septiembre») o le haces preguntas a tu biblioteca: *«¿Qué dicen mis videos sobre productividad?»*. Las respuestas te dicen de dónde salen y, en los videos, el minuto exacto.

La biblioteca usa SQLite en tu Mac. La sincronización opcional con iCloud y las solicitudes de IA pueden enviar datos fuera del equipo.

## ¿Para quién es?

- Para quien guarda mucho contenido y quiere **encontrarlo y aprovecharlo** después.
- Para quien busca una biblioteca local con un proveedor de IA configurable.
- Para quien usa Mac y quiere acceder también desde un celular vinculado.

## Qué puede hacer

| | |
|---|---|
| 📥 **Guardar casi cualquier cosa** | Videos de YouTube, tweets e hilos de X, Reddit, Facebook, webs, artículos, imágenes, galerías, PDF, audios, notas y paletas de color. |
| 🧩 **Extensión para Chrome y Firefox** | Un botón en cada tweet y un icono discreto sobre imágenes y videos. Al guardar se abre una ventanita para cambiar el título, elegir etiquetas y espacio y escribir una nota. En las webs toma una captura como portada. |
| 📱 **Desde el celular** | Una app que se instala desde el navegador y aparece en el menú «Compartir». Permite leer tu biblioteca sin conexión y usar el chat. También puedes enviar enlaces por Telegram. Los posts de X que mandas como enlace los completa la extensión (texto entero e hilo) cuando abres Firefox o Chrome en tu Mac o vuelves a él. Al compartir un post de X eliges imagen o texto, y si quieres sus comentarios. |
| ✨ **Resúmenes con IA** | Ideas clave en español, títulos que explican de qué trata cada cosa y un resumen minuto a minuto de los videos. |
| 👁️ **Lee imágenes en tu Mac** | Con la visión de Apple reconoce el texto dentro de las fotos, los objetos y los colores, en el dispositivo. |
| 🔎 **Buscador que entiende** | Fechas habladas («ayer», «en marzo»), tipos (`tipo:pdf`), colores, texto dentro de imágenes y momentos dentro de los videos. |
| 🗂️ **Espacios inteligentes** | Tableros que se llenan solos según reglas, como «todo lo de diseño web». Cada espacio tiene su chat y se puede ver como documento o como línea de tiempo. |
| 🎯 **Proyectos activos** | Escribe en una línea de qué va un espacio. LUMINA propone lo que podría servirte, de lo que ya guardaste y de lo nuevo; nada entra hasta que lo aceptas. Claude y ChatGPT pueden leer el proyecto y dejar ahí sus ideas como notas. |
| 🔔 **«Ya guardaste sobre esto»** | Mientras navegas, una pestaña pequeña en el borde de la página te dice qué tienes guardado del tema. La comparación se hace en tu Mac y la puedes apagar por sitio. |
| 💬 **Chat con tu biblioteca** | Pregúntale a todo, a un espacio o a una sola fuente. Las respuestas siempre citan de dónde salen. |
| 🖍️ **Subrayados y recortes** | Subraya frases y añade notas; cuando vuelves a visitar esa web, se ven resaltadas. |
| 🧹 **Limpieza inteligente** | Te propone qué conservar y qué olvidar, une etiquetas repetidas (y lo puedes deshacer), propone espacios para lo que está suelto y mejora los títulos. |
| 🖥️ **App de Mac** | `LUMINA.app` con su icono en el Dock. Se abre en su propia ventana y, si quieres, arranca sola al encender el Mac. |
| ☁️ **Varios Mac con iCloud** | Sincroniza tu biblioteca entre tus Mac por iCloud Drive. Si hay un conflicto, nada se pierde: la otra versión se guarda aparte. |

### Pídele a Claude o a ChatGPT que mire tu LUMINA

¿Estás creando algo en Claude o ChatGPT? Dile *«dale un vistazo a LUMINA y dime qué nos sirve»*. Busca por significado, lee lo que guardaste y mira las imágenes. También ve lo último que guardaste y encuentra parecidos. Si se lo pides, añade notas, enlaces o guardados a un espacio. No puede borrar nada ni reescribir lo que guardaste.

```bash
node scripts/claude/conectar.mjs
```

Ejecútalo una vez en cada Mac y luego cierra y abre Claude y ChatGPT. Funciona en las dos apps para Mac, en Claude Code y en Codex (no en sus páginas web), con LUMINA encendida. Tu biblioteca sigue en tu Mac, pero lo que abran se envía a Anthropic o a OpenAI. Se apaga para los dos en **Ajustes → Inteligencia artificial → Claude y ChatGPT**.

## Cómo funciona por dentro (sin tecnicismos)

```
 Navegador / celular / Telegram
            │  guardas algo
            ▼
   ┌───────────────────────┐
   │   LUMINA en tu Mac    │  ← un pequeño servidor que solo vive en tu computadora
   │  • base de datos      │     (los datos quedan en la carpeta data/)
   │  • visión de Apple    │
   └──────────┬────────────┘
              │ texto o imágenes para análisis por IA
              ▼
     IA (Gemini u OpenAI, con tu propia clave)
```

Apple Vision realiza el reconocimiento local. El análisis de imágenes con IA envía imágenes al servicio configurado (OpenAI o Gemini). Los resúmenes y el chat también pueden enviar texto de las fuentes.

## Instalación paso a paso

> Si nunca has usado la Terminal, no te preocupes: son unos pocos comandos para copiar y pegar.

**1. Lo que necesitas antes**
- Un Mac con macOS 13 (Ventura) o posterior.
- [Node.js](https://nodejs.org) 20 o posterior: descárgalo e instálalo como cualquier programa.
- [Homebrew](https://brew.sh) y, con él, las herramientas de video: `brew install yt-dlp ffmpeg`
- Una clave de IA. Sirve la de [Google Gemini](https://aistudio.google.com/apikey), o la de OpenAI.

**2. Descarga LUMINA**

```bash
git clone https://github.com/Santiagoc57/LuminaKnow.git
cd LuminaKnow
npm install
```

**3. Instálala como app de Mac** (recomendado)

```bash
./scripts/app/install-app.sh
```

Aparece **LUMINA** en tu carpeta Aplicaciones. Ábrela: la primera vez tarda un poco porque se prepara.

*¿Solo quieres probarla?* También puedes arrancarla con `npm run dev` y abrir `http://localhost:3000` en tu navegador.

**4. Primeros pasos dentro de la app**
1. Crea tu perfil y tu PIN.
2. Pega tu clave de IA cuando te la pida.
3. Pulsa **+** para guardar tu primer enlace.

**5. Instala la extensión del navegador** (opcional, pero es lo más cómodo)

```bash
npm run extension:build
```

- **Chrome:** entra en `chrome://extensions`, activa el *Modo desarrollador* (arriba a la derecha), pulsa **Cargar descomprimida** y elige la carpeta `extension/dist/chrome`.
- **Firefox:** necesita una versión firmada por Mozilla. Ejecuta `npm run extension:sign`, que pide tus claves de desarrollador de Mozilla en un archivo `.amo-keys`.

Después, en los ajustes de la extensión, vincúlala con el código que aparece en LUMINA → Ajustes.

## Preguntas frecuentes

**¿Mis datos se suben a algún lado?**
La base local se guarda en `data/`. Las consultas de IA pueden incluir texto e imágenes. Si activas la sincronización con iCloud, también se transfieren datos a iCloud.

**¿Cuánto cuesta?**
El coste depende de la cuenta, el proveedor y el modelo. Revisa la facturación del proveedor antes de importar una biblioteca grande.

**¿Funciona en Windows o Linux?**
La biblioteca web sí podría, pero la app, la lectura de imágenes y la sincronización con iCloud están hechas para Mac.

**¿Y si borro algo sin querer?**
Archivar no borra: puedes restaurarlo. Además LUMINA hace copias de seguridad automáticas y guarda las siete más recientes. Para volver a una copia:

```bash
npm run restore -- backups/lumina-FECHA.sqlite
```

## Estructura del proyecto (para quien quiera curiosear el código)

```
app/          Pantallas y API (Next.js)
components/   Piezas de la interfaz (React)
lib/          El cerebro: base de datos, IA, búsqueda, espacios, sincronización
extension/    Extensión para Chrome y Firefox
public/m/     App para el celular
scripts/      App de Mac, copias de seguridad y utilidades
bin/          Ayudantes nativos de macOS (visión, audio)
tests/        Pruebas automáticas
```

**Para desarrollar:**

```bash
npm test          # pruebas
npm run lint      # revisa el estilo del código
npm run build     # versión de producción
```

## Privacidad y seguridad

Nunca se suben al repositorio (están en `.gitignore`):

- La base de datos y tus archivos (`data/`).
- Tus claves de IA (`data/secrets.json`).
- Las copias de seguridad (`backups/`).
- Las claves de firma de la extensión (`.amo-keys`).
- Los paquetes compilados.

La extensión y el celular se conectan a tu Mac con un código de vinculación propio y solo dentro de tu red.

## Licencia

[MIT](../LICENSE): puedes usarlo, modificarlo y compartirlo libremente.

## Contacto y colaboración

¿Te interesa LUMINA o quieres colaborar? [No dudes en contactarme por GitHub](https://github.com/Santiagoc57/LuminaKnow/issues/new?title=Contacto%20%7C%20LUMINA).

[Reporta un error](https://github.com/Santiagoc57/LuminaKnow/issues/new?template=bug.md) o [propón una mejora](https://github.com/Santiagoc57/LuminaKnow/issues/new?template=feature.md). Para empezar, prueba la guía y envía una corrección con el paso que te generó dudas.

Los reportes son públicos. Omite datos personales y credenciales. Si te resultó útil, puedes dejar una estrella o [ver mis otros proyectos](https://github.com/Santiagoc57?tab=repositories).
