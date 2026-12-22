// Audios y videos propios (compartidos desde el celular): viven en la carpeta de medios de este Mac.
// Este archivo no toca el disco: también lo usa la interfaz.
const LOCAL_CLIP = /^local:\/\/clip\/([a-zA-Z0-9_]+\.(m4a|mp3|wav|aac|flac|ogg|webm|mp4|mov))$/;
const VIDEO = /\.(mp4|mov|webm)$/;

const EXTENSIONS: Record<string, string> = {
  m4a: "m4a", mp3: "mp3", wav: "wav", aac: "aac", flac: "flac", ogg: "ogg", oga: "ogg", opus: "ogg", webm: "webm", weba: "webm", mp4: "mp4", m4v: "mp4", mov: "mov",
};
const MIMES: Record<string, string> = {
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/aac": "aac", "audio/flac": "flac",
  "audio/ogg": "ogg", "audio/opus": "ogg", "audio/webm": "webm", "video/mp4": "mp4", "video/x-m4v": "mp4", "video/quicktime": "mov", "video/webm": "webm",
};

// Extensión con la que se guarda, o vacío si no es un audio o video que LUMINA sepa leer.
export function clipExtension(name: string, mime: string) {
  const byName = EXTENSIONS[name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ""];
  return byName || MIMES[mime.toLowerCase().split(";")[0].trim()] || "";
}

export function localClip(url: string) {
  const match = LOCAL_CLIP.exec(url);
  return match ? { name: match[1], url: `/api/media/${match[1]}`, video: VIDEO.test(match[1]) } : null;
}
